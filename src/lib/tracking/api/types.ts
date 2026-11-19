// Types of the tracking data API (/api/v1).

import type { TrackingApi } from "./engine";

export const PLATFORMS = ["tiktok", "instagram", "youtube", "facebook"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** How a daily row was made; see tracking.rollup_video_daily. */
type DailyMethod = "snapshot" | "backfill" | "interpolated" | "carried";

export interface Range {
  from: string;
  to: string;
}

/** Shared request scope: one field per filter. */
export interface Scope {
  platforms?: Platform[];
  accountIds?: string[];
  videoIds?: string[];
  collectionIds?: string[];
  matchAllCollections?: boolean;
  /** UTC days, inclusive; absent = lifetime. */
  range?: Range;
  onlyUploadedInRange?: boolean;
  /** "single" keeps only individually tracked videos (Advanced > Individual Videos). */
  trackingMode?: "account" | "single";
  /** Issue filters: true keeps only flagged videos, false drops them, absent keeps all. */
  flags?: { removed?: boolean; private?: boolean; notSafe?: boolean };
}

export interface Values {
  views: number;
  likes: number | null;
  comments: number | null;
  /** null = the platform does not give it (Instagram without Graph), never 0. */
  shares: number | null;
  saves: number | null;
  /**
   * Instagram's own views of the same reading (video_daily.views_ig_only);
   * absent where the source does not carry it.
   */
  viewsIgOnly?: number | null;
}

/**
 * A video's day-30 views as payouts read them: tracking.payout_views_at
 * at the ledger's upload day + the program's bonus window (30 days today).
 */
export interface Day30Reading {
  /** The imported upload day where there is one, else the UTC day. */
  uploadDay: string;
  targetDay: string;
  /** null while the window is open, or with no reading at all. */
  views: number | null;
  /** "pending" while the window is open, else payout_views_at's method. */
  method: string;
  /** A backfilled reading's capture time: the first read, taken after day 30. */
  firstReadAt?: string | null;
}

/**
 * Why a video has no day-30 count: its first read came after day
 * 30, so tracking began later, or it has no reading at all.
 */
export interface Day30Unknown {
  reason: "first_read_after_day_30" | "no_reading";
  /** The first read's capture time, when known. */
  firstReadAt: string | null;
}

export interface DayRow extends Values {
  day: string;
  method: DailyMethod;
}

export interface TotalsRow extends Values {
  day: string;
}

export interface VideoMeta {
  id: string;
  platform: Platform;
  /** null for a single video (tracked by URL, not through an account). */
  accountId: string | null;
  username: string;
  url: string;
  caption: string | null;
  uploadDay: string | null;
  /** The upload instant, ISO UTC: it orders one upload day's videos. Absent in fixtures. */
  uploadedAt?: string | null;
  firstSeenAt: string;
  lastRefreshedAt: string | null;
  lengthSec: number | null;
  sound: { name: string | null; link: string | null };
  trackingMode: "account" | "single";
  flags: { removed: boolean; private: boolean; hiddenStats: boolean; notSafe: boolean };
  collectionIds: string[];
  /** The cover as the collector read it (expires), and our stored copy in the video-thumbnails bucket. */
  thumbnailSourceUrl?: string | null;
  thumbnailPath?: string | null;
}

export interface AccountMeta {
  id: string;
  platform: Platform;
  username: string;
  url: string;
  trackingWindow: "latest_200" | "latest_500" | "all" | number;
  /** When the account was added (creator_accounts.created_at); null in fixtures. */
  addedAt?: string | null;
  videosOnPlatform: number | null;
  followers: number | null;
  following: number | null;
  /** Followers at the end of the day before the range and of its last day. */
  followersInRange: { from: number | null; to: number | null } | null;
  lastRefreshedAt: string | null;
  /** Paused: its videos are not read by design, so it is never stale. */
  paused?: boolean;
  flags: { removed: boolean; private: boolean };
  /** The collections that hold the account itself (collection_accounts); absent in fixtures. */
  collectionIds?: string[];
}

export interface RunInfo {
  job: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
}

/**
 * The reads an answer's last refreshes came from: the transaction
 * snapshot they were read in, and the data version that snapshot saw.
 */
export interface ReadsAsOf {
  snapshot: string;
  version: string;
}

/** Where the API reads from: tracking.* in production, a fixture in tests. */
export interface TrackingSource {
  /** Today's UTC day. */
  today: string;
  /** The current instant, ISO. */
  now: string;
  catalog(range?: Range): Promise<{
    videos: VideoMeta[];
    accounts: AccountMeta[];
    /**
     * The transaction snapshot whose reads set the videos' lastRefreshedAt,
     * and the data version it saw, when the source knows them.
     */
    readsAsOf?: ReadsAsOf | null;
  }>;
  /** Each video's daily row on the day, or its last before it; absent before the upload day. Keyed `${id}|${day}`. */
  rowsAt(
    pairs: ReadonlyArray<readonly [videoId: string, day: string]>,
  ): Promise<Map<string, DayRow>>;
  /** Sum of the videos' daily rows for each day in [from, to]. */
  totals(videoIds: readonly string[], from: string, to: string): Promise<TotalsRow[]>;
  /**
   * rowsAt and totals with every row on the platform's basis, for range
   * lenses: imported-history rows less the video's offset.
   * Without them a range reads rowsAt and totals.
   */
  lensRowsAt?(
    pairs: ReadonlyArray<readonly [videoId: string, day: string]>,
  ): Promise<Map<string, DayRow>>;
  lensTotals?(videoIds: readonly string[], from: string, to: string): Promise<TotalsRow[]>;
  history(videoId: string, from: string, to: string): Promise<DayRow[]>;
  /** Each video's day-30 reading on the payouts basis, keyed by id; absent without an upload day. */
  day30(videoIds: readonly string[]): Promise<Map<string, Day30Reading>>;
  runs(): Promise<RunInfo[]>;
  /** Short-lived links to stored thumbnails, keyed by path. Absent in tests. */
  thumbnailLinks?(paths: readonly string[]): Promise<Map<string, string>>;
  /**
   * Each video's current cover link, keyed by id: a kept catalog
   * row's link can be older than the data version for a video with a stored
   * copy, so a copy that cannot be signed falls back to this, never the kept
   * link. Absent: the catalog's link is current.
   */
  thumbnailSources?(videoIds: readonly string[]): Promise<Map<string, string | null>>;
}

export interface VideoRow {
  id: string;
  platform: Platform;
  url: string;
  caption: string | null;
  account: { id: string | null; username: string };
  uploadDay: string | null;
  firstSeenAt: string;
  lastRefreshedAt: string | null;
  lengthSec: number | null;
  sound: { name: string | null; link: string | null };
  trackingMode: "account" | "single";
  flags: { removed: boolean; private: boolean; hiddenStats: boolean; notSafe: boolean };
  views: number;
  /** Instagram-only views; equal to views for our creators today. */
  viewsIgOnly: number | null;
  likes: number | null;
  comments: number;
  shares: number | null;
  saves: number | null;
  engagement: number;
  engagementRate: number;
  metricsFrom: string | null;
  metricsTo: string | null;
  outlierMultiplier: number;
  viralLabel: string;
  increase: { "1d": number; "7d": number; "14d": number; "30d": number };
  /** The payouts reading at upload day + 30 (Day30Reading.views); null while pending or unknown. */
  day30: number | null;
  /** Set when the video has no honest day-30 count. */
  day30Unknown?: Day30Unknown | null;
  /** A link the browser can load now: our stored copy, else the platform's (may have expired). */
  thumbnailUrl: string | null;
  collectionIds: string[];
}

export interface AccountRow {
  id: string;
  platform: Platform;
  username: string;
  url: string;
  trackingWindow: AccountMeta["trackingWindow"];
  videosTracked: number;
  videosOnPlatform: number | null;
  views: number;
  likes: number;
  comments: number;
  shares: number | null;
  saves: number | null;
  engagement: number;
  engagementRate: number;
  /** views / videosTracked; in range mode the "Average Views per Video" figure. */
  avgViewsPerVideo: number;
  posting: { from: string; to: string; cells: [string, number][]; total: number; perDay: number };
  meanViews: number;
  medianViews: number;
  mostViewed: number;
  percentOutperform10x: number;
  percentOutperform25x: number;
  viralVideos: number;
  followers: number | null;
  following: number | null;
  followersChange: { from: number; to: number; change: number } | null;
  /** Its least recently read video, by our own reads (cadence.ts leastRecentRead). */
  lastRefreshedAt: string | null;
  /** Paused: not read by design; the page shows "Paused", never stale. */
  paused: boolean;
  /** The earliest first-seen of its videos, else when the account was added. */
  firstTrackedAt: string | null;
  firstVideoDay: string | null;
  lastVideoDay: string | null;
  /** Added, and no collector has read it yet. */
  pendingFirstRefresh: boolean;
  flags: { removed: boolean; private: boolean; empty: boolean };
}

/** One line of a Track Accounts press, as POST /accounts answers it. */
export interface AccountTrackResult {
  line: string;
  status: "added" | "reactivated" | "already" | "paused" | "skipped";
  accountId?: string;
  platform?: Platform;
  handle?: string;
  reason?: string;
}

/** One read's input, as ./reads takes it (moved from ./http.server). */
export interface TrackingRequest {
  api: TrackingApi;
  scope: Scope;
  query: URLSearchParams;
  params: Record<string, string>;
}
