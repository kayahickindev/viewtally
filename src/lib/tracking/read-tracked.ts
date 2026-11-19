// The first read of a video tracked by link, within seconds of it being
// added. The collectors alone would read it
// at the platform's next slot, up to 3 hours (TikTok) or 6 hours (Instagram,
// Facebook) later. The read-tracked job (scripts/tracking/read-tracked.ts)
// stays running and looks every READ_TRACKED_POLL_SECONDS for the
// videos Track created: no upload time yet, no snapshot at all, and no
// attempt. It reads them through the collectors' own single reads, so the
// numbers, views basis and cross-posts are the collectors'.
//
// Each new video gets exactly one attempt here, however often the
// job looks: before reading, the run claims the video by setting
// public_miss_at with FIRST_READ_PENDING, and a claimed video is never picked
// again. A read that worked clears the claim; one that missed leaves its
// reason (firstReadMissed), so a failing link costs one read, never one per
// look against the credit budget. A run killed mid-read leaves the claim too.
//
// A read whose author is an active tracked account files the video as that
// account's (tracking_mode 'account'), which payouts count; the pasted
// link's handle is never trusted for that. Only TikTok and Instagram: their
// account listings read every video the account posts, while Facebook's
// lists reels only and has no missed-video pass, so a Facebook video stays a
// single, read every slot, until its page's listing returns it (the
// collector store then files it as the page's). A read that fails waits
// for the platform's next slot, which reads every never-read single. An
// imported video always comes with imported snapshots, and a listed one
// with its own, so neither is picked.

import type { CadencePlatform } from "./cadence";
import { CreditCapError, type ScClient } from "./scrapecreators";
import type {
  CollectorSources,
  CollectorStore,
  RunPlan,
  SingleVideo,
  TrackedVideo,
} from "./tiktok-collector";

/**
 * How often the resident job looks for a new tracked link. One
 * indexed read of the videos without an upload time (under 1 ms in the
 * database), so a link waits 1.5 s on average for its read to start.
 */
export const READ_TRACKED_POLL_SECONDS = 3;
/** A video tracked longer ago than this is left to the cadence. */
export const READ_TRACKED_LOOKBACK_HOURS = 24;
/** Videos one platform's run reads at most; the rest wait for the cadence. */
export const READ_TRACKED_MAX_VIDEOS = 50;
/**
 * ScrapeCreators credits one platform's run may spend: one per Instagram reel
 * or Facebook reel, plus a cross-post read for a combined account's reel;
 * TikTok pays only when its free read misses.
 */
const READ_TRACKED_CREDIT_CAP = 120;
/** Credits all read-tracked runs may spend in any 24 hours. */
export const READ_TRACKED_DAILY_CREDITS = 300;
/**
 * Credits of the collectors' daily budget read-tracked never touches, so the
 * scheduled listings and the day-30 exact reads, which payouts read, always
 * have them (the collectors burn about 1,650 a day; cadence.ts).
 */
export const READ_TRACKED_CREDIT_RESERVE = 1_000;

/** The credit cap for one platform's run; 0 means no paid reads. */
export function runCreditCap(spent: {
  /** Every job's credits in the last 24 hours. */
  all: number;
  /** read-tracked's own credits in the last 24 hours, this tick's earlier platforms included. */
  tracked: number;
  dailyBudget: number;
}): number {
  return Math.max(
    0,
    Math.min(
      READ_TRACKED_CREDIT_CAP,
      READ_TRACKED_DAILY_CREDITS - spent.tracked,
      spent.dailyBudget - READ_TRACKED_CREDIT_RESERVE - spent.all,
    ),
  );
}

/**
 * Beside a collector run: the job never takes the collector's lock,
 * so a scheduled collect always finds it free, and it reads while a collect
 * runs instead of waiting up to 46 minutes for Instagram's full pass. It is a
 * run of its own in the database (scripts/tracking/run-marks.ts): it
 * registers, beats and finishes, so its marks are one data version mark at
 * its end and a killed run's end within minutes, and the collector's begin
 * and finish never end them while it beats. While the collector's marks are
 * pending the response cache keeps bodies per minute, so the
 * version this run moves is served cached again within the minute.
 * A run stops reading READ_TRACKED_RUN_MINUTES after it starts.
 */
