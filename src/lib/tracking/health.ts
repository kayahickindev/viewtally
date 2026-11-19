import type { SupabaseClient } from "@supabase/supabase-js";
import { HEALTH_JOB, isTrackedVideo, type HealthAccount, type HealthVideo } from "./cadence";
import { OWN_READ_SOURCES } from "./own-read-sources";
import { pages } from "../shared/pages";
import { must } from "../shared/supabase-result";

/**
 * Sources that can read a restricted video when our own cannot: imported
 * history rows, which exist only where a workspace loads them.
 */
const FALLBACK_SOURCES = ["imported"];
const SCAN_HOURS = 72;

/**
 * What the collector-health check reads: the active accounts, and
 * every video the collectors must read (an active account's, or a single,
 * not removed) with our own last read. Imported snapshots are not a read of
 * ours, and a read without a view count (an unverified Instagram account's)
 * still is one. Also counts what the check reports but never errors on.
 */
export async function healthInput(
  client: SupabaseClient,
  workspaceId: string,
  now: Date,
): Promise<{
  accounts: HealthAccount[];
  videos: HealthVideo[];
  pausedVideos: number;
  withoutThumbnail: number;
}> {
  const db = client.schema("tracking");
  const accountRows = must(
    await db
      .from("creator_accounts")
      .select("id, handle, platform, status")
      .eq("workspace_id", workspaceId),
    "health accounts",
  ) as Array<{ id: string; handle: string; platform: string; status: string }>;
  const active = accountRows.filter((a) => a.status === "active");
  const activeIds = new Set(active.map((a) => a.id));

  const rows = await pages<{
    id: string;
    platform: string;
    account_id: string | null;
    tracking_mode: string;
    uploaded_at: string | null;
    first_seen_at: string;
    thumbnail_path: string | null;
    external_id: string;
    restricted_reason: string | null;
    restricted_at: string | null;
  }>("health videos", (from, to) =>
    db
      .from("videos")
      .select(
        "id, platform, account_id, tracking_mode, uploaded_at, first_seen_at, thumbnail_path, external_id, restricted_reason, restricted_at",
      )
      .eq("workspace_id", workspaceId)
      .eq("is_removed", false)
      .order("id")
      .range(from, to),
  );
  const tracked = rows.filter((v) => isTrackedVideo(v, activeIds));

  // Our last read: one pass over the last 72 hours, then the stragglers one by one.
  const last = new Map<string, string>();
  const keep = (r: { video_id: string; captured_at: string }) => {
    const seen = last.get(r.video_id);
    if (!seen || Date.parse(r.captured_at) > Date.parse(seen)) last.set(r.video_id, r.captured_at);
  };
  const since = new Date(now.getTime() - SCAN_HOURS * 3_600_000).toISOString();
  for (let after = 0; ; ) {
    const page = must(
      await db
        .from("video_snapshots")
        .select("id, video_id, captured_at")
        .eq("workspace_id", workspaceId)
        .gte("captured_at", since)
        .in("source", OWN_READ_SOURCES)
        .gt("id", after)
        .order("id")
        .limit(1000),
      "health reads",
    ) as Array<{ id: number; video_id: string; captured_at: string }>;
    page.forEach(keep);
    if (page.length < 1000) break;
    after = page[page.length - 1].id;
  }
  const older = tracked.filter((v) => !last.has(v.id)).map((v) => v.id);
  for (let i = 0; i < older.length; i += 100) {
    const ids = older.slice(i, i + 100);
    const page = await pages<{ video_id: string; captured_at: string }>(
      "health older reads",
      (from, to) =>
        db
          .from("video_snapshots")
          .select("video_id, captured_at")
          .in("video_id", ids)
          .in("source", OWN_READ_SOURCES)
          .order("id")
          .range(from, to),
    );
    page.forEach(keep);
  }

  // A restricted video: the latest read of each source, the
  // fallbacks' included, so health can say which one kept its promise.
  const restrictedIds = tracked.filter((v) => v.restricted_at).map((v) => v.id);
  const sourceReads = new Map<string, Map<string, string>>();
  for (let i = 0; i < restrictedIds.length; i += 100) {
    const ids = restrictedIds.slice(i, i + 100);
    const page = await pages<{ video_id: string; source: string; captured_at: string }>(
      "restricted reads",
      (from, to) =>
        db
          .from("video_snapshots")
          .select("video_id, source, captured_at")
          .in("video_id", ids)
          .in("source", [...OWN_READ_SOURCES, ...FALLBACK_SOURCES])
          .order("id")
          .range(from, to),
    );
    for (const r of page) {
      const bySource = sourceReads.get(r.video_id) ?? new Map<string, string>();
      sourceReads.set(r.video_id, bySource);
      const seen = bySource.get(r.source);
      if (!seen || Date.parse(r.captured_at) > Date.parse(seen))
        bySource.set(r.source, r.captured_at);
    }
  }

  return {
    accounts: active.map((a) => ({ id: a.id, handle: a.handle, platform: a.platform })),
    videos: tracked.map((v) => ({
      id: v.id,
      platform: v.platform,
      accountId: v.tracking_mode === "single" ? null : v.account_id,
      uploadedAt: v.uploaded_at,
      firstSeenAt: v.first_seen_at,
      lastReadAt: last.get(v.id) ?? null,
      restricted: v.restricted_at
        ? {
            reason: v.restricted_reason ?? "restricted",
            since: v.restricted_at,
            external: v.external_id,
            reads: [...(sourceReads.get(v.id) ?? new Map<string, string>())].map(
              ([source, at]) => ({ source, at }),
            ),
          }
        : null,
    })),
    pausedVideos: rows.length - tracked.length,
    withoutThumbnail: tracked.filter((v) => !v.thumbnail_path).length,
  };
}

