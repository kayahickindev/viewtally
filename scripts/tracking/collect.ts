#!/usr/bin/env bun
// Tracking collector, meant to run every 3 hours at :20 New York time (see
// README for a cron line and the GitHub Actions workflow): TikTok from public
// pages, then Instagram and Facebook from ScrapeCreators.
//
//   bun scripts/tracking/collect.ts [--mode=auto|young|window|full] [--platforms=tiktok,instagram,facebook] [--dry-run]
//
// --dry-run prints what this run would read and the credit budget, and stops.
// auto (default) reads, per platform, the tier cadence.ts says is due at this
// hour (or overdue); a platform with nothing due is skipped. young, window and
// full force 7 days, 35 days or every video. Writes tracking.* with the
// service role. Keys come from the environment (SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY, SCRAPECREATORS_API_KEY; bun loads .env) and are
// never logged. The workspace is WORKSPACE_ID, or the oldest one there is.
// Each platform run stops paid reads at its own credit cap and at what the
// daily credit budget leaves (collector-config.ts lists the overrides). A run
// that finds the previous one still going is skipped. An Instagram account
// whose listing the last full run (or the 35-day run after it) missed is
// re-listed on its own (instagram-catchup) at each collect until it is read
// or the next such run, at most 4 times. After the platforms, the video_daily
// rollup brings every video's daily rows up to today, covers are copied, and
// the collector-health check writes a collector-health row: an ERROR for each
// failed or partial run and each account past its cadence, and one ALERT line
// a day when data is more than a day late in the daytime. The UTC day's last
// collect (17:20) also reads what pays at day 30: paused accounts' TikToks on
// their day 30 and an exact read where that day has only rounded ones. The
// check first ends any run still "running" with no heartbeat for 30 minutes.
// SIGTERM or SIGINT marks every run this process has open failed, starts
// nothing new, ends the run marks and the lock, and exits 143
// (collect-abort.ts). --dry-run prints the check and writes nothing.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  FB_FULL_JOB,
  IG_CATCHUP_JOB,
  IG_FULL_JOB,
  IG_WINDOW_JOB,
  runFacebookCollector,
  runInstagramCollector,
} from "../../src/lib/tracking/meta-collector";
import {
  parseTikTokVideo,
  scrapeCreatorsClient,
  type ScClient,
} from "../../src/lib/tracking/scrapecreators";
import {
  CADENCE,
  CREDIT_LOOKBACK_DAYS,
  accountHealth,
  creditRunway,
  healthReport,
  lastCollectOfUtcDay,
  localHour,
  planTier,
  platformJobs,
  type CadencePlatform,
  type CreditRunway,
  type RunOutcome,
} from "../../src/lib/tracking/cadence";
import { warmToken } from "../../src/lib/tracking/api/response-cache";
import { warmSplit } from "./warm-split";
import { rollupWorkspace } from "../../src/lib/tracking/rollup";
import { fetchImage, supabaseThumbnailStore } from "../../src/lib/tracking/supabase-thumbnails";
import { cacheThumbnails } from "../../src/lib/tracking/thumbnails";
import {
  creditBudget,
  runPlatforms,
  type PlatformStep,
} from "../../src/lib/tracking/run-platforms";
import { alertSentSince } from "../../src/lib/tracking/alerts";
import {
  healthInput,
  recordHealth,
  supabaseStaleRunStore,
  sweepStaleRuns,
} from "../../src/lib/tracking/health";
import {
  catchUpHandles,
  creditRuns,
  creditsSince,
  lastRunStarts,
} from "../../src/lib/tracking/run-planning";
import { supabaseCollectorStore } from "../../src/lib/tracking/supabase-collector-store";
import { collectAbort } from "./collect-abort";
import { serviceClient, serviceRoleKey } from "./service-client";
import { creditConfig, type CapPlatform } from "./collector-config";
import { RUN_HEADER, beat, finishRun, startRun } from "./run-marks";
import { LockHeld, readTrackedAlive, takeCollectLock } from "./host-locks";
import { healthAlert, runHealthStep } from "./collect-health-step";
import {
  runTikTokCollector,
  type CollectorSources,
  type RunPlan,
} from "../../src/lib/tracking/tiktok-collector";
import { resolveWorkspaceId } from "./workspace";

const run = promisify(execFile);

/** The yt-dlp release the TikTok reads are tested with (README: installing yt-dlp). */
export const YTDLP_VERSION = "2026.10.26";
/** YTDLP_PATH, else yt-dlp on the PATH. */
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
const PLATFORMS = ["tiktok", "instagram", "facebook"] as const;
/** The Instagram window tier's days (cadence.ts): what a catch-up of its misses lists. */
const IG_WINDOW_DAYS = CADENCE.instagram.find((t) => t.job === IG_WINDOW_JOB)!.windowDays!;
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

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
      { maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60_000 },
    );
    return stdout;
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms + Math.random() * ms)),
};

