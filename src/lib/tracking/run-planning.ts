import type { SupabaseClient } from "@supabase/supabase-js";
import { pages } from "../shared/pages";
import { must } from "../shared/supabase-result";
import type { CreditRun } from "./cadence";

/**
 * A run a credit cap or the balance floor stopped (meta-collector withRun
 * records it as "run: ..." on a partial run) did not read everything it
 * planned, so it never counts as covering its tier.
 */
export const stoppedByCredits = (errors: unknown) =>
  Array.isArray(errors) &&
  errors.some(
    (e) => typeof e === "string" && /^run: (ScrapeCreators credit cap|LOW CREDITS)/.test(e),
  );

/**
 * A TikTok account listing that came back short of the profile's own count
 * (TikTok throttles with no error) left that account's videos unread. TikTok listings are
 * free, so such a run does not count as a read and the overdue tier catches
 * up at the next collect. Only a count proves a listing short: "of
 * unknown" (the profile page failed) or a listing that threw (a gone handle,
 * on every run) still counts, so one bad account never reruns the sweep all
 * day. Instagram and Facebook runs always count: a rerun costs about 480
 * credits, and the collector-health check flags the account instead.
 */
const listingShort = (job: string, errors: unknown) =>
  job.startsWith("tiktok-") &&
  Array.isArray(errors) &&
  errors.some((e) => typeof e === "string" && /^@\S+ listing incomplete: \d+ of \d+/.test(e));

/** Whether a finished run covers its tier for planTier: it read everything it planned. */
export const countsAsRead = (job: string, errors: unknown) =>
  !stoppedByCredits(errors) && !listingShort(job, errors);

/**
 * Each job's last ok or partial run start that read all it planned, for
 * cadence.ts's planTier (pickLastReads).
 */
export async function lastRunStarts(
  client: SupabaseClient,
  workspaceId: string,
  jobs: string[],
): Promise<Record<string, Date>> {
  const rows = must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .select("job, started_at, errors")
      .eq("workspace_id", workspaceId)
      .in("job", jobs)
      .in("status", ["ok", "partial"])
      .order("started_at", { ascending: false })
      .limit(200),
    "last runs",
  ) as Array<{ job: string; started_at: string; errors: unknown }>;
  return pickLastReads(rows);
}

/**
 * lastRunStarts' rule on rows newest first. Per job, oldest first: a short
 * run counts only when the run before it was short and did not count, so short
 * runs alternate between a catch-up and a read. A throttled account then costs
 * at most one extra sweep per short run and still gets every other catch-up.
 */
export function pickLastReads(
  rows: Array<{ job: string; started_at: string; errors: unknown }>,
): Record<string, Date> {
  const out: Record<string, Date> = {};
  const prevShortUncounted = new Map<string, boolean>();
  for (const r of [...rows].reverse()) {
    if (stoppedByCredits(r.errors)) continue;
    const short = listingShort(r.job, r.errors);
    const counts = !short || prevShortUncounted.get(r.job) === true;
    prevShortUncounted.set(r.job, short && !counts);
    if (counts) out[r.job] = new Date(r.started_at);
  }
  return out;
}

/** The handle of a run error that left an Instagram account's listing unread, if it is one. */
export function missedIgListing(e: unknown): string | null {
  if (typeof e !== "string") return null;
  return /^@(\S+) listing: /.exec(e)?.[1]?.toLowerCase() ?? null;
}

/**
 * Catch-ups one sweep's missed listings get: the old 12 h cycle's
 * most. A listing still failing then waits for the next sweep, so a 72 h
 * full sweep's miss never re-lists the account at every collect for 3 days.
 */
export const MAX_CATCH_UPS = 4;

type SweepRow = { job: string; status: string; started_at: string; errors: unknown };
const okOrPartial = (r: SweepRow) => r.status === "ok" || r.status === "partial";
/** A sweep that read all it could: a credit-capped one never names the accounts after the cap. */
const finishedSweep = (r: SweepRow) => okOrPartial(r) && !stoppedByCredits(r.errors);

