// A collector run's life in the database. Every request
// of a run carries its id (x-tracking-run); the database holds the run's
// write marks until the run ends them as one data version mark.
//
// - startRun, inside the host's lock and before the first write: the run
//   registers, and the marks of every run that is no longer alive (killed,
//   as the host's lock file shows, silent, finished, never registered) end
//   as one mark. When any did, the default
//   views are warmed at that version before this run writes, so the version
//   the dead run left behind is never served cold.
// - beat: the run says it is alive every minute. A run silent for 3 minutes
//   is dead, and the 5-minute sweep ends its marks.
// - finishRun, after the last write (thumbnails and health included): the
//   run's marks end as one data version mark and it is dead. A run moves
//   the version once.

import type { SupabaseClient } from "@supabase/supabase-js";

export const RUN_HEADER = "x-tracking-run";
export const BEAT_MS = 60_000;

type Log = (line: string) => void;

// PGRST202: before the migration, a function is missing.
const missing = (error: { code?: string } | null) => error?.code === "PGRST202";

export async function startRun(
  client: SupabaseClient,
  runId: string,
  /** The run whose lock this host found with its process gone. */
  deadRun: string | undefined,
  log: Log,
  warm: () => Promise<void>,
  /**
   * Another x-tracking-run writer on this host is alive (read-tracked): marks of runs that never registered are then its, not a dead run's.
   */
  otherWriterAlive = false,
): Promise<void> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const { data, error } = await client.schema("tracking").rpc("begin_run", {
    p_run: runId,
    p_dead: deadRun && uuid.test(deadRun) ? deadRun : null,
    p_unregistered_dead: !otherWriterAlive,
  });
  if (missing(error)) return;
  if (error) {
    log(`run not registered: ${error.message}; a dead run's marks wait for the sweep`);
    return;
  }
  const ended = Number(data ?? 0);
  if (!ended) return;
  log(`a dead run's ${ended} marks ended; warming before this run writes`);
  await warm();
}

/** Beats every BEAT_MS until the returned stop is called. A failed beat is logged. */
export function beat(client: SupabaseClient, runId: string, log: Log): () => void {
  const timer = setInterval(() => {
    void Promise.resolve(client.schema("tracking").rpc("beat_run", { p_run: runId })).then(
      ({ error }) => {
        if (error && !missing(error)) log(`run beat failed: ${error.message}`);
      },
      (e) => log(`run beat failed: ${e instanceof Error ? e.message : String(e)}`),
    );
  }, BEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function end(
  client: SupabaseClient,
  fn: "end_run_marks" | "finish_run",
  runId: string,
  log: Log,
) {
  const { data, error } = await client.schema("tracking").rpc(fn, { p_run: runId });
  if (missing(error)) {
    // Finish_run before the migration: end the marks the old way.
    if (fn === "finish_run") await end(client, "end_run_marks", runId, log);
    return;
  }
  log(
    error
      ? `run marks not ended: ${error.message}; the sweep ends them within minutes`
      : `run marks ended: data version ${data}`,
  );
}

export const finishRun = (client: SupabaseClient, runId: string, log: Log) =>
  end(client, "finish_run", runId, log);
