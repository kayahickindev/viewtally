// The Overview's data on the tracking API (/api/v1), and the pure shaping each module needs: the chart's daily and
// cumulative points, the By Day and Upload Activity tables, CSV export and the
// module layout Edit Modules keeps per browser.

import { useQuery } from "@tanstack/react-query";
import { toCsv, type CsvCell } from "@/lib/csv";
import { apiGet } from "./api/client";
import { PLATFORMS, type Platform as ApiPlatform, type VideoRow } from "./api/types";
import { readStored, writeStored } from "./url-state";
import { formatCompact, formatInteger, type Platform } from "./format";

// ---- filters into API params ------------------------------------------------------

export interface OverviewFilters {
  collectionIds: string[];
  /** Account ids and `single:{platform}:{handle}` groups. */
  accountIds: string[];
  /** The multi-select's values; Snapchat and X are listed but never tracked. */
  platforms: Platform[];
  range: { from: string; to: string } | null;
  /** The calendar's "Only show videos uploaded in date range" switch (off by default). */
  uploadedOnly?: boolean;
}

type ScopeParams = Record<string, string | readonly string[] | undefined>;

/**
 * The shared scope as query params, or null when the filters can match no
 * video (only untracked platforms picked), so the modules show their empty
 * state without asking the API for a platform it would refuse.
 */
export function scopeParams(f: OverviewFilters): ScopeParams | null {
  const platforms = f.platforms.filter((p): p is ApiPlatform =>
    (PLATFORMS as readonly string[]).includes(p),
  );
  if (f.platforms.length && !platforms.length) return null;
  return {
    platforms,
    accountIds: f.accountIds,
    collectionIds: f.collectionIds,
    from: f.range?.from,
    to: f.range?.to,
    onlyUploadedInRange: f.uploadedOnly && f.range ? "true" : undefined,
  };
}

// ---- endpoint shapes ----------------------------------------------------------------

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

interface Shown {
  value: number | null;
  display: string;
}

export const KPI_KEYS = ["views", "engagement", "likes", "comments", "shares", "saves"] as const;
export type KpiKey = (typeof KPI_KEYS)[number];

export const KPI_TITLE: Record<KpiKey, string> = {
  views: "Views",
  engagement: "Engagement",
  likes: "Likes",
  comments: "Comments",
  shares: "Shares",
  saves: "Saves",
};

/**
 * Each KPI's comparison color, with a light-on-dark twin.
 */
export const COMPARE_COLOR: Record<KpiKey, { light: string; dark: string }> = {
  views: { light: "#c084fc", dark: "#d8b4fe" },
  engagement: { light: "#3b82f6", dark: "#60a5fa" },
  likes: { light: "#bfdbfe", dark: "#bfdbfe" },
  comments: { light: "#1d4ed8", dark: "#3b82f6" },
  shares: { light: "#1e40af", dark: "#818cf8" },
  saves: { light: "#60a5fa", dark: "#93c5fd" },
};

export interface Summary {
  from: string;
  to: string;
  days: number;
  cards: Record<KpiKey, Shown>;
  breakdown: { daily: Record<KpiKey, Shown>; weekly: Record<KpiKey, Shown> };
  uploads: {
    total: number;
    perDay: number;
    perWeek: number;
    display: { perDay: string; perWeek: string };
  };
}

interface FilterAccount {
  id: string;
  kind: "account" | "single";
  platform: ApiPlatform;
  username: string;
  videos: number;
}

export interface Duration {
  lengthBrackets: Record<string, { value: number; count: number }>;
  optimalLength: number | null;
  videosCount: number;
}

export interface Virality {
  bands: Record<string, number>;
  videosCount: number;
}

// ---- hooks ---------------------------------------------------------------------------

function useOverviewQuery<T>(
  name: string,
  workspaceId: string | undefined,
  params: ScopeParams | null,
  empty: T,
  extra: ScopeParams = {},
  enabled = true,
) {
  return useQuery({
    queryKey: ["tracking-api", "overview", name, workspaceId, params, extra],
    enabled: !!workspaceId && enabled,
    staleTime: 60_000,
    queryFn: async () => (params ? apiGet<T>(name, workspaceId!, { ...params, ...extra }) : empty),
  });
}

/** Series and summary need a range: a cleared range reads "-". */
export function useSeries(ws: string | undefined, p: ScopeParams | null) {
  return useOverviewQuery<SeriesRow[]>("overview/series", ws, p, [], {}, !!p?.from);
}

