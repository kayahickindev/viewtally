// One TikTok collector run: every active tracked TikTok account, then every
// single tracked video. I/O is injected so the run logic is testable; the
// runner (scripts/tracking/collect.ts) wires in fetch, yt-dlp
// and Supabase.
//
// Cadence: the run reads each account's listing newest first until it passes
// `windowDays` back, or the whole profile (the full sweep). collect.ts picks
// which from cadence.ts (`plan`); without a plan, the 35-day window runs and
// the full sweep once a week.

import {
  listingReachesCutoff,
  parseListing,
  parseListingEntry,
  parseProfilePage,
  parseVideoPage,
  type TikTokProfile,
  type TikTokVideo,
} from "./tiktok";
import { CreditCapError, isNotFound, type MetaVideo, type TikTokPaidRead } from "./scrapecreators";
import { cleanError, inWindow, withCollectorRun, type CollectorRunResult } from "./collector-run";

export { cleanError };

export interface TrackedAccount {
  id: string;
  handle: string;
  externalId: string | null;
}

export interface SingleVideo {
  id: string;
  externalId: string;
  url: string;
  uploadedAt?: string | null;
  accountId?: string | null;
}

export interface RunCounts {
  accountsSeen: number;
  videosSeen: number;
  snapshotsWritten: number;
  errors: string[];
  /** ScrapeCreators credits this run spent. */
  creditsUsed?: number;
}

export interface SnapshotRow {
  videoId: string;
  video: MetaVideo;
  /** Overrides the store's source, e.g. an exact count read from ScrapeCreators. */
  source?: "public" | "scrapecreators";
}

export type RunStatus = "ok" | "partial" | "failed";

export interface CollectorStore {
  lastFullSweepAt(): Promise<Date | null>;
  startRun(job: string): Promise<number>;
  heartbeat(runId: number, counts: RunCounts): Promise<void>;
  finishRun(runId: number, status: RunStatus, counts: RunCounts): Promise<void>;
  trackedAccounts(): Promise<TrackedAccount[]>;
  singleVideos(): Promise<SingleVideo[]>;
  saveProfile(account: TrackedAccount, profile: TikTokProfile, capturedAt: Date): Promise<void>;
  /** Inserts new videos, refreshes metadata on known ones; returns external id -> video id. */
  saveVideos(accountId: string | null, videos: TikTokVideo[]): Promise<Map<string, string>>;
  /** Appends one snapshot per video; returns rows written. */
  saveSnapshots(rows: SnapshotRow[], capturedAt: Date): Promise<number>;
  /** Every tracked video of this platform: active accounts' and singles, not removed. */
  trackedVideos?(): Promise<TrackedVideo[]>;
  /** Records why the public read missed a video the paid read found; null clears it. */
  setPublicMiss?(videoId: string, reason: string | null, at: Date): Promise<void>;
  /**
   * One 404 from a post read; the second in a row marks the video
   * removed, which ends its reads. Answers whether it is now removed.
   */
  noteNotFound?(videoId: string): Promise<boolean>;
  /**
   * The platform refused a read of this video to logged-out readers:
   * records why and when on the video. The episode keeps its first time.
   */
  noteRestricted?(videoId: string, reason: string, at: Date): Promise<void>;
  /** Reads of these videos got through: their restriction, if any, is over. */
  clearRestricted?(videoIds: string[]): Promise<void>;
  /** Videos whose day 30 (upload day + 30, UTC) is `day`, with what was read of them that day. */
  day30Due?(day: string): Promise<Day30Video[]>;
  /**
   * This platform's accounts whose creator is in a payout program
   * (creators.group_id): the only ones that get exact paid reads.
   * Absent, every account does.
   */
  payoutAccountIds?(): Promise<Set<string>>;
}

/** A video on its payout day, from tracking.day30_reads_due. */
export interface Day30Video {
  id: string;
  externalId: string;
  uploadedAt: string | null;
  /** Its account, for the payout-program gate (needsExact); null for a video with none. */
  accountId?: string | null;
  /** Its account is paused, so the cadence does not read it. */
  paused: boolean;
  /** A read of ours with views today, not excluded. */
  readToday: boolean;
  /** One of them is exact: not a rounded public read (tracking.tiktok_read_rounded). */
  exactToday: boolean;
}

