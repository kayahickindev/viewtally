#!/usr/bin/env bun
// The first read of videos tracked by link, kept running under a process
// supervisor (systemd, pm2, a container) or run with --once from cron (see
// README). It looks every READ_TRACKED_POLL_SECONDS; see
// src/lib/tracking/read-tracked.ts for what it picks.
//
//   bun scripts/tracking/read-tracked.ts [--once] [--dry-run]
//
// --once looks one time and exits; --dry-run (one look) reports and writes
// nothing. A look with nothing new is one small read of the videos without an
// upload time and writes nothing. Otherwise, per platform, one collector run
// (job <platform>-tracked) reads the new videos: TikTok from the public page
// (paid only on a miss), Instagram and Facebook from ScrapeCreators, inside
// runCreditCap (its own 300 a day, and never the 1,000 credits of the daily
// budget kept for the collectors; SC_DAILY_CREDIT_BUDGET sets that budget). Each video is claimed first, so it gets
// one attempt. A TikTok or Instagram video whose read names an active account
// as its author is filed as that account's video. Then the read videos' daily
// rows and lens rows, one data version mark, covers, and the warm, which
// computes All Videos' first page and the read videos' pane before the rest.
// It reads beside a collector run: its own lock keeps two read-tracked runs
// apart, never the collector's, and in the database it is a registered run
// (run-marks.ts) whose marks end at its finish. Keys come from the
// environment, as the collector's do.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { CadencePlatform } from "../../src/lib/tracking/cadence";
import { warmToken } from "../../src/lib/tracking/api/response-cache";
import {
  FB_FULL_JOB,
  IG_FULL_JOB,
  runFacebookCollector,
  runInstagramCollector,
} from "../../src/lib/tracking/meta-collector";
import {
  FIRST_READ_PENDING,
  READ_TRACKED_LOOKBACK_HOURS,
  READ_TRACKED_POLL_SECONDS,
  firstReadMissed,
  onlyTheseVideos,
  paidFetchUntil,
  pickNewTracks,
  promotions,
  runCreditCap,
  readDeadline,
  readTrackedJob,
  readTrackedPlan,
  scUntil,
  sourcesUntil,
  untilDeadline,
  type ActiveAccount,
  type NewVideo,
} from "../../src/lib/tracking/read-tracked";
import { rollupVideos } from "../../src/lib/tracking/rollup";
import { parseTikTokVideo, scrapeCreatorsClient } from "../../src/lib/tracking/scrapecreators";
import { supabaseCollectorStore } from "../../src/lib/tracking/supabase-collector-store";
import { fetchImage, supabaseThumbnailStore } from "../../src/lib/tracking/supabase-thumbnails";
import { cacheThumbnails } from "../../src/lib/tracking/thumbnails";
import { runTikTokCollector, type CollectorSources } from "../../src/lib/tracking/tiktok-collector";
import { pages } from "../../src/lib/shared/pages";
import { serviceClient, serviceRoleKey } from "./service-client";
import { creditConfig } from "./collector-config";
import { collectorAlive, takeReadTrackedLock } from "./host-locks";
import { RUN_HEADER, beat, finishRun, startRun } from "./run-marks";
import { resolveWorkspaceId } from "./workspace";

const run = promisify(execFile);

/** YTDLP_PATH, else yt-dlp on the PATH. */
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
/** The deployed app, for the warm; unset, no warm. */
const API_BASE = process.env.APP_URL?.replace(/\/+$/, "") || null;
/** The daily budget and the floor (collector-config.ts). */
const CREDITS = creditConfig();
const PLATFORMS: CadencePlatform[] = ["tiktok", "instagram", "facebook"];
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

// The collector's sources (collect.ts), with a shorter pause: a handful of videos.
const sources: CollectorSources = {
  async fetchHtml(url) {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", Accept: "text/html" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },
  async ytdlp(args) {
    const { stdout } = await run(
      YTDLP,
      ["--ignore-config", "--impersonate", "chrome", "--no-warnings", "--quiet", ...args],
      { maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60_000 },
    );
    return stdout;
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms + Math.random() * ms)),
};