export function useSummary(ws: string | undefined, p: ScopeParams | null) {
  return useOverviewQuery<Summary | null>("overview/summary", ws, p, null, {}, !!p?.from);
}

export function useDuration(ws: string | undefined, p: ScopeParams | null, enabled = true) {
  const empty: Duration = { lengthBrackets: {}, optimalLength: null, videosCount: 0 };
  return useOverviewQuery<Duration>("overview/duration", ws, p, empty, {}, enabled);
}

export function useVirality(ws: string | undefined, p: ScopeParams | null, enabled = true) {
  return useOverviewQuery<Virality>(
    "overview/virality",
    ws,
    p,
    { bands: {}, videosCount: 0 },
    {},
    enabled,
  );
}

export type TopMode = "gains" | "total";

/** Most Viral Videos and Video Stats: by range views (Gains) or lifetime views (Total). */
export function useTopVideos(
  ws: string | undefined,
  p: ScopeParams | null,
  mode: TopMode,
  limit: number,
  enabled = true,
) {
  // Gains without a range has nothing to rank; it reads as Total, like the lens.
  return useOverviewQuery<VideoRow[]>(
    "overview/top-videos",
    ws,
    p,
    [],
    { mode, limit: String(limit) },
    enabled,
  );
}

export function useFilterAccounts(ws: string | undefined) {
  return useQuery({
    queryKey: ["tracking-api", "overview", "accounts", ws],
    enabled: !!ws,
    staleTime: 5 * 60_000,
    queryFn: () => apiGet<FilterAccount[]>("overview/accounts", ws!),
  });
}

/** The day panel: videos by the metric gained on that day. */
export function useDayVideos(
  ws: string | undefined,
  p: ScopeParams | null,
  day: string | null,
  metric: KpiKey,
) {
  const sortField = metric === "engagement" ? "engagement" : metric;
  return useQuery({
    queryKey: ["tracking-api", "overview", "day", ws, p, day, sortField],
    enabled: !!ws && !!day,
    queryFn: async () =>
      p
        ? (
            await apiGet<{ rows: VideoRow[]; total: number }>("videos", ws!, {
              ...p,
              from: day!,
              to: day!,
              sort: `${sortField}:desc`,
              limit: "50",
            })
          ).rows
        : [],
  });
}

/** "charlie_creator (instagram)" with "[18 videos]" for a handle tracked video by video. */
export function accountOption(a: FilterAccount) {
  return {
    value: a.id,
    label: `${a.username} (${a.platform})`,
    hint: a.kind === "single" ? (a.videos === 1 ? "[video]" : `[${a.videos} videos]`) : undefined,
  };
}

/** One entry of the Overview's All Accounts filter: its value lists every filter id it stands for. */
interface AccountFilterOption {
  value: string;
  label: string;
  hint?: string;
  platform: ApiPlatform;
  ids: string[];
}

const IDS_SEP = "|";

/**
 * The All Accounts list. Each handle appears once: an
 * account as "username (platform)", a handle tracked video by video as
 * "username (platform) [18 videos]". Where we track a handle both ways the two collapse into the account's entry, "[+39 videos]"
 * noting the separately tracked ones, and picking it filters both.
 */
export function accountFilterOptions(list: readonly FilterAccount[]): AccountFilterOption[] {
  const byHandle = new Map<string, FilterAccount[]>();
  for (const a of list) {
    const k = `${a.platform}:${a.username.toLowerCase()}`;
    byHandle.set(k, [...(byHandle.get(k) ?? []), a]);
  }
  return [...byHandle.values()].map((group) => {
    const account = group.find((a) => a.kind === "account");
    const singles = group.filter((a) => a.kind === "single");
    const ids = group.map((a) => a.id);
    if (!account) {
      const n = singles.reduce((t, a) => t + a.videos, 0);
      return {
        ...accountOption({ ...singles[0], videos: n }),
        platform: singles[0].platform,
        ids,
        value: ids.join(IDS_SEP),
      };
    }
    const extra = singles.reduce((t, a) => t + a.videos, 0);
    return {
      value: ids.join(IDS_SEP),
      label: `${account.username} (${account.platform})`,
      hint: extra ? `[+${extra} ${extra === 1 ? "video" : "videos"}]` : undefined,
      platform: account.platform,
      ids,
    };
  });
}