export interface TrackedVideo extends SingleVideo {
  /** Set while the public reads miss this video; it is then tried every run, free first. */
  publicMissAt: Date | null;
  trackingMode?: "account" | "single";
  /** No snapshot of ours with a view count yet; read every run until it has one. */
  neverRead?: boolean;
  /** When the platform first refused our reads of it, while it still does. */
  restrictedAt?: Date | null;
}

export interface CollectorSources {
  /** Plain logged-out GET; resolves to the HTML body. */
  fetchHtml(url: string): Promise<string>;
  /** Runs pinned yt-dlp with `--impersonate chrome`; resolves to stdout. */
  ytdlp(args: string[]): Promise<string>;
  sleep(ms: number): Promise<void>;
}

/** What one run reads, from cadence.ts: its sync_runs job and its window (null: every video). */
export interface RunPlan {
  job: string;
  windowDays: number | null;
}

interface CollectorOptions {
  now: () => Date;
  /** Overrides `mode`, `windowDays` and `fullSweepEveryDays`. */
  plan?: RunPlan;
  mode?: "auto" | "window" | "full";
  windowDays?: number;
  fullSweepEveryDays?: number;
  /** Pause between requests to the same site. */
  pauseMs?: number;
  log?: (line: string) => void;
  /**
   * One paid single-video read (ScrapeCreators /v2/tiktok/video, 1 credit),
   * used twice: exact counts for a video the public page rounds (0.1M steps
   * above 1M views; exact for all six such videos on 2026-10-28), and a
   * tracked video the public reads missed altogether (one in no listing
   * whose page returns no item).
   */
  paidRead?: (url: string) => Promise<TikTokPaidRead | null>;
  creditsUsed?: () => number;
  /** The UTC day's last run (cadence.ts lastCollectOfUtcDay): read what pays at day 30. */
  day30Pass?: boolean;
  /** The UTC day whose day-30 videos the pass reads: the slot's, not the clock's. */
  day30Day?: string;
}

export const WINDOW_JOB = "tiktok-window";
export const FULL_JOB = "tiktok-full";
export const EXACT_FROM_VIEWS = 1_000_000;
/** The public page rounds counts from here up to the nearest 100. */
const ROUNDED_FROM_VIEWS = 10_000;
/** UTC days after upload whose reads fix day 30: payouts read upload day + 30 (imported upload day ±1). */
const DAY30_READ_DAYS = [29, 30, 31];

/**
 * Whether a public read must be replaced by an exact paid one: 1M and more
 * always (0.1M steps), and 10,000 and more on the days around day 30, which
 * payouts and the day-30 lens read (a rounded 49,960 reads 50,000
 * and would cross the 50k milestone). About 3 TikToks a day, 6 credits each.
 * Only for an account whose creator is in a payout program: other accounts
 * keep the rounded counts, which cost nothing.
 */
export function needsExact(
  video: { views: number | null; uploadedAt?: string | null },
  now: Date,
  inProgram: boolean,
): boolean {
  if (!inProgram) return false;
  const views = video.views ?? 0;
  if (views >= EXACT_FROM_VIEWS) return true;
  if (views < ROUNDED_FROM_VIEWS || !video.uploadedAt) return false;
  const day = (t: number) => Math.floor(t / DAY_MS);
  const age = day(now.getTime()) - day(Date.parse(video.uploadedAt));
  return DAY30_READ_DAYS.includes(age);
}
const FIRST_PAGE = 60;
const MAX_ITEMS = 5000;
const DAY_MS = 86_400_000;

const profileUrl = (handle: string) => `https://www.tiktok.com/@${handle}`;

/**
 * The link a video is read from, rebuilt from its numeric id: the stored url
 * is editable by workspace members, so it is never fetched. TikTok, yt-dlp
 * and ScrapeCreators all resolve a video by id under any handle.
 */
