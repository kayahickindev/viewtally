// The video detail pane's numbers, from /overview/series and
// /overview/summary scoped to one video. Pure.

import type { SeriesRow } from "./api/client";
import { formatCompact } from "./format";
import { addDays } from "../shared/day-math";

export const PANE_METRICS = [
  "views",
  "engagement",
  "likes",
  "comments",
  "shares",
  "saves",
] as const;
export type PaneMetric = (typeof PANE_METRICS)[number];

export const PANE_METRIC_LABEL: Record<PaneMetric, string> = {
  views: "Views",
  engagement: "Engagement",
  likes: "Likes",
  comments: "Comments",
  shares: "Shares",
  saves: "Saves",
};

interface ChartPoint {
  day: string;
  value: number | null;
  /** Cumulative: the day's gain. Daily: the change from the day before. */
  delta: number | null;
  /** Solid line up to yesterday when the range ends today; today alone is dashed. */
  solid: number | null;
  dashed: number | null;
  uploads: number;
}

/**
 * Series rows start the day before the range (the base for the first day's
 * gain). Cumulative shows each day's total, Daily each day's gain. A metric the
 * platform does not give stays null, never 0.
 */
export function chartPoints(
  rows: readonly SeriesRow[],
  metric: PaneMetric,
  mode: "daily" | "cumulative",
  today: string,
): ChartPoint[] {
  const out: ChartPoint[] = [];
  let before: number | null = null;
  for (let i = 1; i < rows.length; i++) {
    const cur = rows[i][metric];
    const gain = cur == null ? null : cur - ((rows[i - 1][metric] as number | null) ?? 0);
    const value = mode === "cumulative" ? cur : gain;
    // The tooltip's "+n": cumulative shows the day's gain, Daily the change on the day before.
    const delta =
      mode === "cumulative" ? gain : value == null || before == null ? null : value - before;
    out.push({
      day: rows[i].day,
      value,
      delta,
      solid: value,
      dashed: null,
      uploads: rows[i].uploads,
    });
    before = value;
  }
  const last = out[out.length - 1];
  if (last && last.day === today && out.length > 1) {
    last.dashed = last.value;
    out[out.length - 2].dashed = out[out.length - 2].value;
    last.solid = null;
  }
  return out;
}

/** By Day: each day's gain per metric, newest first. */
export function byDay(rows: readonly SeriesRow[]) {
  const out: {
    day: string;
    views: number;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    uploads: number;
  }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const d = (k: "views" | "likes" | "comments" | "shares" | "saves") => {
      const c = rows[i][k];
      return c == null ? null : c - ((rows[i - 1][k] as number | null) ?? 0);
    };
    out.push({
      day: rows[i].day,
      views: d("views") ?? 0,
      likes: d("likes"),
      comments: d("comments"),
      shares: d("shares"),
      saves: d("saves"),
      uploads: rows[i].uploads,
    });
  }
  return out.reverse();
}

/** The pane's default range: Last 7 days ending today. */
export function paneDefaultRange(today: string) {
  return { from: addDays(today, -6), to: today };
}

/**
 * Right-axis ticks for the pane chart. Recharts' "auto" domain on a nearly
 * flat series gives ticks a few views apart, which all print as the same
 * compact label ("9.7M" five times). A flat series starts at 0
 * instead, and labels that would still print alike are dropped.
 */
export function paneYTicks(values: readonly (number | null)[]): number[] | undefined {
  const xs = values.filter((v): v is number => v != null);
  if (!xs.length) return undefined;
  let lo = Math.min(...xs);
  const hi = Math.max(...xs, 1);
  if (hi - lo < Math.max(1, hi * 0.05)) lo = 0;
  const ticks: number[] = [];
  const seen = new Set<string>();
  for (let i = 0; i <= 4; i++) {
    const t = Math.round(lo + ((hi - lo) * i) / 4);
    const label = formatCompact(t);
    if (!seen.has(label)) {
      seen.add(label);
      ticks.push(t);
    }
  }
  return ticks;
}