/** The ScrapeCreators caps, daily budget and floor (collector-config.ts). */
const CREDITS = creditConfig();
const platformCap = (platform: CapPlatform): number => CREDITS.caps[platform];

/**
 * SCRAPECREATORS_BASE_URL sends ScrapeCreators calls to a fixture server
 * instead (the local-stack tests); unset, they go to the real API.
 */
function scFetch(): typeof fetch | undefined {
  const base = process.env.SCRAPECREATORS_BASE_URL;
  if (!base) return undefined;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return fetch(new URL(url.pathname + url.search, base), init);
  };
}

/** What `--mode` forces, or null for auto. */
function forcedPlan(platform: CadencePlatform, mode: string): RunPlan | null {
  if (mode === "full") return { job: `${platform}-full`, windowDays: null };
  if (mode === "window") return { job: `${platform}-window`, windowDays: 35 };
  if (mode === "young") return { job: `${platform}-young`, windowDays: 7 };
  return null;
}

type Result = {
  runId: number;
  job: string;
  status: string;
  counts: {
    accountsSeen: number;
    videosSeen: number;
    snapshotsWritten: number;
    errors: string[];
    creditsUsed?: number;
  };
};

/** This collect's platform runs, for the health check. */
const outcomes: RunOutcome[] = [];

/**
 * The lowest ScrapeCreators balance this collect's calls reported,
 * for the credit runway; null when no call was made.
 */
let balanceRead: number | null = null;
function noteBalance(sc: ScClient | null | undefined) {
  const left = sc?.creditsRemaining?.();
  if (left == null) return;
  balanceRead = balanceRead === null ? left : Math.min(balanceRead, left);
}

function report(result: Result, sc?: ScClient | null) {
  const c = result.counts;
  outcomes.push({
    job: result.job,
    runId: result.runId,
    status: result.status,
    errors: c.errors,
  });
  log(
    `run ${result.runId} ${result.job} ${result.status}: ${c.accountsSeen} accounts, ` +
      `${c.videosSeen} videos, ${c.snapshotsWritten} snapshots, ${c.errors.length} errors, ` +
      `${c.creditsUsed ?? 0} credits`,
  );
  const routes = Object.entries(sc?.creditsByRoute?.() ?? {});
  if (routes.length) log(`  credits by route: ${routes.map(([r, n]) => `${r} ${n}`).join(", ")}`);
  c.errors.slice(0, 20).forEach((e) => log(`  ${e}`));
  if (result.status === "failed") process.exitCode = 1;
}

// The dashboard's default views computed at this run's data version, so the
// first visit after a run is warm. Only when APP_URL (the deployed app) and
// TRACKING_WARM_SECRET are set; a failure is logged and never fails the run.
// The token is an HMAC of TRACKING_WARM_SECRET, which the app holds too.
const API_BASE = process.env.APP_URL?.replace(/\/+$/, "") || null;

/** The run start's warm holds up its writes: no part starts past this. */
const START_WARM_BUDGET_MS = 90_000;

/**
 * The run end's warm covers each live collection too; `defaultOnly` is the
 * start's. Split by part (warmSplit): one request for every view can time out
 * after a full run and lose them all.
 */