function videoUrl(externalId: string): string {
  if (!/^\d{1,25}$/.test(externalId))
    throw new Error(`not a TikTok video id: ${externalId.slice(0, 40)}`);
  return `https://www.tiktok.com/@_/video/${externalId}`;
}

interface AccountListing {
  videos: TikTokVideo[];
  /** Items the listing returned before the window filter. */
  total: number;
  /** The listing reached a video older than the cutoff (window runs). */
  pastCutoff: boolean;
}

async function listAccount(
  sources: CollectorSources,
  handle: string,
  cutoff: Date | null,
): Promise<AccountListing> {
  const url = profileUrl(handle);
  if (!cutoff) {
    const videos = parseListing(await sources.ytdlp(["--flat-playlist", "-J", url]));
    return { videos, total: videos.length, pastCutoff: false };
  }
  for (let n = FIRST_PAGE; ; n *= 2) {
    const videos = parseListing(
      await sources.ytdlp(["--flat-playlist", "--playlist-items", `1:${n}`, "-J", url]),
    );
    if (listingReachesCutoff(videos, n, cutoff) || n >= MAX_ITEMS) {
      return {
        videos: videos.filter((v) => !v.uploadedAt || new Date(v.uploadedAt) >= cutoff),
        total: videos.length,
        pastCutoff: videos.some(
          (v, i) => i >= PINNED_SKIP && v.uploadedAt !== null && new Date(v.uploadedAt) < cutoff,
        ),
      };
    }
  }
}

const PINNED_SKIP = 3;

/**
 * Whether a listing can be trusted to name every video it should: it reached
 * past the window's cutoff, or it returned at least 90% of the videos the
 * profile says it has. TikTok sometimes returns a short listing with no error
 * when it throttles.
 */
function listingComplete(listing: AccountListing, profileVideos: number | null): boolean {
  if (listing.pastCutoff) return true;
  return profileVideos !== null && listing.total >= Math.floor(profileVideos * 0.9);
}

/**
 * Single video: page JSON first, yt-dlp as the fallback. A read without a
 * view count is a miss, never a snapshot (yt-dlp can return a video with
 * no counts).
 */
async function readVideo(sources: CollectorSources, url: string): Promise<TikTokVideo> {
  let pageProblem: string;
  try {
    const page = parseVideoPage(await sources.fetchHtml(url));
    if (page.ok && page.value.views != null) return page.value;
    pageProblem = page.ok
      ? "page has no counts"
      : `page ${page.reason}${page.statusCode !== undefined ? ` ${page.statusCode}` : ""}`;
  } catch (e) {
    pageProblem = cleanError("page", e);
  }
  const parsed = parseListingEntry(JSON.parse(await sources.ytdlp(["--skip-download", "-J", url])));
  if (!parsed) throw new Error(`${pageProblem}; yt-dlp returned no video`);
  if (parsed.views == null) throw new Error(`${pageProblem}; yt-dlp returned no counts`);
  return parsed;
}

/**
 * The listing API sometimes returns a video with views, likes, shares and
 * saves all 0 while its page has the real counts. Any listed video without views is re-read from its page; if
 * that fails it gets no snapshot rather than a false 0.
 */
async function recheckZeroed(
  sources: CollectorSources,
  videos: TikTokVideo[],
  errors: string[],
  pause: () => Promise<void>,
): Promise<TikTokVideo[]> {
  const out: TikTokVideo[] = [];
  for (const v of videos) {
    if (v.views) {
      out.push(v);
      continue;
    }
    try {
      out.push(await readVideo(sources, v.url));
    } catch (e) {
      errors.push(cleanError(`video ${v.externalId} recheck`, e));
    }
    await pause();
  }
  return out;
}

/**
 * Which accounts get exact reads: the store's payout-program
 * accounts. A store that cannot tell, or a read that fails (recorded), gives
 * every account, so a payout read is never lost to it.
 */