/**
 * The Instagram accounts the single-account catch-up reads: those
 * whose listing the last ok or partial `sweepJob` run missed (one a credit
 * cap stopped is passed over: it never reached the accounts after it), less those a
 * later catch-up read. Rows newest first. A catch-up that a credit cap stopped,
 * or that failed, clears nothing and ends catch-ups until the next sweep,
 * so a stuck one never repeats its spend at every collect. Otherwise a listing
 * that keeps failing is caught up at each collect until the next sweep, at
 * most MAX_CATCH_UPS times (a large account's whole listing can cost dozens
 * of credits).
 */
export function pickCatchUp(rows: SweepRow[], sweepJob: string, catchUpJob: string): string[] {
  const sweep = rows.find((r) => r.job === sweepJob && finishedSweep(r));
  if (!sweep || !Array.isArray(sweep.errors)) return [];
  const due = new Set(sweep.errors.map(missedIgListing).filter((h): h is string => h !== null));
  let catchUps = 0;
  for (const r of rows) {
    if (r.started_at <= sweep.started_at) break;
    if (r.job !== catchUpJob) continue;
    if (!okOrPartial(r) || stoppedByCredits(r.errors)) return [];
    catchUps += 1;
    const missed = new Set(Array.isArray(r.errors) ? r.errors.map(missedIgListing) : []);
    for (const h of [...due]) if (!missed.has(h)) due.delete(h);
  }
  return catchUps >= MAX_CATCH_UPS ? [] : [...due].sort();
}

interface InstagramCatchUp {
  handles: string[];
  /** A handle the full sweep missed is due: the catch-up lists whole accounts, not the window. */
  full: boolean;
}

/**
 * The Instagram catch-up: the accounts the last full sweep missed,
 * plus those the 35-day window run missed when it ran after that sweep, since
 * the window is what reads day 30 every 12 hours now. With any full miss due
 * the catch-up lists whole accounts, so it clears both kinds; otherwise it
 * lists the window alone.
 */
export function pickInstagramCatchUp(
  rows: SweepRow[],
  jobs: { full: string; window: string; catchUp: string },
): InstagramCatchUp {
  const full = pickCatchUp(rows, jobs.full, jobs.catchUp);
  const lastFull = rows.find((r) => r.job === jobs.full && finishedSweep(r));
  const lastWindow = rows.find((r) => r.job === jobs.window && finishedSweep(r));
  const window =
    lastWindow && (!lastFull || lastWindow.started_at > lastFull.started_at)
      ? pickCatchUp(rows, jobs.window, jobs.catchUp)
      : [];
  return { handles: [...new Set([...full, ...window])].sort(), full: full.length > 0 };
}

/** pickInstagramCatchUp on the workspace's runs. */
export async function catchUpHandles(
  client: SupabaseClient,
  workspaceId: string,
  jobs: { full: string; window: string; catchUp: string },
): Promise<InstagramCatchUp> {
  const rows = must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .select("job, status, started_at, errors")
      .eq("workspace_id", workspaceId)
      .in("job", [jobs.full, jobs.window, jobs.catchUp])
      .order("started_at", { ascending: false })
      .limit(60),
    "catch-up runs",
  ) as SweepRow[];
  return pickInstagramCatchUp(rows, jobs);
}

/** ScrapeCreators credits every run started since `since` spent, whatever its status. */
export async function creditsSince(
  client: SupabaseClient,
  workspaceId: string,
  since: Date,
): Promise<number> {
  const rows = must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .select("credits_used")
      .eq("workspace_id", workspaceId)
      .gte("started_at", since.toISOString()),
    "credits since",
  ) as Array<{ credits_used: number | null }>;
  return rows.reduce((n, r) => n + (r.credits_used ?? 0), 0);
}

/** Every run started since `since`, as the credit runway reads it. */
export async function creditRuns(
  client: SupabaseClient,
  workspaceId: string,
  since: Date,
): Promise<CreditRun[]> {
  const rows = await pages<{
    job: string;
    started_at: string;
    credits_used: number | null;
    errors: unknown;
  }>("credit runs", (from, to) =>
    client
      .schema("tracking")
      .from("sync_runs")
      .select("job, started_at, credits_used, errors")
      .eq("workspace_id", workspaceId)
      .gte("started_at", since.toISOString())
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
  );
  return rows.map((r) => ({
    job: r.job,
    startedAt: r.started_at,
    credits: r.credits_used ?? 0,
    errors: Array.isArray(r.errors)
      ? r.errors.filter((e): e is string => typeof e === "string")
      : [],
  }));
}
