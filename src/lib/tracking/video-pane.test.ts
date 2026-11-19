import { describe, expect, it } from "vitest";
import type { SeriesRow } from "./api/client";
import { formatCompact } from "./format";
import { byDay, chartPoints, paneYTicks } from "./video-pane";

const row = (day: string, views: number, likes: number | null, uploads = 0): SeriesRow => ({
  day,
  views,
  likes,
  comments: 0,
  shares: null,
  saves: null,
  engagement: likes ?? 0,
  uploads,
  tracked: 1,
});

// The pane video: 0 views before 10/22, 36,140 by 10/28 (36,140 / 7 = 5,163 a day).
const rows = [
  row("2026-10-21", 0, 0),
  row("2026-10-22", 1000, 50, 1),
  row("2026-10-23", 31000, 1500),
  row("2026-10-24", 36140, 1820),
];

describe("chartPoints", () => {
  it("cumulative shows totals with the day's gain, and dashes only today", () => {
    const p = chartPoints(rows, "views", "cumulative", "2026-10-24");
    expect(p.map((x) => x.value)).toEqual([1000, 31000, 36140]);
    expect(p.map((x) => x.delta)).toEqual([1000, 30000, 5140]);
    expect(p.map((x) => x.solid)).toEqual([1000, 31000, null]);
    expect(p.map((x) => x.dashed)).toEqual([null, 31000, 36140]);
  });

  it("daily shows gains, compared with the day before", () => {
    const p = chartPoints(rows, "views", "daily", "2026-10-30");
    expect(p.map((x) => x.value)).toEqual([1000, 30000, 5140]);
    expect(p.map((x) => x.delta)).toEqual([null, 29000, -24860]);
    expect(p.every((x) => x.dashed == null)).toBe(true);
  });

  it("keeps a metric the platform does not give as null", () => {
    expect(chartPoints(rows, "shares", "cumulative", "x").map((x) => x.value)).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("byDay", () => {
  it("lists each day's gain newest first", () => {
    expect(byDay(rows).map((d) => [d.day, d.views, d.likes, d.uploads])).toEqual([
      ["2026-10-24", 5140, 320, 0],
      ["2026-10-23", 30000, 1450, 0],
      ["2026-10-22", 1000, 50, 1],
    ]);
  });
});

// A flat series made the right axis read "8.4M" five times.
describe("paneYTicks", () => {
  it("never repeats a label, even on a flat series", () => {
    const flat = paneYTicks([8_430_512, 8_430_512, 8_430_514, null]);
    const labels = flat!.map((t) => formatCompact(t));
    expect(new Set(labels).size).toBe(labels.length);
    expect(flat![0]).toBe(0);
    expect(flat![flat!.length - 1]).toBeGreaterThanOrEqual(8_430_514);
  });

  it("spans a moving series and leaves an empty one to the chart", () => {
    const t = paneYTicks([1000, 5000, 20000])!;
    expect(t[0]).toBeLessThanOrEqual(1000);
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(20000);
    expect(paneYTicks([null, null])).toBeUndefined();
  });
});