async function warmApi(workspaceId: string, defaultOnly = false, budgetMs = Infinity) {
  const warmSecret = process.env.TRACKING_WARM_SECRET;
  if (!API_BASE || !warmSecret) return;
  try {
    const views = defaultOnly ? "&views=default" : "";
    await warmSplit(
      async (query, timeoutMs) => {
        const res = await fetch(
          `${API_BASE}/api/v1/warm?workspaceId=${workspaceId}${views}${query}`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${warmToken(warmSecret)}` },
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
        return { status: res.status, text: await res.text() };
      },
      log,
      budgetMs,
    );
  } catch (e) {
    log(`warm failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * The collector-health check: logs each account's freshness, writes the
 * collector-health row (unless a dry run) and, when healthReport says so and
 * no alert was recorded in the last 20 hours, records the alert on the row.
 */
async function checkHealth(
  client: ReturnType<typeof serviceClient>,
  workspaceId: string,
  startedAt: Date,
  runs: RunOutcome[],
  dryRun: boolean,
) {
  const now = new Date();
  const input = await healthInput(client, workspaceId, now);
  const health = accountHealth(input.accounts, input.videos, now);
  for (const a of health)
    log(
      `health ${a.platform} ${a.name}: ${a.videos} videos, all read since ${a.readAt ?? "never"}, ` +
        `${a.overdue} past their promise${a.neverRead ? `, ${a.neverRead} never read by us` : ""}` +
        `${a.unreadable ? `, ${a.unreadable} unread for 7 days or more (likely deleted or private)` : ""}` +
        `${a.restricted.length ? `, ${a.restricted.length} restricted (each on its own line)` : ""}`,
    );
  log(
    `health: ${input.pausedVideos} videos of paused accounts are not read by design; ` +
      `${input.withoutThumbnail} tracked videos have no stored thumbnail`,
  );
  let credits: CreditRunway | null = null;
  const creditErrors: string[] = [];
  try {
    credits = creditRunway({
      runs: await creditRuns(
        client,
        workspaceId,
        new Date(now.getTime() - CREDIT_LOOKBACK_DAYS * 86_400_000),
      ),
      read: balanceRead,
      now,
      floor: CREDITS.floor,
    });
  } catch (e) {
    creditErrors.push(
      `ERROR credit runway not read: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const { errors, alert } = healthReport(runs, health, now, credits);
  errors.unshift(...creditErrors);
  // After the reads that can throw: a run it ends must reach this row's lines.
  let swept: string[] = [];
  try {
    swept = await sweepStaleRuns(supabaseStaleRunStore(client, workspaceId), now, { dryRun });
  } catch (e) {
    swept = [`ERROR stale run sweep failed: ${e instanceof Error ? e.message : String(e)}`];
  }
  errors.forEach((e) => log(e));
  swept.forEach((l) => log(l));
  const lines = [...errors, ...swept.filter((l) => l.startsWith("ERROR"))];
  if (alert)
    lines.push(
      ...(await healthAlert({
        alert,
        dryRun,
        alertedRecently: () =>
          alertSentSince(client, workspaceId, new Date(now.getTime() - 20 * 3_600_000)),
        log,
      })),
    );
  if (dryRun) return;
  const id = await recordHealth(client, workspaceId, {
    startedAt,
    errors: lines,
    accounts: health.length,
    videos: input.videos.length,
  });
  const n = lines.filter((l) => l.startsWith("ERROR")).length;
  log(`health run ${id}: ${n ? `${n} ERRORs` : "ok"}`);
}

async function main() {
  const abort = collectAbort({ log, exit: (code) => process.exit(code) });
  process.on("SIGTERM", () => void abort.onSignal("SIGTERM"));
  process.on("SIGINT", () => void abort.onSignal("SIGINT"));
  const slotAt = new Date();
  const mode = process.argv.find((a) => a.startsWith("--mode="))?.slice(7) ?? "auto";
  if (!["auto", "young", "window", "full"].includes(mode)) throw new Error(`unknown mode ${mode}`);
  const platforms = (
    process.argv
      .find((a) => a.startsWith("--platforms="))
      ?.slice(12)
      .split(",") ?? [...PLATFORMS]
  ).map((p) => p.trim());
  for (const p of platforms) {
    if (!(PLATFORMS as readonly string[]).includes(p)) throw new Error(`unknown platform ${p}`);
  }

  const scKey = process.env.SCRAPECREATORS_API_KEY || null;
  if (!scKey)
    log("no ScrapeCreators key: Instagram and Facebook skipped, TikTok counts stay public");

  const key = await serviceRoleKey();
  const runId = randomUUID();
  const client = serviceClient(key, { global: { headers: { [RUN_HEADER]: runId } } });

  const workspaceId = await resolveWorkspaceId(client);
  const dryRun = process.argv.includes("--dry-run");
  let release: () => void = () => {};
  let stopBeat = () => {};
  let deadRun: string | undefined;
  if (!dryRun) {
    try {
      const lock = takeCollectLock(runId);
      release = lock.release;
      deadRun = lock.dead;
    } catch (e) {
      if (!(e instanceof LockHeld)) throw e;
      log(`run skipped: ${e.message}`);
      return;
    }
  }
  // Once, from the normal way out or the signal's. After the run's last write,
  // inside the lock: the next run's marks are its own.
  let ended: Promise<void> | undefined;
  const endRun = () =>
    (ended ??= (async () => {
      stopBeat();
      try {
        if (!dryRun)
          await finishRun(client, runId, log).catch((e) => log(`run marks not ended: ${e}`));
      } finally {
        release();
      }
    })());
  abort.setCleanup(endRun);
  try {
    // Inside the lock, before any write: a run that died left its
    // marks pending, which kept every body out of the response cache; they end
    // now, and that version is warmed before this run's marks start.
    if (!dryRun) {
      // Beating from the start: the start's warm can take minutes
      // on a busy database, and a run silent for 3 minutes is dead.
      stopBeat = beat(client, runId, log);
      await startRun(
        client,
        runId,
        deadRun,
        log,
        () => warmApi(workspaceId, true, START_WARM_BUDGET_MS),
        readTrackedAlive(),
      );
    }
    const last = await lastRunStarts(
      client,
      workspaceId,
      PLATFORMS.flatMap((p) => platformJobs(p)),
    );
    const plans = new Map<CadencePlatform, RunPlan>();
    for (const p of PLATFORMS) {
      if (!platforms.includes(p)) continue;
      const plan = forcedPlan(p, mode) ?? planTier(p, slotAt, last);
      if (plan) {
        plans.set(p, { job: plan.job, windowDays: plan.windowDays });
        log(
          `${p}: ${plan.job} (${plan.windowDays === null ? "every video" : `${plan.windowDays} days`})`,
        );
      } else log(`${p}: nothing due at this hour`);
    }
    // An Instagram listing the last full run, or the window run after it,
    // missed is read on its own at each collect until it succeeds or the next
    // sweep. Never at the hours the full listing avoids (17:20), and not when
    // this run lists as far.
    const igPlan = plans.get("instagram");
    const found =
      mode === "auto" &&
      platforms.includes("instagram") &&
      igPlan?.windowDays !== null &&
      !CADENCE.instagram.some((t) => t.noCatchUpAt?.includes(localHour(slotAt)))
        ? await catchUpHandles(client, workspaceId, {
            full: IG_FULL_JOB,
            window: IG_WINDOW_JOB,
            catchUp: IG_CATCHUP_JOB,
          })
        : { handles: [], full: false };
    const catchUpWindow = found.full ? null : IG_WINDOW_DAYS;
    const catchUp =
      catchUpWindow !== null && (igPlan?.windowDays ?? 0) >= catchUpWindow ? [] : found.handles;
    if (catchUp.length)
      log(
        `instagram: ${IG_CATCHUP_JOB} for ${catchUp.map((h) => `@${h}`).join(", ")} (${
          catchUpWindow === null ? "every video" : `${catchUpWindow} days`
        })`,
      );
    const spent = await creditsSince(client, workspaceId, new Date(slotAt.getTime() - 86_400_000));
    const budget = creditBudget(CREDITS.dailyBudget - spent, log);
    log(`credits: ${spent} spent in the last 24 hours, ${budget.left()} of the daily budget left`);
    if (budget.left() <= 0)
      log(
        `ERROR daily credit budget of ${CREDITS.dailyBudget} reached: this run makes no paid reads`,
      );
    if (dryRun) {
      await checkHealth(client, workspaceId, slotAt, [], true);
      return;
    }
    const scFor = (platform: CapPlatform) => {
      const cap = budget.cap(platformCap(platform));
      return scKey && cap > 0
        ? {
            sc: scrapeCreatorsClient({
              key: scKey,
              maxCredits: cap,
              minRemaining: CREDITS.floor,
              fetch: scFetch(),
            }),
            cap,
          }
        : null;
    };

    const steps: PlatformStep[] = [];
    const tiktokPlan = plans.get("tiktok");
    if (tiktokPlan) {
      steps.push({
        platform: "tiktok",
        run: async () => {
          const { stdout: version } = await run(YTDLP, ["--version"]);
          if (version.trim() !== YTDLP_VERSION) {
            throw new Error(
              `yt-dlp ${version.trim()} found, ${YTDLP_VERSION} pinned; install it as the README says`,
            );
          }
          const paid = scFor("tiktok");
          const sc = paid?.sc;
          if (sc) abort.credits(sc.creditsUsed);
          try {
            report(
              await runTikTokCollector(
                abort.track(supabaseCollectorStore(client, workspaceId)),
                sources,
                {
                  now: () => new Date(),
                  plan: tiktokPlan,
                  // The UTC day's last run reads paused accounts' day-30 videos
                  // and exact reads where day 30 has only rounded ones.
                  day30Pass: lastCollectOfUtcDay(slotAt),
                  day30Day: slotAt.toISOString().slice(0, 10),
                  log,
                  ...(sc
                    ? {
                        paidRead: async (url) =>
                          parseTikTokVideo(await sc.get("/v2/tiktok/video", { url })),
                        creditsUsed: sc.creditsUsed,
                      }
                    : {}),
                },
              ),
              sc,
            );
          } finally {
            noteBalance(sc);
            if (paid) budget.spend("tiktok", sc!.creditsUsed(), paid.cap, platformCap("tiktok"));
          }
        },
      });
    }
    const meta = [
      ["instagram", IG_FULL_JOB, runInstagramCollector],
      ["facebook", FB_FULL_JOB, runFacebookCollector],
    ] as const;
    for (const [platform, fullJob, collect] of meta) {
      const plan = plans.get(platform);
      if (!plan || !scKey) continue;
      const store = abort.track(
        supabaseCollectorStore(client, workspaceId, {
          platform,
          source: "scrapecreators",
          fullJob,
        }),
      );
      steps.push({
        platform,
        run: async () => {
          // The budget is read when the platform starts, after the ones before it spent.
          const paid = scFor(platform);
          if (!paid) {
            log(`ERROR ${platform} skipped: the daily credit budget is spent`);
            outcomes.push({
              job: plan.job,
              status: "failed",
              errors: ["skipped: the daily credit budget is spent"],
            });
            return;
          }
          abort.credits(paid.sc.creditsUsed);
          try {
            report(
              await collect(store, paid.sc, {
                now: () => new Date(),
                plan,
                // Followers every 12 hours, with the 35-day or full listing, not on young runs.
                readProfiles: plan.windowDays === null || plan.windowDays > 7,
                log,
              }),
              paid.sc,
            );
          } finally {
            noteBalance(paid.sc);
            budget.spend(platform, paid.sc.creditsUsed(), paid.cap, platformCap(platform));
          }
        },
      });
    }
    if (catchUp.length && scKey) {
      const store = abort.track(
        supabaseCollectorStore(client, workspaceId, {
          platform: "instagram",
          source: "scrapecreators",
          fullJob: IG_FULL_JOB,
        }),
      );
      const plan: RunPlan = { job: IG_CATCHUP_JOB, windowDays: catchUpWindow };
      steps.push({
        platform: "instagram-catchup",
        run: async () => {
          const paid = scFor("instagramCatchUp");
          if (!paid) {
            log(`ERROR ${IG_CATCHUP_JOB} skipped: the daily credit budget is spent`);
            outcomes.push({
              job: IG_CATCHUP_JOB,
              status: "failed",
              errors: ["skipped: the daily credit budget is spent"],
            });
            return;
          }
          abort.credits(paid.sc.creditsUsed);
          try {
            report(
              await runInstagramCollector(store, paid.sc, {
                now: () => new Date(),
                plan,
                onlyHandles: catchUp,
                readProfiles: false,
                log,
              }),
              paid.sc,
            );
          } finally {
            noteBalance(paid.sc);
            budget.spend(
              IG_CATCHUP_JOB,
              paid.sc.creditsUsed(),
              paid.cap,
              platformCap("instagramCatchUp"),
            );
          }
        },
      });
    }
    const { failed } = await runPlatforms(
      steps,
      [
        async () => {
          abort.at("rollup");
          const rolled = await rollupWorkspace(client, workspaceId);
          log(
            `rollup: ${rolled.videos} videos, ${rolled.rowsWritten} daily rows written, ` +
              `${rolled.lensStored} videos' lens rows stored`,
          );
          rolled.lensErrors.slice(0, 5).forEach((e) => log(`lens refresh failed: ${e}`));
          // No mark here: the run's marks end once, at finishRun,
          // after thumbnails and health. A mark here and another for their
          // writes moved the version twice, and every page computed between
          // the two was thrown away while health computed beside it.
        },
        // Covers expire within days; copy the ones this run just read. A failure
        // here is logged on its own and never marks the collector run failed.
        async () => {
          abort.at("thumbnails");
          try {
            const thumbs = await cacheThumbnails(
              workspaceId,
              supabaseThumbnailStore(client, workspaceId),
              fetchImage,
            );
            log(`thumbnails: ${thumbs.cached} copied, ${thumbs.failed.length} failed`);
          } catch (e) {
            log(`thumbnails step failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        },
      ],
      log,
      { stopped: abort.stopped, onStep: abort.at },
    );
    if (abort.stopped()) return;
    if (failed.length) process.exitCode = 1;
    abort.at("health");
    const healthy = await runHealthStep({
      outcomes,
      failed,
      jobOf: (p) => plans.get(p as CadencePlatform)?.job ?? p,
      check: (runs) => checkHealth(client, workspaceId, slotAt, runs, false),
      log,
    });
    if (!healthy) process.exitCode = 1;
  } finally {
    // Once stopped, the signal's path ends the run, after its marks.
    if (!abort.stopped()) await endRun();
  }
  // After the lock: the next slot never waits on it.
  if (!dryRun) await warmApi(workspaceId);
}

main().catch((e) => {
  log(`collector failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
