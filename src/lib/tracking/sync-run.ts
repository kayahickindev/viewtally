// One home for a tracking.sync_runs row: the start insert, the heartbeat and finish updates, the error cap, the
// status rule and the column map. The collector and its
// side jobs all write through here.

import type { SupabaseClient } from "@supabase/supabase-js";
import { must } from "../shared/supabase-result";

/** Errors kept on a run row; error_count still counts every one. */
export const SYNC_RUN_ERROR_CAP = 200;

type SyncRunStatus = "ok" | "partial" | "failed";

/** What a run counted. A field left undefined is not written. */
interface SyncRunCounts {
  errors: string[];
  /** Defaults to errors.length. */
  errorCount?: number;
  accountsSeen?: number;
  videosSeen?: number;
  snapshotsWritten?: number;
  /** ScrapeCreators credits the run spent; creditsSince (run-planning.ts) sums them. */
  creditsUsed?: number;
}

/** The column map, in the order every writer has always sent it. */
export function syncRunColumns(c: SyncRunCounts): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (c.accountsSeen !== undefined) row.accounts_seen = c.accountsSeen;
  if (c.videosSeen !== undefined) row.videos_seen = c.videosSeen;
  if (c.snapshotsWritten !== undefined) row.snapshots_written = c.snapshotsWritten;
  row.error_count = c.errorCount ?? c.errors.length;
  row.errors = c.errors.slice(0, SYNC_RUN_ERROR_CAP);
  if (c.creditsUsed !== undefined) row.credits_used = c.creditsUsed;
  return row;
}

/**
 * The status rule: failed when every unit the run tried failed, partial when
 * anything logged an error, ok otherwise. A run that tried nothing is not failed.
 */
export function syncRunStatus(tried: number, failed: number, errors: number): SyncRunStatus {
  if (tried > 0 && failed === tried) return "failed";
  return errors > 0 ? "partial" : "ok";
}

/** Inserts a running row and returns its id. */
export async function startSyncRun(
  client: SupabaseClient,
  run: { workspaceId: string; job: string; source?: string },
): Promise<number> {
  const row = must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .insert({
        workspace_id: run.workspaceId,
        job: run.job,
        ...(run.source !== undefined ? { source: run.source } : {}),
        status: "running",
      })
      .select("id")
      .single(),
    "start run",
  ) as { id: number };
  return row.id;
}

/** Records what a running run has counted so far. */
export async function heartbeatSyncRun(
  client: SupabaseClient,
  id: number,
  counts: SyncRunCounts,
  at: Date = new Date(),
): Promise<void> {
  must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .update({ heartbeat_at: at.toISOString(), ...syncRunColumns(counts) })
      .eq("id", id),
    "heartbeat",
  );
}

/** Closes a run with its status and what it counted. */
export async function finishSyncRun(
  client: SupabaseClient,
  id: number,
  run: SyncRunCounts & { status: SyncRunStatus; finishedAt?: Date },
): Promise<void> {
  const { status, finishedAt, ...counts } = run;
  const at = (finishedAt ?? new Date()).toISOString();
  must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .update({ status, finished_at: at, heartbeat_at: at, ...syncRunColumns(counts) })
      .eq("id", id),
    "finish run",
  );
}