type Client = ReturnType<typeof serviceClient>;

/**
 * Videos created since `from` with no upload time yet, and which of the ones
 * never attempted have any snapshot. Track leaves uploaded_at empty and every
 * read or import sets it, so the set stays small however many videos a
 * listing added: one indexed read on a look with nothing new.
 */
async function recentVideos(client: Client, workspaceId: string, from: Date) {
  const db = client.schema("tracking");
  type Row = {
    id: string;
    platform: string;
    external_id: string;
    url: string;
    account_id: string | null;
    created_at: string;
    public_miss_at: string | null;
  };
  const rows = await pages<Row>("recent videos", (a, b) =>
    db
      .from("videos")
      .select("id, platform, external_id, url, account_id, created_at, public_miss_at")
      .eq("workspace_id", workspaceId)
      .eq("is_removed", false)
      .is("uploaded_at", null)
      .gt("created_at", from.toISOString())
      .order("id")
      .range(a, b),
  );
  const videos: NewVideo[] = rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    externalId: r.external_id,
    url: r.url,
    accountId: r.account_id,
    createdAt: r.created_at,
    attemptedAt: r.public_miss_at,
  }));
  // One row per video at most, so no response meets the 1,000-row cap.
  const withSnapshots = new Set<string>();
  for (const v of videos) {
    if (v.attemptedAt) continue; // never picked again, whatever it holds
    const { data, error } = await db
      .from("video_snapshots")
      .select("video_id")
      .eq("video_id", v.id)
      .limit(1);
    if (error) throw new Error(`snapshots: ${error.message}`);
    if ((data as unknown[]).length) withSnapshots.add(v.id);
  }
  return { videos, withSnapshots };
}

/** Active accounts on TikTok and Instagram, which a read's author can be filed under. */
async function activeAccounts(client: Client, workspaceId: string): Promise<ActiveAccount[]> {
  const { data, error } = await client
    .schema("tracking")
    .from("creator_accounts")
    .select("id, platform, handle")
    .eq("workspace_id", workspaceId)
    .eq("status", "active")
    .in("platform", ["tiktok", "instagram"]);
  if (error) throw new Error(`accounts: ${error.message}`);
  return data as ActiveAccount[];
}

/** Credits every job and read-tracked's own jobs spent since `since`. */
async function creditsSpent(client: Client, workspaceId: string, since: Date) {
  const jobs = new Set(PLATFORMS.map(readTrackedJob));
  let all = 0;
  let tracked = 0;
  const runs = await pages<{ job: string; credits_used: number | null }>("credits", (a, b) =>
    client
      .schema("tracking")
      .from("sync_runs")
      .select("job, credits_used")
      .eq("workspace_id", workspaceId)
      .gte("started_at", since.toISOString())
      .order("id")
      .range(a, b),
  );
  for (const r of runs) {
    all += r.credits_used ?? 0;
    if (jobs.has(r.job)) tracked += r.credits_used ?? 0;
  }
  return { all, tracked };
}

const db = (key: string, runId?: string) =>
  serviceClient(key, {
    global: {
      // Only a run's own client writes, under its id (run-marks.ts).
      headers: runId ? { [RUN_HEADER]: runId } : {},
      // No database call outlives a run by much.
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          signal: AbortSignal.any([
            ...(init?.signal ? [init.signal] : []),
            AbortSignal.timeout(60_000),
          ]),
        }),
    },
  });

/**
 * POST /api/v1/warm: All Videos' first page and the read videos' pane first
 * (`videoIds`), then the default views and the collections. Without
 * `videoIds`, the default views only (a dead run's marks ended before this
 * run writes).
 */
