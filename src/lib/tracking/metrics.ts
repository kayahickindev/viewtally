// The tracker's metric definitions: engagement, rates, daily lenses, account
// stats, duration and virality bands. Each function states its definition,
// rounding included, so every screen computes a number the same way. Pure: no
// I/O, no clock. Days are ISO "YYYY-MM-DD" strings in UTC.

import { addDays } from "../shared/day-math";

export interface Counts {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
}

/** One row per day: the cumulative count at the end of that UTC day. */
export type DailyRow = readonly [day: string, views: number];

const DAY_MS = 86_400_000;

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

// ---- per video ----------------------------------------------------------

/** likes + comments + shares + saves. */
export function engagement(c: Counts): number {
  return c.likes + c.comments + c.shares + c.saves;
}

/** Percent, 0 when there are no views. Stored unrounded. */
export function engagementRate(c: Counts): number {
  return c.views ? (engagement(c) / c.views) * 100 : 0;
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * views / median views of the account's tracked videos. Computed when the
 * video is refreshed, so the median lags by up to a day (1.4% drift seen). A
 * video-stats view with no median divides by 1,000 instead; pass 1000 for that.
 */
export function outlierMultiplier(views: number, accountMedian: number): number {
  return accountMedian > 0 ? views / accountMedian : 0;
}

/** increase_1d/7d/14d/30d: percent growth, stored at refresh time. */
export function percentIncrease(now: number, before: number): number {
  return before ? ((now - before) / before) * 100 : 0;
}

/**
 * increase_Nd as stored: views at the last refresh against the
 * daily row N days before the refresh day (not before today).
 */
export function increaseNd(
  daily: readonly DailyRow[],
  refreshDay: string,
  viewsAtRefresh: number,
  n: number,
): number {
  return percentIncrease(viewsAtRefresh, valueOn(daily, addDays(refreshDay, -n)));
}

// ---- daily history and date lenses ----------------------------------------

/**
 * Fills a daily series: days before the first known
 * day copy it back to the upload day, gaps between known days are linear and
 * rounded down, days after the last known day repeat it.
 */
export function fillDaily(
  known: readonly DailyRow[],
  uploadDay: string,
  today: string,
): DailyRow[] {
  const pts = [...known].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!pts.length) return [];
  const out: DailyRow[] = [];
  let i = 0;
  for (let d = uploadDay; d <= today; d = addDays(d, 1)) {
    while (i + 1 < pts.length && pts[i + 1][0] <= d) i++;
    const [d0, v0] = pts[i];
    if (d <= d0 || i + 1 >= pts.length) {
      out.push([d, d < pts[0][0] ? pts[0][1] : v0]);
      continue;
    }
    const [d1, v1] = pts[i + 1];
    out.push([d, Math.floor(v0 + ((v1 - v0) * daysBetween(d0, d)) / daysBetween(d0, d1))]);
  }
  return out;
}

/** The daily row for `day`; 0 before the series starts, last value after. */
export function valueOn(daily: readonly DailyRow[], day: string): number {
  let v = 0;
  for (const [d, views] of daily) {
    if (d > day) break;
    v = views;
  }
  return v;
}

/**
 * Views for a date range: row(to) - row(from - 1 day). With
 * `from` on or before the upload day it is the total as of `to`. Only the
 * date part of a timestamp counts: "to" at noon gives the same row.
 */
export function rangeViews(daily: readonly DailyRow[], from: string, to: string): number {
  return valueOn(daily, to) - valueOn(daily, addDays(from, -1));
}

/**
 * The day-30 lens the payouts use: the daily row dated upload day + 30, i.e.
 * the count at the end of that UTC day (30 to 31 days after posting).
 */
export function day30Views(daily: readonly DailyRow[], uploadDay: string): number {
  return valueOn(daily, addDays(uploadDay, 30));
}

// ---- accounts -------------------------------------------------------------

export interface AccountStats {
  totalVideos: number;
  meanViews: number;
  medianViews: number;
  mostViewed: number;
  /** Percent of videos with views >= 10x the median, 2 decimals. */
  percentOutperform10x: number;
  percentOutperform25x: number;
  /** "Viral Videos" in the account panel: count at >= 10x the median. */
  viralVideos: number;
}

export function accountStats(videoViews: readonly number[]): AccountStats {
  const n = videoViews.length;
  const med = median(videoViews);
  const atLeast = (k: number) => videoViews.filter((v) => v >= k * med).length;
  const pct = (c: number) => (n ? Math.round((c / n) * 100 * 100) / 100 : 0);
  return {
    totalVideos: n,
    meanViews: n ? videoViews.reduce((a, b) => a + b, 0) / n : 0,
    medianViews: med,
    mostViewed: n ? Math.max(...videoViews) : 0,
    percentOutperform10x: pct(atLeast(10)),
    percentOutperform25x: pct(atLeast(25)),
    viralVideos: atLeast(10),
  };
}

/** Views-weighted: total engagement / total views, not a mean of video rates. */
export function accountEngagementRate(totalEngagement: number, totalViews: number): number {
  return totalViews ? (totalEngagement / totalViews) * 100 : 0;
}

