/// <reference types="vitest/globals" />
/* global describe, it, expect */
// The metric definitions on small, made-up numbers.
import {
  accountEngagementRate,
  accountStats,
  day30Views,
  durationAnalysis,
  engagement,
  engagementRate,
  fillDaily,
  formatCompact,
  formatInteger,
  formatRate,
  formatRateStripped,
  increaseNd,
  lastWeek,
  median,
  postingActivity,
  rangeSummary,
  rangeViews,
  valueOn,
  viralityBands,
  type DailyRow,
} from "./metrics";

describe("per video", () => {
  it("engagement is likes + comments + shares + saves, and its rate is a percent of views", () => {
    const c = { views: 1_000, likes: 80, comments: 10, shares: 5, saves: 5 };
    expect(engagement(c)).toBe(100);
    expect(engagementRate(c)).toBe(10);
    expect(engagementRate({ ...c, views: 0 })).toBe(0);
  });
});

describe("daily history", () => {
  const daily: DailyRow[] = [
    ["2026-09-01", 100],
    ["2026-09-02", 300],
    ["2026-09-03", 600],
    ["2026-10-01", 1_000],
    ["2026-10-02", 1_100],
  ];

  it("reads a day's row: 0 before the series, the last value after", () => {
    expect(valueOn(daily, "2026-08-31")).toBe(0);
    expect(valueOn(daily, "2026-09-02")).toBe(300);
    expect(valueOn(daily, "2026-09-20")).toBe(600);
    expect(valueOn(daily, "2026-12-01")).toBe(1_100);
  });

  it("a range is row(to) - row(from - 1); the day-30 lens is the row dated upload + 30", () => {
    expect(rangeViews(daily, "2026-09-02", "2026-09-03")).toBe(500);
    expect(rangeViews(daily, "2026-08-01", "2026-09-03")).toBe(600);
    expect(day30Views(daily, "2026-09-01")).toBe(1_000);
  });

  it("increase_Nd compares the refresh's views with the row N days before the refresh day", () => {
    expect(increaseNd(daily, "2026-09-03", 600, 1)).toBe(100);
    expect(increaseNd(daily, "2026-09-03", 600, 30)).toBe(0);
  });

  it("fillDaily copies back, interpolates rounding down, and carries forward", () => {
    expect(
      fillDaily(
        [
          ["2026-09-02", 100],
          ["2026-09-05", 200],
        ],
        "2026-09-01",
        "2026-09-06",
      ),
    ).toEqual([
      ["2026-09-01", 100],
      ["2026-09-02", 100],
      ["2026-09-03", 133],
      ["2026-09-04", 166],
      ["2026-09-05", 200],
      ["2026-09-06", 200],
    ]);
  });
});

describe("accounts", () => {
  it("mean, median, most viewed and outperform shares", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    const s = accountStats([100, 100, 100, 1_000, 5_000]);
    expect(s.totalVideos).toBe(5);
    expect(s.meanViews).toBe(1_260);
    expect(s.medianViews).toBe(100);
    expect(s.mostViewed).toBe(5_000);
    expect(s.percentOutperform10x).toBe(40);
    expect(s.percentOutperform25x).toBe(20);
    expect(s.viralVideos).toBe(2);
  });
});

describe("account rates", () => {
  it("engagement rate is total engagement over total views, 0 with no views", () => {
    expect(accountEngagementRate(50, 1_000)).toBe(5);
    expect(accountEngagementRate(10, 0)).toBe(0);
  });
});

describe("display formats", () => {
  it("engagement rate cells always keep one decimal", () => {
    expect(formatRate(7)).toBe("7.0%");
    expect(formatRate(4.35)).toBe("4.3%");
    expect(formatRate(12.345)).toBe("12.3%");
  });

  it("Viral Performance Rate cells drop a trailing .0", () => {
    expect(formatRateStripped(10)).toBe("10%");
    expect(formatRateStripped(4.35)).toBe("4.3%");
    expect(formatRateStripped(0)).toBe("0%");
  });

  it("whole numbers round, and medians floor", () => {
    expect(formatInteger(1402.5)).toBe("1,403");
    expect(formatInteger(1402.5, true)).toBe("1,402");
    expect(formatInteger(417_236)).toBe("417,236");
  });

  it("compact numbers use K, M and B with one decimal, .0 dropped", () => {
    expect(formatCompact(2_800_000)).toBe("2.8M");
    expect(formatCompact(318_400)).toBe("318.4K");
    expect(formatCompact(21_000)).toBe("21K");
    expect(formatCompact(684)).toBe("684");
    expect(formatCompact(1_000_000_000)).toBe("1B");
  });
});

describe("overview modules", () => {
  it("rangeSummary: gains from the day before the range, per day and per week", () => {
    const series = [
      { day: "2026-10-01", views: 1_000, likes: 100 },
      { day: "2026-10-02", views: 1_600, likes: 130 },
      { day: "2026-10-03", views: 2_400, likes: 160 },
    ];
    const s = rangeSummary(series, ["views", "likes"] as const);
    expect(s.days).toBe(2);
    expect(s.gains).toEqual({ views: 1_400, likes: 60 });
    expect(s.daily).toEqual({ views: 700, likes: 30 });
    expect(s.weekly).toEqual({ views: 4_900, likes: 210 });
    expect(formatInteger(s.daily.views)).toBe("700");
    expect(formatCompact(s.gains.views)).toBe("1.4K");
  });

  it("last week runs Monday to Sunday before this week", () => {
    expect(lastWeek("2026-10-28")).toEqual({ from: "2026-10-19", to: "2026-10-25" });
    expect(lastWeek("2026-10-26")).toEqual({ from: "2026-10-19", to: "2026-10-25" });
  });

  it("posting activity counts posts per day inside the range only", () => {
    const p = postingActivity(
      ["2026-10-19", "2026-10-19", "2026-10-21", "2026-10-26"],
      "2026-10-19",
      "2026-10-25",
    );
    expect(p.cells).toHaveLength(7);
    expect(p.cells[0]).toEqual(["2026-10-19", 2]);
    expect(p.cells[2]).toEqual(["2026-10-21", 1]);
    expect(p.total).toBe(3);
    expect(p.perDay).toBeCloseTo(3 / 7);
  });

  it("Duration Analysis: mean views per 5-second bracket and the best bracket's midpoint", () => {
    const d = durationAnalysis([
      { lengthSec: 12, views: 100 },
      { lengthSec: 14, views: 300 },
      { lengthSec: 25, views: 1_000 },
      { lengthSec: 25.5, views: 50 },
      { lengthSec: 90, views: 500 },
      { lengthSec: 0, views: 999 },
    ]);
    expect(d.lengthBrackets["10-15"]).toEqual({ value: 200, count: 2 });
    expect(d.lengthBrackets["20-25"]).toEqual({ value: 1_000, count: 1 });
    expect(d.lengthBrackets["25-30"]).toEqual({ value: 50, count: 1 });
    expect(d.lengthBrackets["60+"]).toEqual({ value: 500, count: 1 });
    expect(d.lengthBrackets["0-5"]).toEqual({ value: 0, count: 0 });
    expect(d.optimalLength).toBe(22.5);
  });

  it("Virality Analysis counts videos per band, lower edge inclusive", () => {
    expect(viralityBands([0.5, 1, 4.9, 5, 10, 30, 100, 250])).toEqual({
      "Below 1x": 1,
      "1x-5x": 2,
      "5x-10x": 1,
      "10x-25x": 1,
      "25x-50x": 1,
      "50x-100x": 0,
      "100x+": 2,
    });
  });
});
