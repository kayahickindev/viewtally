// All Videos' page state to the /api/v1/videos query, and its CSV export
//. Pure, so the page and its tests share one mapping.

import { fixed, toCsv } from "@/lib/csv";
import { toApiSort, type VideoQuery } from "./api/client";
import type { Platform as ApiPlatform, VideoRow } from "./api/types";
import { formatDate, type Platform } from "./format";

interface MetricRuleUi {
  metric: string;
  op: "=" | ">" | ">=" | "<" | "<=";
  value: number | null;
}

export interface VideosPageState {
  search: string;
  platforms: readonly Platform[];
  lens: { from: string; to: string } | null;
  /** "As of day 30": each video's count on upload day + 30 (payouts' lens). */
  day30: boolean;
  collectionIds: readonly string[];
  sort: readonly { id: string; desc: boolean }[];
  metrics: readonly MetricRuleUi[];
  individualOnly: boolean;
  /** Issue checkboxes ticked: keep only videos with any of these flags. */
  issues: readonly string[];
}

const METRIC_FIELD: Record<string, string> = {
  Views: "views",
  Likes: "likes",
  Comments: "comments",
  Shares: "shares",
  Saves: "saves",
  Length: "lengthSec",
  Engagement: "engagement",
};
const OP: Record<MetricRuleUi["op"], string> = {
  "=": "eq",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

/** Complete rules only, as "views:gte:1000,likes:lt:50". */
export function metricFilterParam(rules: readonly MetricRuleUi[]): string | undefined {
  const parts = rules
    .filter((r) => r.value != null && METRIC_FIELD[r.metric])
    .map((r) => `${METRIC_FIELD[r.metric]}:${OP[r.op]}:${r.value}`);
  return parts.length ? parts.join(",") : undefined;
}

/** The API tracks four platforms; the Snapchat and X toggles match nothing yet. */
function apiPlatforms(platforms: readonly Platform[]): ApiPlatform[] {
  return platforms.filter((p): p is ApiPlatform => p !== "snapchat" && p !== "x");
}

/** The default sort: Upload Date, Descending. */
export const DEFAULT_VIDEO_SORT: { id: string; desc: boolean }[] = [
  { id: "uploadDay", desc: true },
];

export function videosQuery(s: VideosPageState): VideoQuery {
  // Each ticked issue box sends its flag. The API ANDs flags, so a single box
  // maps exactly and several AND together.
  const flag = (id: string) => (s.issues.includes(id) ? true : undefined);
  return {
    platforms: apiPlatforms(s.platforms),
    ...(s.day30
      ? { asOf: "day30" as const }
      : s.lens
        ? { from: s.lens.from, to: s.lens.to, onlyUploadedInRange: true }
        : {}),
    search: s.search.trim() || undefined,
    sort: toApiSort(s.sort),
    collectionIds: s.collectionIds.length ? [...s.collectionIds] : undefined,
    trackingMode: s.individualOnly ? "single" : undefined,
    private: flag("private"),
    notSafe: flag("notSafe"),
    removed: flag("removed"),
    filters: metricFilterParam(s.metrics),
  };
}

/**
 * True when anything narrows the list, so an empty list offers Reset Filters.
 * `scopeCollectionId` is the collection whose tab this is: that collection is
 * the page's scope, not a filter the user can reset.
 */
export function isFiltered(s: VideosPageState, scopeCollectionId?: string): boolean {
  return (
    !!s.search.trim() ||
    s.platforms.length > 0 ||
    s.collectionIds.some((id) => id !== scopeCollectionId) ||
    s.individualOnly ||
    s.issues.length > 0 ||
    !!metricFilterParam(s.metrics) ||
    !!s.lens
  );
}

// ---- CSV --------------------------------------------------------------------------

/** Hashtags written in the caption, in order, without duplicates. */
export function hashtags(caption: string | null): string[] {
  const out: string[] = [];
  for (const m of (caption ?? "").matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const tag = `#${m[1]}`;
    if (!out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out;
}

const CSV_COLUMNS = [
  "Account Name",
  "Platform",
  "Link",
  "Caption",
  "Upload Date",
  "Views",
  "Likes",
  "Comments",
  "Shares",
  "Saves",
  "Total Engagement",
  "Engagement Rate",
  "Viral Performance",
  "View Growth (24h)",
  "View Growth (7d)",
  "View Growth (14d)",
  "View Growth (30d)",
  "Views at Day 30",
  "Length (s)",
  "Song",
  "Hashtags",
  "First Tracked",
  "Last Refreshed",
  "Metrics From",
  "Metrics To",
] as const;

/** Our own rows as CSV: full numbers, ER to two decimals, dates as MM/DD/YYYY. */
export function videosCsv(rows: readonly VideoRow[]): string {
  return toCsv(
    rows.map((r) => [
      r.account.username,
      r.platform,
      r.url,
      r.caption,
      formatDate(r.uploadDay),
      r.views,
      r.likes,
      r.comments,
      r.shares,
      r.saves,
      r.engagement,
      fixed(r.engagementRate, 2),
      fixed(r.outlierMultiplier, 2),
      fixed(r.increase["1d"], 2),
      fixed(r.increase["7d"], 2),
      fixed(r.increase["14d"], 2),
      fixed(r.increase["30d"], 2),
      r.day30,
      r.lengthSec,
      r.sound.name,
      hashtags(r.caption).join(" "),
      r.firstSeenAt.slice(0, 10),
      r.lastRefreshedAt,
      r.metricsFrom,
      r.metricsTo,
    ]),
    CSV_COLUMNS,
    VIDEO_CSV,
  );
}

/** CRLF lines; downloads carry a BOM so Excel reads emoji captions as UTF-8. */
export const VIDEO_CSV = { guardFormulas: true, eol: "\r\n" } as const;
export const VIDEO_DOWNLOAD = { bom: true } as const;