/** The picked entries for the filter's stored ids, and back. */
export function pickedAccountOptions(
  options: readonly AccountFilterOption[],
  ids: readonly string[],
) {
  const set = new Set(ids);
  return options.filter((o) => o.ids.every((id) => set.has(id))).map((o) => o.value);
}
export function accountIdsOf(values: readonly string[]): string[] {
  return values.flatMap((v) => v.split(IDS_SEP));
}

/**
 * The handle a row shows. A video tracked by URL can arrive without a
 * username; the link still names it, so the row never shows a bare "@".
 */
export function displayHandle(v: Pick<VideoRow, "account" | "url">): string {
  if (v.account.username) return v.account.username;
  const m = /\/@([^/?#]+)/.exec(v.url) ?? /instagram\.com\/([^/?#]+)\/(?:reel|p)\//.exec(v.url);
  if (!m) return "unknown";
  try {
    return decodeURIComponent(m[1]);
  } catch {
    // A malformed escape in a stored link shows as typed.
    return m[1];
  }
}

// ---- gains -------------------------------------------------------------------------

/**
 * One day's gain for a whole scope. A scope's total does not fall from people
 * un-liking or un-sharing (one video's fall is lost among the others' gains);
 * it falls when the basis switches or two reads disagree, for example when
 * imported days carry a larger share count than the collector's reads. A fall
 * reads 0; an unknown metric stays unknown.
 */
export function dayGain(to: number | null, before: number | null): number | null {
  return to == null ? null : Math.max(0, to - (before ?? 0));
}

/** A metric's gain over the series: its day gains added up, so a fall on one day takes nothing back. */
function seriesGain(rows: readonly SeriesRow[], k: KpiKey): number | null {
  let sum: number | null = null;
  for (let i = 1; i < rows.length; i++) {
    const g = dayGain(rows[i][k] as number | null, rows[i - 1][k] as number | null);
    if (g != null) sum = (sum ?? 0) + g;
  }
  return sum;
}

/**
 * The summary's KPI cards and averages built from the series' day gains, so
 * they are never negative. A metric the summary gives as unknown stays
 * unknown; until a series of the summary's days arrives, a fall reads 0.
 */
export function steadySummary(summary: Summary, rows: readonly SeriesRow[]): Summary {
  const matched = rows.length > 1 && rows.length - 1 === summary.days;
  const gain = (k: KpiKey): number | null => {
    const v = summary.cards[k].value;
    if (v == null) return null;
    return matched ? (seriesGain(rows, k) ?? 0) : Math.max(0, v);
  };
  const gains = Object.fromEntries(KPI_KEYS.map((k) => [k, gain(k)])) as Record<
    KpiKey,
    number | null
  >;
  const shown = (v: number | null, display: (n: number) => string) => ({
    value: v,
    display: v == null ? "–" : display(v),
  });
  const per = (mult: number) =>
    Object.fromEntries(
      KPI_KEYS.map((k) => {
        const g = gains[k];
        return [
          k,
          shown(g == null || !summary.days ? null : (g / summary.days) * mult, (n) =>
            formatInteger(n),
          ),
        ];
      }),
    ) as Record<KpiKey, Shown>;
  return {
    ...summary,
    cards: Object.fromEntries(KPI_KEYS.map((k) => [k, shown(gains[k], formatCompact)])) as Record<
      KpiKey,
      Shown
    >,
    breakdown: { daily: per(1), weekly: per(7) },
  };
}

// ---- chart -------------------------------------------------------------------------

interface ChartPoint {
  day: string;
  value: number | null;
  /** The day before's value, for "vs yesterday". */
  previous: number | null;
  uploads: number;
}

/**
 * The main chart's points from the cumulative series (first row = the day
 * before the range). Daily: the gain of each range day. Cumulative: the
 * running total, from the day before the range (that first point is drawn
 * too).
 */
export function chartPoints(
  rows: readonly SeriesRow[],
  metric: KpiKey,
  mode: "daily" | "cumulative",
): ChartPoint[] {
  const val = (r: SeriesRow) => r[metric] as number | null;
  if (mode === "cumulative")
    return rows.map((r, i) => ({
      day: r.day,
      value: val(r),
      previous: i ? val(rows[i - 1]) : null,
      uploads: r.uploads,
    }));
  const gains = rows.slice(1).map((r, i) => dayGain(val(r), val(rows[i])));
  return rows.slice(1).map((r, i) => ({
    day: r.day,
    value: gains[i],
    previous: i ? gains[i - 1] : null,
    uploads: r.uploads,
  }));
}

/**
 * Today is incomplete: the chart draws a dashed horizontal line at
 * yesterday's level across the last segment, next to the real (lower) value.
 * `held` carries that line.
 */
export function withTodayHeld<T extends { day: string; value: number | null }>(
  points: readonly T[],
  today: string,
): (T & { held: number | null })[] {
  const last = points.length - 1;
  const hold = last >= 1 && points[last].day === today ? points[last - 1].value : null;
  return points.map((p, i) => ({ ...p, held: hold != null && i >= last - 1 ? hold : null }));
}

// ---- breakdown tables ----------------------------------------------------------------

interface ByDayRow {
  day: string;
  totalViews: number;
  viewsGain: number;
  commentsGain: number | null;
  likesGain: number | null;
  uploads: number;
}

/** Metrics Breakdown, By Day: one row per range day. */
export function byDayRows(rows: readonly SeriesRow[]): ByDayRow[] {
  return rows.slice(1).map((r, i) => ({
    day: r.day,
    totalViews: r.views,
    viewsGain: dayGain(r.views, rows[i].views)!,
    commentsGain: dayGain(r.comments, rows[i].comments),
    likesGain: dayGain(r.likes, rows[i].likes),
    uploads: r.uploads,
  }));
}

/** Upload Activity: "7 days • 119 videos • 7 active days (17.0 avg/active day)" and a cell per day. */
export function uploadActivity(rows: readonly SeriesRow[]) {
  const days = rows.slice(1).map((r) => ({ day: r.day, uploads: r.uploads }));
  const total = days.reduce((n, d) => n + d.uploads, 0);
  const active = days.filter((d) => d.uploads > 0).length;
  const max = Math.max(0, ...days.map((d) => d.uploads));
  const level = (n: number) => (n === 0 || !max ? 0 : Math.max(1, Math.ceil((n / max) * 4)));
  return {
    days: days.map((d) => ({ ...d, level: level(d.uploads) })),
    summary: `${days.length} days • ${total} videos • ${active} active days (${(active ? total / active : 0).toFixed(1)} avg/active day)`,
  };
}

// ---- CSV -------------------------------------------------------------------------

/** Export as CSV: the series under the filters, one row per day, every metric as a daily gain and a total. */
export function seriesCsv(rows: readonly SeriesRow[]): string {
  const header = ["Date", "Videos Uploaded"];
  for (const k of KPI_KEYS) header.push(`${KPI_TITLE[k]} Gain`, `Total ${KPI_TITLE[k]}`);
  return toCsv(
    rows.slice(1).map((r, i) => {
      const prev = rows[i];
      const out: CsvCell[] = [r.day, r.uploads];
      for (const k of KPI_KEYS) {
        const v = r[k] as number | null;
        out.push(dayGain(v, prev[k] as number | null), v);
      }
      return out;
    }),
    header,
    { guardFormulas: true },
  );
}

// ---- modules (Edit Modules) -----------------------------------------------------------

const OVERVIEW_MODULES = ["mostViral", "virality", "duration", "breakdown", "videoStats"] as const;
export type OverviewModule = (typeof OVERVIEW_MODULES)[number];

export const MODULE_TITLE: Record<OverviewModule, string> = {
  mostViral: "Most Viral Videos",
  virality: "Virality Analysis",
  duration: "Duration Analysis",
  breakdown: "Metrics Breakdown",
  videoStats: "Video Stats",
};

export interface ModuleLayout {
  order: OverviewModule[];
  hidden: OverviewModule[];
}

const DEFAULT_LAYOUT: ModuleLayout = { order: [...OVERVIEW_MODULES], hidden: [] };
const LAYOUT_STORAGE_KEY = "vt.overview.modules";

/** A stored layout, repaired: unknown ids dropped, missing modules appended. */
export function normalizeLayout(raw: unknown): ModuleLayout {
  const r = (raw ?? {}) as Partial<ModuleLayout>;
  const known = (xs: unknown): OverviewModule[] =>
    Array.isArray(xs)
      ? [...new Set(xs.filter((x): x is OverviewModule => OVERVIEW_MODULES.includes(x)))]
      : [];
  const order = known(r.order);
  for (const m of OVERVIEW_MODULES) if (!order.includes(m)) order.push(m);
  return { order, hidden: known(r.hidden) };
}

export function readLayout(): ModuleLayout {
  return normalizeLayout(readStored(LAYOUT_STORAGE_KEY, DEFAULT_LAYOUT));
}

export function writeLayout(layout: ModuleLayout) {
  writeStored(LAYOUT_STORAGE_KEY, layout);
}

/** Moves `id` to where `target` sits (drag and drop). */
export function moveModule(
  order: readonly OverviewModule[],
  id: OverviewModule,
  target: OverviewModule,
) {
  if (id === target) return [...order];
  const without = order.filter((m) => m !== id);
  const at = without.indexOf(target);
  const from = order.indexOf(id),
    to = order.indexOf(target);
  without.splice(from < to ? at + 1 : at, 0, id);
  return without;
}

// ---- chart axes -------------------------------------------------------------

/** ECharts' rounded nice number: 1, 2, 3, 5 or 10 times a power of ten. */
function niceStep(x: number): number {
  if (!(x > 0)) return 1;
  const exp = Math.floor(Math.log10(x));
  const f = x / 10 ** exp;
  const nf = f < 1.5 ? 1 : f < 2.5 ? 2 : f < 4 ? 3 : f < 7 ? 5 : 10;
  return nf * 10 ** exp;
}

/**
 * The value axis (ECharts, splitNumber 3, min and max shown):
 * the data's extent padded by 15% of its span on each side, never below 0
 * for data that is not, labelled at both ends ("659.5K" over a 573.5K peak,
 * "0"), with the round steps in between (600K, 400K, 200K).
 * The Daily peak sits 15% of the range under the top label.
 */
export function valueAxis(values: readonly number[]): {
  domain: [number, number];
  ticks: number[];
} {
  if (!values.length) return { domain: [0, 1], ticks: [0, 1] };
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || Math.abs(hi) || 1;
  let min = lo - span * 0.15;
  const max = hi + span * 0.15;
  if (lo >= 0 && min < 0) min = 0;
  const step = niceStep((max - min) / 3);
  // An inner step closer than 6% of the axis to an end label would print on
  // top of it ("30.7K" over "30K"); the end label wins.
  const gap = (max - min) * 0.06;
  const ticks = [min];
  for (let t = Math.ceil(min / step) * step; t < max; t += step)
    if (t - min > gap && max - t > gap) ticks.push(Math.round(t * 1e6) / 1e6);
  ticks.push(max);
  return { domain: [min, max], ticks };
}

/**
 * Which day labels the x axis prints. Daily: every other day from the first
 * when there are more than 4 (10/24, 10/26, 10/28, 10/30); Cumulative: every
 * range day, never the lead-in day before the range. Long ranges thin out to
 * about eight labels, always keeping the first and the last day.
 */
export function axisDays(days: readonly string[], mode: "daily" | "cumulative"): string[] {
  const range = mode === "cumulative" ? days.slice(1) : [...days];
  if (!range.length) return [];
  const per = mode === "daily" ? Math.min(8, Math.max(4, Math.ceil(range.length / 2))) : 8;
  const every = Math.max(1, Math.ceil((range.length - 1) / (per - 1)));
  const out = range.filter((_, i) => i % every === 0);
  const last = range[range.length - 1];
  if (out[out.length - 1] !== last) {
    // Keep the last day; drop the one before it when they would touch.
    if (range.length - 1 - range.indexOf(out[out.length - 1]) < every / 2 + 0.5 && out.length > 1)
      out.pop();
    out.push(last);
  }
  return out;
}

/**
 * Virality and Duration's count axis (as Recharts draws it):
 * the top is 10% over the tallest bar and is labelled ("186", "4.7K"); the
 * two steps under it are a third and two thirds of it, floored to 5 in its
 * second digit.
 */
export function barAxis(max: number): { domain: [number, number]; ticks: number[] } {
  if (!(max > 0)) return { domain: [0, 1], ticks: [0, 1] };
  const top = Math.ceil(max * 1.1);
  const unit = 5 * 10 ** (Math.floor(Math.log10(top)) - 1);
  const floor = (v: number) => (unit >= 1 ? Math.floor(v / unit) * unit : Math.floor(v));
  const ticks = [...new Set([0, floor(top / 3), floor((2 * top) / 3), top])].filter(
    (t, i, a) => i === 0 || t > a[i - 1],
  );
  return { domain: [0, top], ticks };
}