/** Writes the collect's collector-health row: failed with its ERROR lines, or ok. */
export async function recordHealth(
  client: SupabaseClient,
  workspaceId: string,
  row: { startedAt: Date; errors: string[]; accounts: number; videos: number },
): Promise<number> {
  const now = new Date().toISOString();
  const inserted = must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .insert({
        workspace_id: workspaceId,
        job: HEALTH_JOB,
        status: row.errors.some((e) => e.startsWith("ERROR")) ? "failed" : "ok",
        started_at: row.startedAt.toISOString(),
        heartbeat_at: now,
        finished_at: now,
        accounts_seen: row.accounts,
        videos_seen: row.videos,
        error_count: row.errors.filter((e) => e.startsWith("ERROR")).length,
        errors: row.errors.slice(0, 200),
      })
      .select("id")
      .single(),
    "health row",
  ) as { id: number };
  return inserted.id;
}

/** A run silent this long is gone: a live collector beats every 5 minutes (LIVE_BEAT_MS). */
export const STALE_RUN_MINUTES = 30;

export interface RunningRun {
  id: number;
  job: string;
  heartbeatAt: string;
}

interface StaleRunStore {
  runningRuns(): Promise<RunningRun[]>;
  /** Ends the run unless it beat after `cutoff`; false when it did. */
  markAborted(run: RunningRun, error: string, at: Date, cutoff: Date): Promise<boolean>;
}

/**
 * Ends every run still "running" with no heartbeat for STALE_RUN_MINUTES (a
 * collector SIGKILLed, or killed before it could mark its runs).
 * Jobs with no beat of their own (read-tracked, for one) have all run in
 * minutes; one that outlives this is marked, and its
 * own finish writes the true status over the mark. One line per run for the
 * health report.
 */
export async function sweepStaleRuns(
  store: StaleRunStore,
  now: Date,
  opts: { dryRun?: boolean } = {},
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - STALE_RUN_MINUTES * 60_000);
  const lines: string[] = [];
  for (const run of await store.runningRuns()) {
    const beat = new Date(run.heartbeatAt);
    if (beat.getTime() >= cutoff.getTime()) continue;
    const error = `aborted (no heartbeat since ${beat.toISOString()})`;
    const name = `${run.job} run ${run.id}`;
    if (opts.dryRun) {
      lines.push(`would mark ${name} failed: ${error}`);
      continue;
    }
    try {
      if (await store.markAborted(run, error, now, cutoff))
        lines.push(`ERROR ${name} ${error}: marked failed`);
    } catch (e) {
      lines.push(
        `ERROR ${name} ${error}, not marked: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return lines;
}

/** sweepStaleRuns' store: tracking.sync_runs, keeping what each run counted. */
export function supabaseStaleRunStore(client: SupabaseClient, workspaceId: string): StaleRunStore {
  const db = client.schema("tracking");
  return {
    async runningRuns() {
      const rows = must(
        await db
          .from("sync_runs")
          .select("id, job, heartbeat_at")
          .eq("workspace_id", workspaceId)
          .eq("status", "running")
          .order("id"),
        "running runs",
      ) as Array<{ id: number; job: string; heartbeat_at: string }>;
      return rows.map((r) => ({ id: r.id, job: r.job, heartbeatAt: r.heartbeat_at }));
    },
    async markAborted(run, error, at, cutoff) {
      const row = must(
        await db.from("sync_runs").select("errors").eq("id", run.id).single(),
        "aborted run errors",
      ) as { errors: unknown };
      const earlier = Array.isArray(row.errors) ? (row.errors as string[]) : [];
      const errors = [error, ...earlier].slice(0, 200);
      const updated = must(
        await db
          .from("sync_runs")
          .update({
            status: "failed",
            finished_at: at.toISOString(),
            error_count: earlier.length + 1,
            errors,
          })
          .eq("id", run.id)
          .eq("status", "running")
          .lt("heartbeat_at", cutoff.toISOString())
          .select("id"),
        "mark run aborted",
      ) as Array<{ id: number }>;
      return updated.length > 0;
    },
  };
}
