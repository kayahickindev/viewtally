// Browser calls behind All Accounts and the account detail pane:
// the account panel, its scoped Overview modules, and the account writes.

import { authHeader } from "@/lib/auth-headers";
import { ApiError, apiGet, apiUrl } from "./client";
import type { AccountRow, Platform, Range, AccountTrackResult, VideoRow } from "./types";

export interface AccountQuery {
  from?: string;
  to?: string;
  platforms?: readonly Platform[];
  collectionIds?: readonly string[];
  /** The "Base account stats only on videos uploaded within the selected dates" option. */
  onlyUploadedInRange?: boolean;
}

export function fetchAccountRows(workspaceId: string, q: AccountQuery = {}) {
  return apiGet<AccountRow[]>("accounts", workspaceId, { ...q });
}

export interface AccountPanel extends AccountRow {
  panel: {
    viralVideos: number;
    viralRate: number;
    display: {
      viralVideos: string;
      viralRate: string;
      avgViews: string;
      medianViews: string;
      mostViewed: string;
    };
  };
}

export function fetchAccount(workspaceId: string, id: string, range?: Range) {
  return apiGet<AccountPanel>(`accounts/${encodeURIComponent(id)}`, workspaceId, { ...range });
}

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

type Display = Record<string, { value: number | null; display: string }>;

export interface Summary {
  from: string;
  to: string;
  days: number;
  cards: Display;
  breakdown: { daily: Display; weekly: Display };
  uploads: {
    total: number;
    perDay: number;
    perWeek: number;
    display: { perDay: string; perWeek: string };
  };
}

export interface Duration {
  /** Bracket label ("0-5", ..., "60+") to average views and video count. */
  lengthBrackets: Record<string, { value: number; count: number }>;
  optimalLength: number;
  videosCount: number;
}

const scoped = (accountId: string, range?: Range) => ({ accountIds: [accountId], ...range });

export const fetchAccountSeries = (ws: string, id: string, range: Range) =>
  apiGet<SeriesRow[]>("overview/series", ws, scoped(id, range));
export const fetchAccountSummary = (ws: string, id: string, range: Range) =>
  apiGet<Summary>("overview/summary", ws, scoped(id, range));
export const fetchAccountDuration = (ws: string, id: string) =>
  apiGet<Duration>("overview/duration", ws, scoped(id));
export const fetchAccountTopVideos = (
  ws: string,
  id: string,
  mode: "gains" | "total",
  range: Range,
) => apiGet<VideoRow[]>("overview/top-videos", ws, { ...scoped(id, range), mode, limit: 3 });
export const fetchAccountVideos = (ws: string, id: string, offset: number, limit: number) =>
  apiGet<{ rows: VideoRow[]; total: number }>("videos", ws, {
    accountIds: [id],
    sort: "uploadDay:desc",
    offset,
    limit,
  });

export async function send<T>(
  method: string,
  path: string,
  workspaceId: string,
  body: unknown,
): Promise<T> {
  const res = await fetch(apiUrl(path, workspaceId), {
    method,
    headers: { ...(await authHeader()), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string } | string;
  } | null;
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(
      (typeof e === "string" ? e : e?.message) ?? `${path} answered ${res.status}`,
      res.status,
    );
  }
  return json!.data as T;
}

/** Track Accounts: the server parses every line again and adds the profile links. */
export const trackAccountLinks = (workspaceId: string, links: string[]) =>
  send<AccountTrackResult[]>("POST", "accounts", workspaceId, { links });

export const stopTrackingAccount = (workspaceId: string, id: string) =>
  send<{ id: string; status: string }>("PATCH", `accounts/${encodeURIComponent(id)}`, workspaceId, {
    status: "archived",
  });
