// Browser client for the tracking data API (/api/v1). Every call
// carries the member's session and the active workspace.

import { useQuery } from "@tanstack/react-query";
import { authHeader } from "@/lib/auth-headers";
import { queryClient } from "@/lib/query-client";
import { STALE_HEADER, staleRefresher } from "./stale-refresh";
import type { AccountRow, Platform, RunInfo, VideoRow } from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | readonly string[] | null | undefined>;

export function apiUrl(path: string, workspaceId: string, params: Params = {}): string {
  const q = new URLSearchParams({ workspaceId });
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) continue;
    q.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  return `/api/v1/${path}?${q}`;
}

/** Asks the active tracking-api queries again after a stale answer. */
const refresher = staleRefresher(
  () => void queryClient.invalidateQueries({ queryKey: ["tracking-api"], refetchType: "active" }),
);

export async function apiGet<T>(path: string, workspaceId: string, params?: Params): Promise<T> {
  const res = await fetch(apiUrl(path, workspaceId, params), { headers: await authHeader() });
  if (res.headers?.get(STALE_HEADER)) refresher.stale();
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new ApiError(body?.error?.message ?? `${path} answered ${res.status}`, res.status);
  }
  // the handler answers { data } on success, { error: { message } } otherwise.
  return ((await res.json()) as { data: T }).data;
}

// ---- sorting -----------------------------------------------------------------------

/** The table's column ids to the API's sort fields (engine.videoSortFields). */
export const VIDEO_SORT_FIELD: Record<string, string> = {
  account: "username",
  caption: "caption",
  views: "views",
  likes: "likes",
  comments: "comments",
  engagementRate: "engagementRate",
  viralPerformance: "outlierMultiplier",
  uploadDay: "uploadDay",
};

/** "views:desc,uploadDay:asc"; columns the API cannot sort are skipped. */
export function toApiSort(levels: readonly { id: string; desc: boolean }[]): string | undefined {
  const keys = levels
    .filter((l) => VIDEO_SORT_FIELD[l.id])
    .map((l) => `${VIDEO_SORT_FIELD[l.id]}:${l.desc ? "desc" : "asc"}`);
  return keys.length ? keys.join(",") : undefined;
}

// ---- endpoints ---------------------------------------------------------------------

export interface VideoQuery {
  platforms?: readonly Platform[];
  from?: string;
  to?: string;
  /** Only videos uploaded in the range; rides on every lens. */
  onlyUploadedInRange?: boolean;
  search?: string;
  sort?: string;
  collectionIds?: readonly string[];
  videoIds?: readonly string[];
  trackingMode?: "single";
  /** Issue checkboxes: true keeps only flagged videos. */
  removed?: boolean;
  private?: boolean;
  notSafe?: boolean;
  /** "views:gte:1000,likes:lt:50" (engine.parseMetricRules). */
  filters?: string;
  asOf?: "day30";
}

export async function apiPost<T>(path: string, workspaceId: string, body: unknown): Promise<T> {
  const res = await fetch(apiUrl(path, workspaceId), {
    method: "POST",
    headers: { ...(await authHeader()), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string };
  } | null;
  if (!res.ok)
    throw new ApiError(json?.error?.message ?? `${path} answered ${res.status}`, res.status);
  return json!.data as T;
}

export interface TrackResult {
  line: string;
  status: "added" | "already" | "account" | "stopped" | "invalid";
  videoId?: string;
  reason?: string;
}

export function trackVideos(
  workspaceId: string,
  body: { links: string; collectionIds?: string[]; newCollection?: string },
) {
  return apiPost<{ results: TrackResult[]; collectionIds: string[] }>(
    "videos/track",
    workspaceId,
    body,
  );
}

export function addVideosToCollections(
  workspaceId: string,
  body: { videoIds: string[]; collectionIds: string[]; newCollection?: string },
) {
  return apiPost<{ added: number; collectionIds: string[] }>(
    "videos/collections",
    workspaceId,
    body,
  );
}

/** Every row the query reaches, 500 at a time (Export Video Data). */
export async function fetchAllVideos(
  workspaceId: string,
  q: VideoQuery,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<VideoRow[]> {
  const out: VideoRow[] = [];
  for (;;) {
    if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
    const page = await fetchVideos(workspaceId, q, out.length, 500);
    out.push(...page.rows);
    onProgress?.(out.length, page.total);
    if (!page.rows.length || out.length >= page.total) return out;
  }
}

/** One day of a scoped series (GET /overview/series): cumulative counts. */
export interface SeriesRow {
  day: string;
  views: number;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number;
  uploads: number;
  tracked: number;
}

type Metric = { value: number | null; display: string };
export interface Summary {
  from: string;
  to: string;
  days: number;
  cards: Record<"views" | "likes" | "comments" | "shares" | "saves" | "engagement", Metric>;
  breakdown: {
    daily: Record<"views" | "likes" | "comments" | "shares" | "saves" | "engagement", Metric>;
    weekly: Record<"views" | "likes" | "comments" | "shares" | "saves" | "engagement", Metric>;
  };
  uploads: {
    total: number;
    perDay: number;
    perWeek: number;
    display: { perDay: string; perWeek: string };
  };
}

export function fetchSeries(
  workspaceId: string,
  q: { videoIds?: string[]; from?: string; to?: string },
) {
  return apiGet<SeriesRow[]>("overview/series", workspaceId, q);
}

export function fetchSummary(
  workspaceId: string,
  q: { videoIds?: string[]; from?: string; to?: string },
) {
  return apiGet<Summary>("overview/summary", workspaceId, q);
}

export function fetchVideos(
  workspaceId: string,
  q: VideoQuery,
  offset: number,
  limit: number,
): Promise<{ rows: VideoRow[]; total: number }> {
  return apiGet("videos", workspaceId, { ...q, offset, limit });
}

export function fetchAccounts(workspaceId: string, q: { from?: string; to?: string } = {}) {
  return apiGet<AccountRow[]>("accounts", workspaceId, q);
}

interface FreshnessTile {
  videos: number;
  staleVideos: number;
  lastRefreshedAt: string | null;
}

export interface Freshness {
  now: string;
  /** How often each platform and age band is read (cadence.ts). */
  cadence: string;
  platforms: (FreshnessTile & { platform: Platform; accounts: number })[];
  accounts: (FreshnessTile & { id: string; platform: Platform; username: string })[];
  singles: FreshnessTile;
  runs: (RunInfo & { nextRunAt: string | null })[];
}

/** Tracked videos, stale videos and the latest refresh, summed over platforms. */
export function freshnessTotals(f: Freshness) {
  const videos = f.platforms.reduce((n, p) => n + p.videos, 0);
  const staleVideos = f.platforms.reduce((n, p) => n + p.staleVideos, 0);
  const lastRefreshedAt =
    f.platforms
      .map((p) => p.lastRefreshedAt)
      .filter((t): t is string => !!t)
      .sort()
      .at(-1) ?? null;
  return { videos, staleVideos, lastRefreshedAt };
}

export function useFreshness(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["tracking-api", "freshness", workspaceId],
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    queryFn: () => apiGet<Freshness>("freshness", workspaceId!),
  });
}