/** Monday to Sunday of the week before `today`'s week ("Posting Activity (Last week)"). */
export function lastWeek(today: string): { from: string; to: string } {
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(today, -dow - 7);
  return { from: monday, to: addDays(monday, 6) };
}

/** Posts per UTC upload day across [from, to], plus the "N/day" figure. */
export function postingActivity(uploadDays: readonly string[], from: string, to: string) {
  const counts = new Map<string, number>();
  for (const d of uploadDays) if (d >= from && d <= to) counts.set(d, (counts.get(d) ?? 0) + 1);
  const cells: [string, number][] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) cells.push([d, counts.get(d) ?? 0]);
  const total = cells.reduce((a, [, c]) => a + c, 0);
  return { cells, total, perDay: total / cells.length };
}

// ---- overview modules ---------------------------------------------------------

export const DURATION_BRACKETS = [
  "0-5",
  "5-10",
  "10-15",
  "15-20",
  "20-25",
  "25-30",
  "30-35",
  "35-40",
  "40-45",
  "45-50",
  "50-55",
  "55-60",
  "60+",
] as const;

/** Upper edge inclusive: 25 s is "20-25", 25.5 s is "25-30", over 60 is "60+". */
export function durationBracket(seconds: number): string {
  if (seconds > 60) return "60+";
  const lo = Math.max(0, Math.ceil(seconds / 5) * 5 - 5);
  return `${lo}-${lo + 5}`;
}

/**
 * Duration Analysis: mean views per bracket (Math.round) and the "Optimal
 * Duration", the midpoint of the bracket with the highest mean. `views` is the
 * video's views for the selected range.
 */
export function durationAnalysis(videos: readonly { lengthSec: number; views: number }[]) {
  const acc = new Map<string, number[]>();
  for (const v of videos) {
    if (!v.lengthSec) continue;
    const b = durationBracket(v.lengthSec);
    acc.set(b, [...(acc.get(b) ?? []), v.views]);
  }
  const brackets: Record<string, { value: number; count: number }> = {};
  let best = "",
    bestValue = -1;
  for (const b of DURATION_BRACKETS) {
    const xs = acc.get(b) ?? [];
    const value = xs.length ? Math.round(xs.reduce((a, c) => a + c, 0) / xs.length) : 0;
    brackets[b] = { value, count: xs.length };
    if (xs.length && value > bestValue) [best, bestValue] = [b, value];
  }
  const optimalLength = best ? Number(best.split(/[-+]/)[0]) + 2.5 : 0;
  return { lengthBrackets: brackets, optimalLength };
}

export const VIRALITY_BANDS = [
  ["Below 1x", 1],
  ["1x-5x", 5],
  ["5x-10x", 10],
  ["10x-25x", 25],
  ["25x-50x", 50],
  ["50x-100x", 100],
  ["100x+", Infinity],
] as const;

/** Virality Analysis: video count per outlier band, lower edge inclusive. */
export function viralityBands(multipliers: readonly number[]): Record<string, number> {
  const out = Object.fromEntries(VIRALITY_BANDS.map(([name]) => [name, 0]));
  for (const m of multipliers) out[VIRALITY_BANDS.find(([, hi]) => m < hi)![0]]++;
  return out;
}

/** KPI cards and Metrics Breakdown from a cumulative series whose first row is the day before the range. */
export function rangeSummary<K extends string>(
  series: readonly Record<K | "day", number | string>[],
  keys: readonly K[],
) {
  const first = series[0],
    last = series[series.length - 1];
  const days = series.length - 1;
  const gains = Object.fromEntries(
    keys.map((k) => [k, (last[k] as number) - (first[k] as number)]),
  ) as Record<K, number>;
  const daily = Object.fromEntries(keys.map((k) => [k, gains[k] / days])) as Record<K, number>;
  const weekly = Object.fromEntries(keys.map((k) => [k, (gains[k] / days) * 7])) as Record<
    K,
    number
  >;
  return { days, gains, daily, weekly };
}

// ---- display ------------------------------------------------------------------

function stripZero(s: string): string {
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

/** 3.4M, 318.4K, 21K, 684. */
export function formatCompact(n: number): string {
  for (const [div, suffix] of [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ] as const) {
    if (Math.abs(n) >= div) return stripZero((n / div).toFixed(1)) + suffix;
  }
  return String(Math.round(n));
}

/** Engagement rate cells: always one decimal ("7.0%"). */
export function formatRate(pct: number): string {
  return `${pct.toFixed(1)}%`;
}

/** Viral Performance Rate cells: one decimal, ".0" dropped ("10%", "4.3%"). */
export function formatRateStripped(pct: number): string {
  return `${stripZero(pct.toFixed(1))}%`;
}

/** Whole numbers with separators ("417,236"); medians are floored ("1,402" for 1402.5). */
export function formatInteger(n: number, floor = false): string {
  return (floor ? Math.floor(n) : Math.round(n)).toLocaleString("en-US");
}
