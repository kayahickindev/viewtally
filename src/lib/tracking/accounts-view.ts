// All Accounts' in-memory filters and CSV export. The account list
// is one page, so search and Advanced filters run on the
// loaded rows.

import { useEffect } from "react";
import { matchesMetricFilters, type AdvancedFilters } from "@/components/tracking/FilterBuilder";
import { fixed, toCsv } from "@/lib/csv";
import type { AccountRow } from "./api/types";
import { addDays } from "../shared/day-math";

/** The account's video count on the platform when known, else what we hold. */
export const videosTotal = (r: AccountRow) => Math.max(r.videosOnPlatform ?? 0, r.videosTracked);

/** Advanced filters and search over the loaded rows (the list is one page). */
export function filterAccounts(
  rows: readonly AccountRow[],
  f: AdvancedFilters,
  search: string,
  today: string,
): AccountRow[] {
  const q = search.trim().toLowerCase().replace(/^@/, "");
  const cutoff = f.hideIfNoPostsIn ? addDays(today, -f.hideIfNoPostsIn) : null;
  return rows.filter((r) => {
    if (q && !r.username.toLowerCase().includes(q)) return false;
    if (cutoff && (!r.lastVideoDay || r.lastVideoDay < cutoff)) return false;
    if (f.issues.length && !f.issues.some((i) => r.flags[i as keyof AccountRow["flags"]]))
      return false;
    return matchesMetricFilters(f.metrics, (m) => {
      switch (m) {
        case "Views":
          return r.views;
        case "Likes":
          return r.likes;
        case "Comments":
          return r.comments;
        case "Shares":
          return r.shares;
        case "Saves":
          return r.saves;
        case "Avg Views":
          return r.avgViewsPerVideo;
        case "Engagement":
          return r.engagement;
      }
      return null;
    });
  });
}

export function accountsCsv(rows: readonly AccountRow[]): string {
  const head = [
    "username",
    "platform",
    "url",
    "videos_tracked",
    "videos_total",
    "views",
    "likes",
    "comments",
    "shares",
    "saves",
    "engagement_rate",
    "avg_views_per_video",
    "viral_performance_rate",
    "followers",
    "last_refreshed_at",
  ];
  return toCsv(
    rows.map((r) => [
      r.username,
      r.platform,
      r.url,
      r.videosTracked,
      videosTotal(r),
      r.views,
      r.likes,
      r.comments,
      r.shares,
      r.saves,
      fixed(r.engagementRate, 2),
      Math.round(r.avgViewsPerVideo),
      r.percentOutperform10x,
      r.followers,
      r.lastRefreshedAt,
    ]),
    head,
    { guardFormulas: true },
  );
}

/**
 * Drops query params the route's validation rejects (`?sort=bogus`, `?tab=Nope`).
 * A parent route passes every param through, so the merged search still carries
 * them; re-validating and replacing keeps the URL saying what the page shows
 *. Returns the validated search for the page to read.
 */
export function useCanonicalSearch<S extends object>(
  search: S,
  validate: (raw: Record<string, unknown>) => S,
  replace: (search: S) => void,
): S {
  const clean = validate(search as Record<string, unknown>);
  const stale =
    JSON.stringify(clean) !== JSON.stringify(search) ||
    [
      ...new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).keys(),
    ].some((k) => !(k in clean));
  useEffect(() => {
    if (stale) replace(clean);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale, JSON.stringify(clean)]);
  return clean;
}
