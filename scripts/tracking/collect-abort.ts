// What the collector does when it is told to stop. A supervisor (cron's
// timeout, systemd, a CI job's cancel) sends SIGTERM, and SIGKILL some seconds
// later, so every run this
// process has open is marked failed through its store's own finish path within
// the deadline, no new run starts, and the process exits 143. A run whose mark
// never lands is left to the health sweep (sweepStaleRuns in health.ts).
import type { RunCounts, RunStatus } from "../../src/lib/tracking/tiktok-collector";

/** Most supervisors wait at least this long before SIGKILL; past it, the sweep covers the run. */
export const ABORT_DEADLINE_MS = 15_000;

/**
 * Beats every open run on a clock, so a phase with no heartbeat of its own (a
 * collector's singles, missed reads or day-30 pass) never looks dead to the
 * health sweep on another host.
 */
export const LIVE_BEAT_MS = 5 * 60_000;

interface RunStore {
  startRun(job: string): Promise<number>;
  finishRun(runId: number, status: RunStatus, counts: RunCounts): Promise<void>;
  heartbeat?(runId: number, counts: RunCounts): Promise<void>;
}

interface OpenRun {
  store: RunStore;
  /** The collector's own counts from its last heartbeat. */
  counts: RunCounts;
}

export function collectAbort(opts: {
  log: (line: string) => void;
  exit: (code: number) => void;
  deadlineMs?: number;
  beatMs?: number;
}) {
  const open = new Map<number, OpenRun>();
  const pending = new Set<Promise<unknown>>();
  let signal: string | null = null;
  let step = "start";
  let credits: (() => number) | undefined;
  let cleanup: () => Promise<void> = async () => {};

  /** Keeps a store write in flight in view, so the marks wait for it. */
  const watch = <T>(write: Promise<T>): Promise<T> => {
    pending.add(write);
    const done = () => pending.delete(write);
    write.then(done, done);
    return write;
  };

  const beats = setInterval(() => {
    for (const [runId, run] of open)
      if (run.store.heartbeat)
        watch(run.store.heartbeat(runId, run.counts)).catch((e) =>
          opts.log(`run ${runId} beat failed: ${e instanceof Error ? e.message : String(e)}`),
        );
  }, opts.beatMs ?? LIVE_BEAT_MS);
  beats.unref?.();

  const mark = async (runId: number, run: OpenRun, error: string) => {
    try {
      await run.store.finishRun(runId, "failed", {
        ...run.counts,
        // First: the row keeps 200 errors.
        errors: [error, ...run.counts.errors],
        creditsUsed: credits?.() ?? run.counts.creditsUsed,
      });
      opts.log(`run ${runId} marked failed: ${error}`);
    } catch (e) {
      opts.log(
        `run ${runId} not marked failed: ${e instanceof Error ? e.message : String(e)}; the health sweep will`,
      );
    }
  };

  return {
    stopped: () => signal !== null,

    /** The step in progress, named in the abort; the credits it has spent so far go with it. */
    at(next: string) {
      step = next;
      credits = undefined;
    },
    credits(read: () => number) {
      credits = read;
    },

    /** What runs after the marks, once: the run marks end and the lock goes. */
    setCleanup(next: () => Promise<void>) {
      cleanup = next;
    },

    /** The same store, with its runs in view. After the signal it starts nothing and the abort stands. */
    track<S extends RunStore>(store: S): S {
      const tracked: S = {
        ...store,
        startRun: async (job: string) => {
          if (signal) throw new Error(`${signal}: ${job} not started`);
          const runId = await watch(
            store.startRun(job).then((id) => {
              open.set(id, {
                store,
                counts: { accountsSeen: 0, videosSeen: 0, snapshotsWritten: 0, errors: [] },
              });
              return id;
            }),
          );
          return runId;
        },
        finishRun: async (runId: number, status: RunStatus, counts: RunCounts) => {
          if (signal) return;
          const run = open.get(runId);
          open.delete(runId);
          await watch(
            store.finishRun(runId, status, counts).catch((e) => {
              // Not finished after all: still this process's to mark.
              if (run) open.set(runId, { ...run, counts });
              throw e;
            }),
          );
        },
      };
      if (store.heartbeat)
        tracked.heartbeat = async (runId: number, counts: RunCounts) => {
          if (signal) return;
          const run = open.get(runId);
          if (run) run.counts = counts;
          // Watched: a beat landing after the mark would overwrite its errors.
          await watch(store.heartbeat!(runId, counts));
        };
      return tracked;
    },

    async onSignal(name: "SIGTERM" | "SIGINT") {
      if (signal) return;
      signal = name;
      clearInterval(beats);
      const error = `aborted: ${name} at ${step}`;
      opts.log(`${name}: marking this process's open runs failed (${step})`);
      const work = (async () => {
        await Promise.allSettled([...pending]);
        await Promise.all([...open].map(([runId, run]) => mark(runId, run, error)));
        await cleanup().catch((e) => opts.log(`cleanup after ${name} failed: ${e}`));
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          opts.log(`${name}: the marks passed their deadline; the health sweep takes the rest`);
          resolve();
        }, opts.deadlineMs ?? ABORT_DEADLINE_MS);
      });
      await Promise.race([work, deadline]);
      clearTimeout(timer);
      opts.exit(143);
    },
  };
}
