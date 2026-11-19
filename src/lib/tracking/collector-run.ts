// One collector run's lifecycle, shared by the
// TikTok, Instagram, Facebook and Graph collectors: which job runs, the
// counts, the status rule and the finishing write. The collectors' named
// options record where they differ (collector-run-status.test.ts pins each):
// a credit cap that escapes to the run ends it `partial` on Meta and `failed`
// on TikTok, and Graph counts failures over connected accounts only.

import { CreditCapError } from "./scrapecreators";
import { syncRunStatus } from "./sync-run";
import type { CollectorStore, RunCounts, RunPlan, RunStatus } from "./tiktok-collector";

const DAY_MS = 86_400_000;

/** Error text safe to store: one line, bounded, no query strings. */
export function cleanError(where: string, e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const line = text.split("\n").find((l) => l.trim() !== "") ?? "error";
  return `${where}: ${line.replace(/\?[^\s]*/g, "?…").slice(0, 300)}`;
}

/** Inside the run's window; no cutoff (a full sweep) or no upload time is always inside. */
export const inWindow = (uploadedAt: string | null | undefined, cutoff: Date | null) =>
  !cutoff || !uploadedAt || new Date(uploadedAt) >= cutoff;

interface CollectorRunSpec {
  /** Overrides `mode`, `windowDays` and `fullSweepEveryDays`. */
  plan?: RunPlan;
  mode?: "auto" | "window" | "full";
  /** Days back the window reads (35); with a fixed job, null is a full read. */
  windowDays?: number | null;
  fullSweepEveryDays?: number;
  /** The window and full sweep jobs, or one job that every run records (Graph). */
  jobs: { window: string; full: string } | { fixed: string };
  now: () => Date;
  /** Read into the counts when the run finishes; absent, they keep what the work set. */
  creditsUsed?: () => number | undefined;
  /** How a credit cap that escapes the work ends the run. */
  capEndsRunAs: "partial" | "failed";
  /** Which accounts the "every account failed" rule counts: all of them, or connected ones. */
  failedOver: "accounts" | "connected";
}

interface CollectorRun {
  runId: number;
  full: boolean;
  /** Null on a full read. */
  windowDays: number | null;
  /** The window's start for a read at `at`; null on a full read. */
  cutoff: (at: Date) => Date | null;
  counts: RunCounts;
  /** Set by the work: its accounts, the connected ones among them (Graph), and how many failed. */
  accountsTotal: number;
  connectedTotal: number;
  accountsFailed: number;
}

export interface CollectorRunResult {
  runId: number;
  job: string;
  status: RunStatus;
  counts: RunCounts;
}

/**
 * Picks the job, records the run, runs `work` and finishes the run: `failed`
 * when every counted account failed, `partial` with any error, else `ok`. A
 * throw out of the work is recorded as a `run:` error and ends the run
 * `failed`, or `capEndsRunAs` for a credit cap (everything saved before stands).
 */
export async function withCollectorRun(
  store: Pick<CollectorStore, "startRun" | "finishRun"> &
    Partial<Pick<CollectorStore, "lastFullSweepAt">>,
  spec: CollectorRunSpec,
  work: (run: CollectorRun) => Promise<void>,
): Promise<CollectorRunResult> {
  let windowDays = spec.windowDays ?? 35;
  let full: boolean;
  let job: string;
  if ("fixed" in spec.jobs) {
    full = spec.windowDays === null;
    job = spec.jobs.fixed;
  } else if (spec.plan) {
    full = spec.plan.windowDays === null;
    windowDays = spec.plan.windowDays ?? windowDays;
    job = spec.plan.job;
  } else {
    const mode = spec.mode ?? "auto";
    full = mode === "full";
    if (mode === "auto") {
      const last = await store.lastFullSweepAt!();
      full =
        !last || spec.now().getTime() - last.getTime() >= (spec.fullSweepEveryDays ?? 7) * DAY_MS;
    }
    job = full ? spec.jobs.full : spec.jobs.window;
  }
  const runId = await store.startRun(job);
  const run: CollectorRun = {
    runId,
    full,
    windowDays: full ? null : windowDays,
    cutoff: (at) => (full ? null : new Date(at.getTime() - windowDays * DAY_MS)),
    counts: { accountsSeen: 0, videosSeen: 0, snapshotsWritten: 0, errors: [], creditsUsed: 0 },
    accountsTotal: 0,
    connectedTotal: 0,
    accountsFailed: 0,
  };
  const finish = async (status: RunStatus) => {
    if (spec.creditsUsed) run.counts.creditsUsed = spec.creditsUsed();
    await store.finishRun(runId, status, run.counts);
    return { runId, job, status, counts: run.counts };
  };
  try {
    await work(run);
  } catch (e) {
    run.counts.errors.push(cleanError("run", e));
    return finish(e instanceof CreditCapError ? spec.capEndsRunAs : "failed");
  }
  const counted = spec.failedOver === "connected" ? run.connectedTotal : run.accountsTotal;
  return finish(syncRunStatus(counted, run.accountsFailed, run.counts.errors.length));
}
