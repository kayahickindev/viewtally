// The warm's plan: which views
// a page fires, how they group into the warm's parts, and the keys they are
// stored under. Pure: no I/O and no module state, so the server code that
// reads, fills and warms the cache (./http.server, ./fill.server, ./warm.server)
// and its tests share one plan.

import { claimKey, responseKey } from "./response-cache";
import type { ReadName } from "./reads";
import { parseScope } from "./scope";
import { paneDefaultRange } from "../video-pane";

export type View = {
  route: ReadName;
  query: Record<string, string>;
  params?: Record<string, string>;
};

/**
 * The Overview's reads at one scope (OverviewPage.tsx, overview-data.ts): the
 * series and summary when it has a range, and the default Total top videos.
 */
function overviewViews(scope: Record<string, string>): View[] {
  return [
    ...(scope.from
      ? [
          { route: "overview/series" as const, query: scope },
          { route: "overview/summary" as const, query: scope },
        ]
      : []),
    { route: "overview/virality", query: scope },
    { route: "overview/duration", query: scope },
    { route: "overview/top-videos", query: { ...scope, mode: "total", limit: "3" } },
    { route: "overview/top-videos", query: { ...scope, mode: "total", limit: "102" } },
  ];
}

/**
 * /freshness's input, keyed build|day|~freshness: its third part is where a
 * response key has its route, and no route starts with "~", so it is never
 * served as a body.
 */
export const freshnessKey = (build: string, now: Date) =>
  `${build}|${now.toISOString().slice(0, 10)}|~freshness`;

/** The default views /api/v1/warm computes after each collector run. */
export function defaultViews(today: string): View[] {
  const addDays = (d: string, n: number) =>
    new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
  // OverviewDefaultRange and the Last 30 Days preset (url-state.ts), and All Time.
  const ranges: Record<string, string>[] = [
    { from: addDays(today, -6), to: today },
    { from: addDays(today, -30), to: today },
    {},
  ];
  const views: View[] = [
    { route: "overview/accounts", query: {} },
    { route: "accounts", query: {} },
    // All Videos: newest uploads first, the first page (AllVideos.tsx, use-offset-infinite.ts).
    { route: "videos", query: { sort: "uploadDay:desc", offset: "0", limit: "100" } },
  ];
  for (const r of ranges) views.push(...overviewViews(r));
  views.push(...platformSummaries(ranges[0]), ...platformSummaries(ranges[1]));
  // Last, so collectionViews, trackedViews and warmParts still find the
  // unscoped All Accounts, All Videos' first page and the 7 days first.
  views.push(...last30Lists(ranges[1]));
  return views;
}

/**
 * All Accounts and All Videos on the Last 30 days preset:
 * the exact requests AllAccounts.tsx (fetchAccountRows, no switches) and
 * AllVideos.tsx (videosQuery: the lens rides with onlyUploadedInRange, the
 * newest uploads first, page 1) send for ?from&to.
 */
function last30Lists(range: Record<string, string>): View[] {
  return [
    { route: "accounts", query: { ...range } },
    {
      route: "videos",
      query: {
        ...range,
        onlyUploadedInRange: "true",
        sort: "uploadDay:desc",
        offset: "0",
        limit: "100",
      },
    },
  ];
}

export const LISTS_PART_ID = "lists|last30";

/**
 * Each platform's summary over a range: cold, they ran beside page loads and
 * one fell back to stored totals. Asked by no page group, so a part of their own.
 */
function platformSummaries(range: Record<string, string>): View[] {
  return ["tiktok", "instagram", "facebook"].map((platforms) => ({
    route: "overview/summary",
    query: { ...range, platforms },
  }));
}

export const PLATFORMS_PART_ID = "platforms|7d30d";

/**
 * A collection's first visit (collections/$name.tsx): its
 * Overview tab at the default 7 days, the tab counts (accounts, and one video
 * for the total), and the Videos tab's first page, each scoped to the
 * collection exactly as the page asks.
 */
export function collectionViews(collectionId: string, today: string): View[] {
  const [week] = defaultViews(today).filter((v) => v.route === "overview/series");
  const scope = { ...week.query, collectionIds: collectionId };
  const only = { collectionIds: collectionId };
  return [
    ...overviewViews(scope),
    { route: "accounts", query: only },
    { route: "videos", query: { ...only, offset: "0", limit: "1" } },
    { route: "videos", query: { ...only, sort: "uploadDay:desc", offset: "0", limit: "100" } },
  ];
}