const READ_TRACKED_RUN_MINUTES = 5;

const MINUTE_MS = 60_000;

/** When a run started at `start` stops reading. */
export function readDeadline(start: Date): Date {
  return new Date(start.getTime() + READ_TRACKED_RUN_MINUTES * MINUTE_MS);
}

/** public_miss_reason while a run holds a video's one attempt. */
export const FIRST_READ_PENDING = "read-tracked: first read started";

/** public_miss_reason for a first read that left the video without a snapshot. */
export function firstReadMissed(errors: readonly string[], externalId: string): string {
  const mine = errors.find(
    (e) => e.startsWith(`video ${externalId}:`) || e.startsWith(`video ${externalId} `),
  );
  return `read-tracked: first read missed${mine ? ` (${mine})` : ""}; the platform's next slot reads it`.slice(
    0,
    500,
  );
}

export class ReadDeadlineError extends Error {}

/**
 * Deadlines a timer has already cut. A timer can fire a millisecond before
 * now() reaches the deadline, so the clock alone would let the next read in
 * right after a cut; a cut deadline refuses every later read.
 */
const cutDeadlines = new WeakSet<Date>();

/** Rejects once `deadline` passes, whatever `work` is doing; the run moves on and its writes stop. */
export function untilDeadline<T>(
  deadline: Date,
  now: () => Date,
  work: () => Promise<T>,
): Promise<T> {
  const left = deadline.getTime() - now().getTime();
  if (left <= 0 || cutDeadlines.has(deadline))
    return Promise.reject(new ReadDeadlineError("read-tracked: past its deadline"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work(),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        cutDeadlines.add(deadline);
        reject(new ReadDeadlineError("read-tracked: past its deadline"));
      }, left);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The collector's public sources, each call cut at `deadline`. */
export function sourcesUntil(
  sources: CollectorSources,
  deadline: Date,
  now = () => new Date(),
): CollectorSources {
  return {
    fetchHtml: (url) => untilDeadline(deadline, now, () => sources.fetchHtml(url)),
    ytdlp: (args) => untilDeadline(deadline, now, () => sources.ytdlp(args)),
    sleep: sources.sleep,
  };
}

/**
 * ScrapeCreators calls cut at `deadline`, as a credit cap: the Meta collectors
 * stop paid reads and keep what they saved (status partial).
 */
export function scUntil(sc: ScClient, deadline: Date, now = () => new Date()): ScClient {
  return {
    ...sc,
    get: (route, params) =>
      untilDeadline(deadline, now, () => sc.get(route, params)).catch((e) => {
        throw e instanceof ReadDeadlineError ? new CreditCapError(e.message) : e;
      }),
  };
}

/**
 * How long after the deadline an in-flight paid fetch is aborted. The cut
 * (untilDeadline's timer, read as a credit cap) must land first: a timeout
 * set to exactly the time left can fire a millisecond before it, and the run
 * then ends as a timeout error instead of a credit cap.
 */
const PAID_ABORT_GRACE_MS = 50;

/**
 * A ScrapeCreators fetch cut at the deadline: none starts after it, and one
 * in flight is aborted PAID_ABORT_GRACE_MS after it.
 */
export function paidFetchUntil(
  doFetch: typeof fetch,
  deadline: Date,
  now = () => new Date(),
): typeof fetch {
  return (input, init) => {
    // A request that would start after the deadline (a 5xx retry waking just
    // after it) never goes out: the grace is for a call already in flight.
    if (now().getTime() >= deadline.getTime())
      return Promise.reject(new ReadDeadlineError("read-tracked: past its deadline"));
    return doFetch(input, {
      ...init,
      signal: AbortSignal.any([
        ...(init?.signal ? [init.signal] : []),
        AbortSignal.timeout(
          Math.max(1, deadline.getTime() + PAID_ABORT_GRACE_MS - now().getTime()),
        ),
      ]),
    });
  };
}

export const readTrackedJob = (platform: CadencePlatform) => `${platform}-tracked`;

/** The run plan: a week's window, which a never-read video (no upload time yet) is always inside. */
export const readTrackedPlan = (platform: CadencePlatform): RunPlan => ({
  job: readTrackedJob(platform),
  windowDays: 7,
});

export interface NewVideo {
  id: string;
  platform: string;
  externalId: string;
  url: string;
  accountId: string | null;
  createdAt: string;
  /** public_miss_at: set once a run claimed the video's one attempt (or a collector's public read missed it). */
  attemptedAt: string | null;
}

/**
 * Per platform, the videos to read: never attempted, with no snapshot of any
 * source, oldest first, at most READ_TRACKED_MAX_VIDEOS.
 */
export function pickNewTracks(
  videos: readonly NewVideo[],
  withSnapshots: ReadonlySet<string>,
): Map<CadencePlatform, NewVideo[]> {
  const out = new Map<CadencePlatform, NewVideo[]>();
  for (const v of [...videos].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    const platform = v.platform as CadencePlatform;
    if (!["tiktok", "instagram", "facebook"].includes(platform)) continue;
    if (withSnapshots.has(v.id) || v.attemptedAt) continue;
    const list = out.get(platform) ?? [];
    if (list.length < READ_TRACKED_MAX_VIDEOS) list.push(v);
    out.set(platform, list);
  }
  return out;
}

/**
 * A collector store that lists no accounts and holds only `videos` as its
 * singles, so a collector run reads just them (free first, paid on a miss).
 * Everything else, the views basis and cross-post owners included, is the
 * platform's own store. Each read's author handle lands in `authors`, by
 * external id.
 */
export function onlyTheseVideos<S extends CollectorStore>(
  store: S,
  videos: readonly NewVideo[],
  authors: Map<string, string> = new Map(),
): S {
  const singles: SingleVideo[] = videos.map((v) => ({
    id: v.id,
    externalId: v.externalId,
    url: v.url,
    uploadedAt: null,
    accountId: v.accountId,
  }));
  const tracked: TrackedVideo[] = singles.map((s) => ({
    ...s,
    publicMissAt: null,
    trackingMode: "single",
    neverRead: true,
  }));
  return {
    ...store,
    trackedAccounts: async () => [],
    singleVideos: async () => singles,
    trackedVideos: async () => tracked,
    saveVideos: async (accountId, read) => {
      for (const v of read) if (v.handle) authors.set(v.externalId, v.handle);
      return store.saveVideos(accountId, read);
    },
  };
}

export interface ActiveAccount {
  id: string;
  platform: string;
  handle: string;
}

/**
 * The videos to file as an account's: read on TikTok or Instagram, authored
 * by an active account of that platform, and pasted under that account's
 * handle or none. A link that named another account's handle is left a
 * single and reported.
 */
export function promotions(
  platform: CadencePlatform,
  videos: readonly NewVideo[],
  authors: ReadonlyMap<string, string>,
  accounts: readonly ActiveAccount[],
): { promote: Array<{ videoId: string; accountId: string }>; mismatched: string[] } {
  const promote: Array<{ videoId: string; accountId: string }> = [];
  const mismatched: string[] = [];
  if (platform !== "tiktok" && platform !== "instagram") return { promote, mismatched };
  const byHandle = new Map(
    accounts.filter((a) => a.platform === platform).map((a) => [a.handle.toLowerCase(), a.id]),
  );
  for (const v of videos) {
    const author = authors.get(v.externalId);
    const accountId = author ? byHandle.get(author.toLowerCase()) : undefined;
    if (!author || !accountId) continue;
    if (v.accountId && v.accountId !== accountId) {
      mismatched.push(`${v.externalId}: pasted under another account, read as @${author}`);
      continue;
    }
    promote.push({ videoId: v.id, accountId });
  }
  return { promote, mismatched };
}