async function programGate(store: CollectorStore, errors: string[]) {
  let ids: Set<string> | null = null;
  if (store.payoutAccountIds)
    try {
      ids = await store.payoutAccountIds();
    } catch (e) {
      errors.push(cleanError("payout accounts (exact reads for every account)", e));
    }
  // An account not known (undefined: a store that did not say) is gated in;
  // null is a video with no account, which no payout reads.
  return (accountId: string | null | undefined) =>
    ids === null || accountId === undefined || (!!accountId && ids.has(accountId));
}

/** Replaces rounded counts with exact ones (needsExact); a failed read keeps the public row. */
async function exactRows(
  rows: SnapshotRow[],
  opts: CollectorOptions,
  errors: string[],
  inProgram: boolean,
): Promise<SnapshotRow[]> {
  const paid = opts.paidRead;
  if (!paid || !inProgram) return rows;
  const out: SnapshotRow[] = [];
  for (const row of rows) {
    if (!needsExact(row.video, opts.now(), inProgram)) {
      out.push(row);
      continue;
    }
    try {
      const read = await paid(row.video.url);
      out.push(
        read
          ? {
              ...row,
              video: { ...row.video, ...exactCounts(read.video) },
              source: "scrapecreators",
            }
          : row,
      );
    } catch (e) {
      errors.push(cleanError(`video ${row.video.externalId} exact`, e));
      out.push(row);
    }
  }
  return out;
}

const exactCounts = (v: TikTokVideo) => ({
  views: v.views,
  likes: v.likes,
  comments: v.comments,
  shares: v.shares,
  saves: v.saves,
});

/** Why the public reads missed a video, as stored in videos.public_miss_reason. */
export function publicMissReason(read: TikTokPaidRead, pageProblem: string): string {
  const why = read.flags.length ? read.flags.join(", ") : "no flag on the video";
  return `not in the public listing; ${pageProblem}; ScrapeCreators: ${why}`;
}

/**
 * Videos the run did not snapshot: every single, and the videos of accounts
 * whose listing worked this run, inside the window (or all on the full
 * sweep), plus any video the public reads missed before. Each is tried free
 * first and paid only when that fails. A video is marked a public miss only
 * when its account's listing worked and still left it out, so a blocked
 * listing never turns into paid reads; the mark clears when a free read works.
 */
async function readMissed(
  store: CollectorStore,
  sources: CollectorSources,
  opts: CollectorOptions,
  run: {
    snapshotted: Set<string>;
    listedAccounts: Set<string>;
    freeFailed: Map<string, string>;
    cutoff: Date | null;
    /** null on the full sweep. */
    windowDays: number | null;
    counts: RunCounts;
    inProgram: (accountId: string | null | undefined) => boolean;
  },
  pause: () => Promise<void>,
): Promise<void> {
  if (!store.trackedVideos) return;
  const { snapshotted, listedAccounts, freeFailed, cutoff, counts } = run;
  const windowDays = run.windowDays ?? Infinity;
  const missed = (await store.trackedVideos()).filter((v) => {
    if (snapshotted.has(v.id)) return false;
    if (v.trackingMode !== "single" && !(v.accountId && listedAccounts.has(v.accountId)))
      return false;
    // A known public miss waits for a run whose window holds it (the full
    // sweep for old videos), so short runs never repeat its paid read.
    // A never-read video outside a young run's window waits for a run of 35
    // days or more, so a gone video is not tried paid at every young run.
    return inWindow(v.uploadedAt, cutoff) || (v.neverRead && windowDays > 7);
  });
  for (const v of missed) {
    const capturedAt = opts.now();
    let pageProblem = freeFailed.get(v.id);
    if (pageProblem === undefined) {
      try {
        const video = await readVideo(sources, videoUrl(v.externalId));
        counts.snapshotsWritten += await store.saveSnapshots(
          await exactRows(
            [{ videoId: v.id, video }],
            opts,
            counts.errors,
            run.inProgram(v.accountId),
          ),
          capturedAt,
        );
        counts.videosSeen += 1;
        snapshotted.add(v.id);
        if (v.publicMissAt) await store.setPublicMiss?.(v.id, null, capturedAt);
        await pause();
        continue;
      } catch (e) {
        pageProblem = cleanError("public read", e);
      }
      await pause();
    }
    if (!opts.paidRead) {
      counts.errors.push(`video ${v.externalId}: missed by the public reads (${pageProblem})`);
      continue;
    }
    try {
      const read = await opts.paidRead(videoUrl(v.externalId));
      if (!read) throw new Error("no video in response");
      counts.snapshotsWritten += await store.saveSnapshots(
        [{ videoId: v.id, video: read.video, source: "scrapecreators" }],
        capturedAt,
      );
      counts.videosSeen += 1;
      snapshotted.add(v.id);
      if (!v.publicMissAt) {
        const reason = publicMissReason(read, pageProblem);
        await store.setPublicMiss?.(v.id, reason, capturedAt);
        opts.log?.(`video ${v.externalId}: ${reason}`);
      }
    } catch (e) {
      if (isNotFound(e)) await store.noteNotFound?.(v.id);
      counts.errors.push(cleanError(`video ${v.externalId} paid read`, e));
    }
  }
}