/**
 * What the person who just tracked a link looks at: All Videos'
 * first page, and each read video's pane (VideoDetail.tsx: its Latest row,
 * and its series and summary over the pane's default 7 days). read-tracked's
 * warm computes these before anything else, so the new numbers are served
 * cached seconds after the read, not after the whole warm (about 20 s).
 */
export function trackedViews(videoIds: readonly string[], today: string): View[] {
  const [page1] = defaultViews(today).filter((v) => v.route === "videos");
  const range = paneDefaultRange(today);
  return [
    page1,
    ...videoIds.flatMap((id): View[] => [
      { route: "videos", query: { videoIds: id, offset: "0", limit: "1" } },
      { route: "overview/series", query: { videoIds: id, ...range } },
      { route: "overview/summary", query: { videoIds: id, ...range } },
    ]),
  ];
}

/** Videos a warm computes first at most: read-tracked reads a handful. */
export const MAX_FIRST_VIDEOS = 10;

export const viewKey = (build: string, now: Date, v: View) =>
  responseKey(
    build,
    now.toISOString().slice(0, 10),
    v.route,
    v.params ?? {},
    new URLSearchParams(v.query),
  );

/**
 * The reads a page fires together, which one instance computes when they are
 * cold. On a new data version the Overview's nine calls land on as
 * many instances, and each pulled the 6.7 MB catalog and every video's rows
 * at once: 7 to 8 s, where one instance computes them all in about 2 s. The
 * first read of a group to miss claims it and computes the rest in the
 * background; the others wait for their bodies in the response cache.
 * Null for a read no page fires as a group, and for a filtered scope: only
 * a range (or none) groups, so a caller cannot multiply background reads
 * with one scope after another. A request belongs to its group only when its
 * own key is one of the group's (an extra or repeated query parameter makes
 * it a read of its own).
 */
export function pageGroup(
  route: ReadName,
  query: URLSearchParams,
): { id: string; views: View[] } | null {
  const q = new URLSearchParams(query);
  q.delete("workspaceId");
  if (route === "accounts" || route === "overview/accounts")
    return q.size
      ? null
      : {
          id: "accounts",
          views: [
            { route: "overview/accounts", query: {} },
            { route: "accounts", query: {} },
          ],
        };
  if (!route.startsWith("overview/")) return null;
  // An invalid scope answers 400 on its own; it never claims a group.
  try {
    parseScope(q);
  } catch {
    return null;
  }
  q.delete("mode");
  q.delete("limit");
  if ([...q.keys()].some((k) => k !== "from" && k !== "to")) return null;
  q.sort();
  return { id: `overview|${q}`, views: overviewViews(Object.fromEntries(q)) };
}

/**
 * A unit of the warm, computed on one instance under one claim:
 * a page group (the id, so a reader's cold claim and the warm's never
 * compute the same group side by side), All Videos' first page, /freshness's
 * input, or one collection's first visit.
 */
export interface WarmPart {
  id: string;
  views: View[];
  freshness?: true;
}

export const FRESHNESS_PART: WarmPart = { id: "freshness", views: [], freshness: true };

/**
 * The warm's parts in priority order: the Overview's default 7 days and All
 * Videos' first page first, collections last. Each is a few views, so no
 * request of the split warm comes near Vercel's limit or holds the database
 * for long, and a part that fails costs only itself.
 */
export function warmParts(today: string, collectionIds: readonly string[] = []): WarmPart[] {
  const views = defaultViews(today);
  const group = (v: View) => pageGroup(v.route, new URLSearchParams(v.query))!;
  const [week, month, all] = views.filter((v) => v.route === "overview/virality").map(group);
  const page1 = views.find((v) => v.route === "videos")!;
  const [, month30] = views.filter((v) => v.route === "overview/series");
  return [
    week,
    { id: "videos|page1", views: [page1] },
    group(views.find((v) => v.route === "accounts")!),
    FRESHNESS_PART,
    month,
    { id: LISTS_PART_ID, views: last30Lists(month30.query) },
    all,
    { id: PLATFORMS_PART_ID, views: views.filter((v) => v.query.platforms) },
    ...collectionIds.map((id) => ({ id: `collection|${id}`, views: collectionViews(id, today) })),
  ];
}

/** the one warm per version and 10-minute slot: its claim key. */
export const warmClaimKey = (build: string, now: Date, slotsBack = 0) =>
  claimKey(
    build,
    now.toISOString().slice(0, 10),
    `warm|${Math.floor(now.getTime() / 600_000) - slotsBack}`,
  );