async function warmApi(workspaceId: string, videoIds?: readonly string[]) {
  const warmSecret = process.env.TRACKING_WARM_SECRET;
  if (!API_BASE || !warmSecret) return;
  try {
    const q = new URLSearchParams({ workspaceId });
    if (videoIds) q.set("videoIds", videoIds.join(","));
    else q.set("views", "default");
    const res = await fetch(`${API_BASE}/api/v1/warm?${q}`, {
      method: "POST",
      headers: { authorization: `Bearer ${warmToken(warmSecret)}` },
      signal: AbortSignal.timeout(120_000),
    });
    log(`warm: ${res.status} ${(await res.text()).slice(0, 200)}`);
  } catch (e) {
    log(`warm failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The run in progress, for SIGTERM: its marks end and its lock goes. */
let current: { finish: () => Promise<void> } | null = null;

/** creditsSpent, read again at most once a minute while links wait (an Instagram link with no credits). */
let spentCache: { at: number; value: { all: number; tracked: number } } | null = null;

/**
 * One look. With nothing new it returns after one read. Otherwise one run:
 * the videos are claimed (their one attempt), read per platform, filed,
 * rolled up, and the run finishes; then the warm.
 */
async function look(key: string, scKey: string | null, poll: Client, ws: string, dryRun: boolean) {
  const startedAt = new Date();
  const lookback = new Date(startedAt.getTime() - READ_TRACKED_LOOKBACK_HOURS * 3_600_000);
  const { videos, withSnapshots } = await recentVideos(poll, ws, lookback);
  const picked = pickNewTracks(videos, withSnapshots);

  // Instagram and Facebook read only through ScrapeCreators. Without a key
  // or credits they are left to the collector, quietly: no run, no claim.
  // A collector run records its credits only when it ends, so while one runs
  // on this host the reserve cannot be checked: no paid reads at all (TikTok
  // still reads free), which also keeps a link from being read paid twice.
  if (picked.size && (!spentCache || Date.now() - spentCache.at > 60_000))
    spentCache = {
      at: Date.now(),
      value: await creditsSpent(poll, ws, new Date(startedAt.getTime() - 86_400_000)),
    };
  const spent = { ...(spentCache?.value ?? { all: 0, tracked: 0 }) };
  const collecting = picked.size > 0 && collectorAlive();
  const capNow = () =>
    collecting ? 0 : runCreditCap({ ...spent, dailyBudget: CREDITS.dailyBudget });
  const due = [...picked].filter(([p]) => p === "tiktok" || (scKey && capNow() > 0));
  if (!due.length) {
    if (dryRun)
      log(
        `nothing new: ${videos.length} videos without an upload time created in the last ${READ_TRACKED_LOOKBACK_HOURS} h, ${picked.size ? "none readable now" : "none due"}`,
      );
    return;
  }
  for (const [p, list] of due) {
    const waited = list.map((v) => (startedAt.getTime() - Date.parse(v.createdAt)) / 1000);
    log(
      `${p}: ${list.length} new tracked videos, tracked ${Math.round(Math.min(...waited))} to ${Math.round(Math.max(...waited))} s ago`,
    );
  }
  log(
    `credits: ${spent.all} spent in 24 h (read-tracked ${spent.tracked})${collecting ? ", a collector is running" : ""}; this run may spend ${capNow()} per platform`,
  );
  if (dryRun) return;

  const release = takeReadTrackedLock();
  if (!release) return; // another read-tracked run is reading
  const deadline = readDeadline(startedAt);
  const runId = randomUUID();
  const client = db(key, runId);
  let stopBeat = () => {};
  let finished: Promise<void> | null = null;
  // The one attempt, per platform just before its read: a video another
  // run claimed since the look is skipped.
  const claimed = new Set<string>();
  const errors: string[] = [];
  const byId = new Map(due.flatMap(([, list]) => list.map((v) => [v.id, v] as const)));
  const ok = new Set<string>();
  // The attempt is spent either way: a read clears the claim, a miss keeps it
  // with its reason (a collector's own public-miss reason stays as is). Runs
  // on every way out, SIGTERM and errors included, so no claim stays "started".
  let settled = false;
  const settle = async () => {
    if (settled) return;
    settled = true;
    for (const id of claimed) {
      try {
        const { data, error: readError } = await client
          .schema("tracking")
          .from("video_snapshots")
          .select("video_id")
          .eq("video_id", id)
          .limit(1);
        if (readError) throw new Error(readError.message);
        if ((data as unknown[]).length) ok.add(id);
        const { error } = await client
          .schema("tracking")
          .from("videos")
          .update(
            ok.has(id)
              ? { public_miss_at: null, public_miss_reason: null }
              : { public_miss_reason: firstReadMissed(errors, byId.get(id)!.externalId) },
          )
          .eq("id", id)
          .eq("public_miss_reason", FIRST_READ_PENDING);
        if (error) throw new Error(error.message);
      } catch (e) {
        log(`  attempt not recorded: ${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const missed = [...claimed].filter((id) => !ok.has(id));
    if (missed.length) log(`  ${missed.length} missed; the platform's next slot reads them`);
  };
  const finish = () =>
    (finished ??= (async () => {
      await settle();
      stopBeat();
      // After the run's last write: its marks become one data version mark.
      await finishRun(client, runId, log).catch((e) => log(`run marks not ended: ${e}`));
      release();
    })());
  current = { finish };
  const read: string[] = [];
  try {
    // Before the first write: registered, so the collector's begin and finish
    // leave this run's marks alone while it beats. Unregistered marks are
    // never this run's to end.
    // Beating from the start: startRun's warm (after a dead run's marks
    // ended) can take 2 minutes, and a run silent for 3 is dead.
    stopBeat = beat(client, runId, log);
    await startRun(client, runId, undefined, log, () => warmApi(ws), true);

    const claim = async (list: readonly NewVideo[]) => {
      const { data, error } = await client
        .schema("tracking")
        .from("videos")
        .update({ public_miss_at: startedAt.toISOString(), public_miss_reason: FIRST_READ_PENDING })
        .eq("workspace_id", ws)
        .in(
          "id",
          list.map((v) => v.id),
        )
        .is("public_miss_at", null)
        .is("uploaded_at", null)
        .select("id");
      if (error) throw new Error(`claim: ${error.message}`);
      const mine = new Set((data as Array<{ id: string }>).map((r) => r.id));
      mine.forEach((id) => claimed.add(id));
      return list.filter((v) => mine.has(v.id));
    };

    const accounts = await activeAccounts(client, ws);
    for (const [platform, all] of due) {
      const cap = scKey ? capNow() : 0;
      // Left to the collector, unclaimed: Instagram and Facebook read only paid.
      if (platform !== "tiktok" && cap <= 0) continue;
      const sc =
        cap > 0
          ? scUntil(
              scrapeCreatorsClient({
                key: scKey!,
                maxCredits: cap,
                minRemaining: CREDITS.floor,
                fetch: paidFetchUntil(fetch, deadline),
              }),
              deadline,
            )
          : null;
      const list = await claim(all);
      if (!list.length) continue;
      const plan = readTrackedPlan(platform);
      const authors = new Map<string, string>();
      read.push(...list.map((v) => v.id));
      try {
        let result;
        if (platform === "tiktok") {
          const store = onlyTheseVideos(supabaseCollectorStore(client, ws), list, authors);
          result = await runTikTokCollector(store, sourcesUntil(sources, deadline), {
            now: () => new Date(),
            plan,
            pauseMs: 500,
            log,
            ...(sc
              ? {
                  paidRead: async (url) =>
                    parseTikTokVideo(await sc.get("/v2/tiktok/video", { url })),
                  creditsUsed: sc.creditsUsed,
                }
              : {}),
          });
        } else {
          const store = onlyTheseVideos(
            supabaseCollectorStore(client, ws, {
              platform,
              source: "scrapecreators",
              fullJob: platform === "instagram" ? IG_FULL_JOB : FB_FULL_JOB,
            }),
            list,
            authors,
          );
          const collect = platform === "instagram" ? runInstagramCollector : runFacebookCollector;
          result = await collect(store, sc!, {
            now: () => new Date(),
            plan,
            readProfiles: false,
            log,
          });
        }
        const c = result.counts;
        log(
          `run ${result.runId} ${result.job} ${result.status}: ${c.snapshotsWritten} snapshots of ${list.length} videos, ${c.errors.length} errors, ${c.creditsUsed ?? 0} credits`,
        );
        c.errors.slice(0, 10).forEach((e) => log(`  ${e}`));
        errors.push(...c.errors);
        const { promote, mismatched } = promotions(platform, list, authors, accounts);
        for (const m of mismatched) log(`  left a single: ${m}`);
        for (const p of promote) {
          const { error } = await client
            .schema("tracking")
            .from("videos")
            .update({ tracking_mode: "account", account_id: p.accountId })
            .eq("workspace_id", ws)
            .eq("id", p.videoId)
            .eq("tracking_mode", "single");
          if (error) log(`  not filed under its account: ${p.videoId}: ${error.message}`);
        }
        if (promote.length)
          log(`  ${promote.length} filed under their accounts, by the read's author`);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        log(`ERROR ${platform} failed: ${message}`);
        errors.push(...list.map((v) => `video ${v.externalId}: ${message}`));
        process.exitCode = 1;
      } finally {
        if (sc) {
          spent.all += sc.creditsUsed();
          spent.tracked += sc.creditsUsed();
        }
      }
    }

    await settle();
    if (ok.size) {
      const rolled = await rollupVideos(client, ws, [...ok]);
      log(`rollup: ${rolled.rowsWritten} daily rows, ${rolled.lensStored} videos' lens rows`);
      rolled.lensErrors.slice(0, 5).forEach((e) => log(`lens refresh failed: ${e}`));
      // Covers wait for the next collect once the deadline has passed.
      if (Date.now() < deadline.getTime())
        try {
          const thumbs = await cacheThumbnails(ws, supabaseThumbnailStore(client, ws), (url) =>
            untilDeadline(
              deadline,
              () => new Date(),
              () => fetchImage(url),
            ),
          );
          log(`thumbnails: ${thumbs.cached} copied, ${thumbs.failed.length} failed`);
        } catch (e) {
          log(`thumbnails step failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
  } finally {
    await finish();
    current = null;
  }
  if (read.length) await warmApi(ws, read);
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const once = dryRun || process.argv.includes("--once");
  let stopping = false;
  let wake = () => {};
  // A supervisor's stop sends SIGTERM: a run in progress
  // ends its marks and lets go of its lock instead of leaving both to the sweep.
  process.once("SIGTERM", () => {
    stopping = true;
    wake();
    if (!current) process.exit(0);
    log("SIGTERM: ending run marks and releasing the lock");
    void current
      .finish()
      .catch(() => {})
      .finally(() => process.exit(143));
  });

  const key = await serviceRoleKey();
  const poll = db(key);
  const ws = await resolveWorkspaceId(poll);
  const scKey = process.env.SCRAPECREATORS_API_KEY || null;
  if (!once) log(`watching for tracked links every ${READ_TRACKED_POLL_SECONDS} s`);
  let lastError = "";
  let lastErrorAt = 0;
  for (;;) {
    try {
      await look(key, scKey, poll, ws, dryRun);
      lastError = "";
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (once) throw e;
      // A database outage would log every look: the same error once a minute.
      if (message !== lastError || Date.now() - lastErrorAt > 60_000) {
        log(`look failed: ${message}`);
        lastError = message;
        lastErrorAt = Date.now();
      }
    }
    if (once || stopping) return;
    await new Promise<void>((r) => {
      wake = r;
      setTimeout(r, READ_TRACKED_POLL_SECONDS * 1000);
    });
    if (stopping) return;
  }
}

main().catch((e) => {
  log(`read-tracked failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