/**
 * The UTC day's last run reads what payouts read at day 30: the
 * day's last read. A paused account's video, which the cadence never reads,
 * gets one read (otherwise day-30 payouts would use stale reads), exact
 * from 10,000 views as on any day 30. A video whose reads today are all
 * rounded public ones gets one exact read. Paid reads stop at the
 * run's credit cap. Only a payout-program account's video gets a paid read
 *: the pass is for payouts, and the others keep their free reads.
 */
async function readDay30(
  store: CollectorStore,
  sources: CollectorSources,
  opts: CollectorOptions,
  counts: RunCounts,
  pause: () => Promise<void>,
  inProgram: (accountId: string | null | undefined) => boolean,
): Promise<void> {
  if (!opts.day30Pass || !store.day30Due) return;
  // The slot's day: a run that crosses midnight still reads the day it was for.
  const due = await store.day30Due(opts.day30Day ?? opts.now().toISOString().slice(0, 10));
  for (const v of due) {
    const capturedAt = opts.now();
    const paid = inProgram(v.accountId) && !!opts.paidRead;
    try {
      if (v.paused && !v.readToday) {
        let video: TikTokVideo | null = null;
        try {
          video = await readVideo(sources, videoUrl(v.externalId));
        } catch (e) {
          if (!paid) throw e;
        }
        await pause();
        const rows = video
          ? await exactRows(
              [{ videoId: v.id, video: { ...video, uploadedAt: v.uploadedAt } }],
              opts,
              counts.errors,
              inProgram(v.accountId),
            )
          : await paidRows(v, opts);
        counts.snapshotsWritten += await store.saveSnapshots(rows, capturedAt);
        counts.videosSeen += 1;
      } else if (v.readToday && !v.exactToday && paid) {
        counts.snapshotsWritten += await store.saveSnapshots(await paidRows(v, opts), capturedAt);
        counts.videosSeen += 1;
      }
    } catch (e) {
      counts.errors.push(cleanError(`video ${v.externalId} day 30`, e));
      if (e instanceof CreditCapError) return;
    }
  }
}

async function paidRows(v: Day30Video, opts: CollectorOptions): Promise<SnapshotRow[]> {
  const read = await opts.paidRead!(videoUrl(v.externalId));
  if (!read) throw new Error("no video in response");
  return [{ videoId: v.id, video: read.video, source: "scrapecreators" }];
}

export async function runTikTokCollector(
  store: CollectorStore,
  sources: CollectorSources,
  opts: CollectorOptions,
): Promise<CollectorRunResult> {
  const log = opts.log ?? (() => {});
  const pause = () => sources.sleep(opts.pauseMs ?? 1500);
  const spec = {
    ...opts,
    jobs: { window: WINDOW_JOB, full: FULL_JOB },
    creditsUsed: () => opts.creditsUsed?.(),
    capEndsRunAs: "failed",
    failedOver: "accounts",
  } as const;
  return withCollectorRun(store, spec, async (run) => {
    const { counts, runId } = run;
    const snapshotted = new Set<string>();
    const listedAccounts = new Set<string>();
    const freeFailed = new Map<string, string>();
    const accounts = await store.trackedAccounts();
    run.accountsTotal = accounts.length;
    const inProgram = opts.paidRead ? await programGate(store, counts.errors) : () => false;
    for (const account of accounts) {
      let profileVideos: number | null = null;
      try {
        const profile = parseProfilePage(await sources.fetchHtml(profileUrl(account.handle)));
        if (profile.ok) {
          profileVideos = profile.value.videoCount;
          await store.saveProfile(account, profile.value, opts.now());
        } else counts.errors.push(`@${account.handle} profile: ${profile.reason}`);
      } catch (e) {
        counts.errors.push(cleanError(`@${account.handle} profile`, e));
      }
      await pause();

      try {
        const capturedAt = opts.now();
        const cutoff = run.cutoff(capturedAt);
        const listing = await listAccount(sources, account.handle, cutoff);
        const listed = listing.videos;
        const videos = await recheckZeroed(sources, listed, counts.errors, pause);
        // A zeroed entry is a degraded read: its '' caption is not trusted.
        const ids = await store.saveVideos(
          account.id,
          listed.map((v) => (v.views || v.caption ? v : { ...v, caption: null })),
        );
        const rows = await exactRows(
          videos.flatMap((video) => {
            const videoId = ids.get(video.externalId);
            return videoId ? [{ videoId, video }] : [];
          }),
          opts,
          counts.errors,
          inProgram(account.id),
        );
        counts.snapshotsWritten += await store.saveSnapshots(rows, capturedAt);
        rows.forEach((r) => snapshotted.add(r.videoId));
        // Only a complete listing lets the missed-video pass treat an absent
        // video as missed; a short one would turn into paid reads.
        if (listingComplete(listing, profileVideos)) listedAccounts.add(account.id);
        else
          counts.errors.push(
            `@${account.handle} listing incomplete: ${listing.total} of ${profileVideos ?? "unknown"}`,
          );
        counts.videosSeen += rows.length;
        counts.accountsSeen += 1;
        log(`@${account.handle}: ${rows.length} videos`);
      } catch (e) {
        run.accountsFailed += 1;
        counts.errors.push(cleanError(`@${account.handle} listing`, e));
        log(`@${account.handle}: listing failed`);
      }
      counts.creditsUsed = opts.creditsUsed?.();
      await store.heartbeat(runId, counts);
      await pause();
    }

    const singlesCutoff = run.cutoff(opts.now());
    const singles = (await store.singleVideos()).filter(
      (s) => !snapshotted.has(s.id) && inWindow(s.uploadedAt, singlesCutoff),
    );
    for (const single of singles) {
      try {
        const capturedAt = opts.now();
        const video = await readVideo(sources, videoUrl(single.externalId));
        await store.saveVideos(null, [video]);
        counts.snapshotsWritten += await store.saveSnapshots(
          await exactRows(
            [{ videoId: single.id, video }],
            opts,
            counts.errors,
            inProgram(single.accountId),
          ),
          capturedAt,
        );
        counts.videosSeen += 1;
        snapshotted.add(single.id);
      } catch (e) {
        // Retried paid with the missed videos below.
        if (!store.trackedVideos) counts.errors.push(cleanError(`video ${single.externalId}`, e));
        freeFailed.set(single.id, cleanError("public read", e));
      }
      await pause();
    }
    if (singles.length) log(`singles: ${singles.length}`);

    const cutoff = run.cutoff(opts.now());
    await readMissed(
      store,
      sources,
      opts,
      {
        snapshotted,
        listedAccounts,
        freeFailed,
        cutoff,
        windowDays: run.windowDays,
        counts,
        inProgram,
      },
      pause,
    );
    await readDay30(store, sources, opts, counts, pause, inProgram);
  });
}
