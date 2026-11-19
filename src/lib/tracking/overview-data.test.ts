/// <reference types="vitest/globals" />
// The Overview's shaping, checked against a known week: 10/22 to 10/28/2026.

import {
  accountFilterOptions,
  accountIdsOf,
  accountOption,
  axisDays,
  barAxis,
  byDayRows,
  displayHandle,
  chartPoints,
  dayGain,
  KPI_KEYS,
  moveModule,
  normalizeLayout,
  pickedAccountOptions,
  scopeParams,
  seriesCsv,
  steadySummary,
  uploadActivity,
  valueAxis,
  withTodayHeld,
  type SeriesRow,
  type Summary,
} from "./overview-data";
import { formatVsYesterday } from "./format";

// The expected By Day table, newest first: total views, views gain, comments gain, likes gain, uploads.
const BY_DAY: [string, number, number, number, number, number][] = [
  ["2026-10-28", 43_486_141, 241_669, 271, 16_580, 17],
  ["2026-10-27", 43_244_472, 297_538, 249, 24_190, 16],
  ["2026-10-26", 42_946_934, 351_076, 264, 23_640, 20],
  ["2026-10-25", 42_595_858, 462_381, 338, 36_310, 13],
  ["2026-10-24", 42_133_477, 236_904, 205, 14_870, 19],
  ["2026-10-23", 41_896_573, 341_217, 281, 23_655, 13],
  ["2026-10-22", 41_555_356, 318_452, 297, 18_420, 21],
];

/** The cumulative series the API returns: the day before the range first. */
function series(): SeriesRow[] {
  const days = [...BY_DAY].reverse();
  let likes = 5_000_000,
    comments = 100_000;
  const first: SeriesRow = {
    day: "2026-10-21",
    views: days[0][1] - days[0][2],
    likes,
    comments,
    shares: null,
    saves: null,
    engagement: 0,
    uploads: 18,
    tracked: 2_847,
  };
  let tracked = first.tracked;
  return [
    first,
    ...days.map(([day, views, , c, l, up]) => {
      likes += l;
      comments += c;
      tracked += up;
      return {
        day,
        views,
        likes,
        comments,
        shares: null,
        saves: null,
        engagement: 0,
        uploads: up,
        tracked,
      };
    }),
  ];
}

describe("chartPoints", () => {
  it("Daily: each range day's gain, with the tooltip's vs-yesterday", () => {
    const pts = chartPoints(series(), "likes", "daily");
    expect(pts.map((p) => p.day)).toEqual([...BY_DAY].reverse().map((r) => r[0]));
    expect(pts.map((p) => p.value)).toEqual([
      18_420, 23_655, 14_870, 36_310, 23_640, 24_190, 16_580,
    ]);
    expect(pts[0].uploads).toBe(21);
    expect(pts[0].previous).toBeNull();
    expect(formatVsYesterday(pts[1].value!, pts[1].previous!)).toBe("+28.4% vs yesterday");
    expect(formatVsYesterday(pts[2].value!, pts[2].previous!)).toBe("-37.1% vs yesterday");
    expect(formatVsYesterday(pts[3].value!, pts[3].previous!)).toBe("+144.2% vs yesterday");
  });

  it("Cumulative: running totals from the day before the range", () => {
    const pts = chartPoints(series(), "views", "cumulative");
    expect(pts[0].day).toBe("2026-10-21");
    expect(pts.at(-1)!.value).toBe(43_486_141);
    expect(pts.length).toBe(8);
  });

  it("a metric the platform does not give stays null, never 0", () => {
    expect(chartPoints(series(), "saves", "daily").every((p) => p.value === null)).toBe(true);
  });
});

describe("withTodayHeld", () => {
  it("holds yesterday's level across today's segment when the range ends today", () => {
    const pts = withTodayHeld(chartPoints(series(), "views", "daily"), "2026-10-28");
    expect(pts.map((p) => p.held)).toEqual([null, null, null, null, null, 297_538, 297_538]);
  });
  it("draws no dashed line for a range that ended before today", () => {
    const pts = withTodayHeld(chartPoints(series(), "views", "daily"), "2026-10-29");
    expect(pts.every((p) => p.held === null)).toBe(true);
  });
});

describe("Metrics Breakdown", () => {
  it("By Day rows match the expected table cell for cell", () => {
    const rows = byDayRows(series()).reverse();
    expect(
      rows.map((r) => [r.day, r.totalViews, r.viewsGain, r.commentsGain, r.likesGain, r.uploads]),
    ).toEqual(BY_DAY);
  });

  it("Upload Activity summary line", () => {
    const a = uploadActivity(series());
    expect(a.summary).toBe("7 days • 119 videos • 7 active days (17.0 avg/active day)");
    expect(a.days.map((d) => d.level)).toEqual([4, 3, 4, 3, 4, 4, 4]);
  });

  it("a day with no uploads is not active and gets the empty cell", () => {
    const s = series();
    s[3] = { ...s[3], uploads: 0 };
    const a = uploadActivity(s);
    expect(a.summary).toBe("7 days • 100 videos • 6 active days (16.7 avg/active day)");
    expect(a.days[2].level).toBe(0);
  });
});

describe("filters", () => {
  it("drops platforms we never track and reports no match when only those are picked", () => {
    const base = {
      collectionIds: [],
      accountIds: [],
      range: { from: "2026-10-22", to: "2026-10-28" },
    };
    expect(scopeParams({ ...base, platforms: ["snapchat", "x"] })).toBeNull();
    expect(scopeParams({ ...base, platforms: ["x", "tiktok"] })).toMatchObject({
      platforms: ["tiktok"],
    });
    expect(scopeParams({ ...base, platforms: [] })).toMatchObject({
      platforms: [],
      from: "2026-10-22",
    });
  });

  it("labels accounts 'username (platform)' and single-video handles '[n videos]'", () => {
    expect(
      accountOption({
        id: "a",
        kind: "account",
        platform: "tiktok",
        username: "lima.creator",
        videos: 580,
      }),
    ).toEqual({
      value: "a",
      label: "lima.creator (tiktok)",
      hint: undefined,
    });
    expect(
      accountOption({
        id: "s",
        kind: "single",
        platform: "instagram",
        username: "charlie_creator",
        videos: 18,
      }).hint,
    ).toBe("[18 videos]");
    expect(
      accountOption({
        id: "s",
        kind: "single",
        platform: "instagram",
        username: "mikecreator",
        videos: 1,
      }).hint,
    ).toBe("[video]");
  });
});

describe("Edit Modules layout", () => {
  it("moves a module onto another's place in both directions", () => {
    const order = ["mostViral", "virality", "duration", "breakdown", "videoStats"] as const;
    expect(moveModule(order, "videoStats", "mostViral")).toEqual([
      "videoStats",
      "mostViral",
      "virality",
      "duration",
      "breakdown",
    ]);
    expect(moveModule(order, "mostViral", "duration")).toEqual([
      "virality",
      "duration",
      "mostViral",
      "breakdown",
      "videoStats",
    ]);
  });

  it("repairs a stored layout: unknown ids out, missing modules back at the end", () => {
    expect(
      normalizeLayout({ order: ["breakdown", "nope"], hidden: ["virality", "virality", 3] }),
    ).toEqual({
      order: ["breakdown", "mostViral", "virality", "duration", "videoStats"],
      hidden: ["virality"],
    });
    expect(normalizeLayout(null).order).toHaveLength(5);
  });
});

describe("CSV", () => {
  it("Export as CSV writes a day per row with gains and totals", () => {
    const lines = seriesCsv(series()).trim().split("\n");
    expect(lines).toHaveLength(8);
    expect(lines[0].startsWith("Date,Videos Uploaded,Views Gain,Total Views")).toBe(true);
    expect(lines[1].startsWith("2026-10-22,21,318452,41555356")).toBe(true);
  });
});

describe("displayHandle", () => {
  it("falls back to the handle in the link when a single video has no username", () => {
    const row = (username: string, url: string) => ({ account: { id: null, username }, url });
    expect(displayHandle(row("lima.creator", "https://x"))).toBe("lima.creator");
    expect(displayHandle(row("", "https://www.tiktok.com/@julietcreator/video/7523"))).toBe(
      "julietcreator",
    );
    expect(displayHandle(row("", "https://www.instagram.com/julietcreator/reel/DLx1/"))).toBe(
      "julietcreator",
    );
    expect(displayHandle(row("", "https://www.instagram.com/reel/DLx1/"))).toBe("unknown");
  });
});

describe("displayHandle with a malformed link", () => {
  it("does not throw on a bad percent escape", () => {
    expect(
      displayHandle({
        account: { username: null },
        url: "https://www.tiktok.com/@abc%E0%A4%A/video/1",
      } as never),
    ).toBe("abc%E0%A4%A");
  });
});

describe("valueAxis", () => {
  it("pads the extent by 15% of the span and labels both ends and the round steps", () => {
    const daily = valueAxis([561_843, 0, 300_000]);
    expect(daily.domain[0]).toBe(0);
    expect(Math.round(daily.domain[1] / 100) * 100).toBe(646_100);
    expect(daily.ticks.slice(1, -1)).toEqual([200_000, 400_000, 600_000]);
  });
  it("pads below too when the data is far from zero", () => {
    const cumulative = valueAxis([40_760_000, 43_070_000]);
    expect(cumulative.domain[0]).toBeCloseTo(40_413_500);
    expect(cumulative.domain[1]).toBeCloseTo(43_416_500);
    expect(cumulative.ticks.slice(1, -1)).toEqual([41_000_000, 42_000_000, 43_000_000]);
  });
  it("keeps a flat or empty series drawable", () => {
    expect(valueAxis([]).domain).toEqual([0, 1]);
    expect(valueAxis([0, 0]).domain).toEqual([0, 0.15]);
    expect(valueAxis([5, 5]).domain).toEqual([4.25, 5.75]);
  });
});

describe("axisDays", () => {
  const week = [
    "2026-10-24",
    "2026-10-25",
    "2026-10-26",
    "2026-10-27",
    "2026-10-28",
    "2026-10-29",
    "2026-10-30",
  ];
  it("prints every other day from the first in Daily", () => {
    expect(axisDays(week, "daily")).toEqual([
      "2026-10-24",
      "2026-10-26",
      "2026-10-28",
      "2026-10-30",
    ]);
  });
  it("prints every range day but not the lead-in in Cumulative", () => {
    expect(axisDays(["2026-10-23", ...week], "cumulative")).toEqual(week);
  });
  it("thins a month to at most eight labels and keeps the last day", () => {
    const month = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
    const days = axisDays(month, "daily");
    expect(days.length).toBeLessThanOrEqual(8);
    expect(days[0]).toBe("2026-10-01");
    expect(days.at(-1)).toBe("2026-10-30");
  });
});

describe("barAxis (Virality and Duration)", () => {
  it("tops out 10% over the tallest bar with two round steps", () => {
    expect(barAxis(169)).toEqual({ domain: [0, 186], ticks: [0, 50, 100, 186] });
    expect(barAxis(4_250).ticks).toEqual([0, 1_500, 3_000, 4_675]);
  });
  it("draws an empty chart on a unit axis", () => {
    expect(barAxis(0)).toEqual({ domain: [0, 1], ticks: [0, 1] });
    expect(barAxis(2).ticks).toEqual([0, 1, 2, 3]);
  });
});

describe("accountFilterOptions", () => {
  const list = [
    {
      id: "acc-juliet-tt",
      kind: "account" as const,
      platform: "tiktok" as const,
      username: "julietcreator",
      videos: 888,
    },
    {
      id: "single:tiktok:julietcreator",
      kind: "single" as const,
      platform: "tiktok" as const,
      username: "julietcreator",
      videos: 39,
    },
    {
      id: "single:instagram:charlie_creator",
      kind: "single" as const,
      platform: "instagram" as const,
      username: "charlie_creator",
      videos: 18,
    },
    {
      id: "single:instagram:mikecreator",
      kind: "single" as const,
      platform: "instagram" as const,
      username: "mikecreator",
      videos: 1,
    },
    {
      id: "acc-lima-tt",
      kind: "account" as const,
      platform: "tiktok" as const,
      username: "lima.creator",
      videos: 589,
    },
  ];
  it("lists each handle once, folding its single videos into the account", () => {
    const opts = accountFilterOptions(list);
    expect(opts.map((o) => [o.label, o.hint])).toEqual([
      ["julietcreator (tiktok)", "[+39 videos]"],
      ["charlie_creator (instagram)", "[18 videos]"],
      ["mikecreator (instagram)", "[video]"],
      ["lima.creator (tiktok)", undefined],
    ]);
  });
  it("round-trips the picked entries to the API's account ids", () => {
    const opts = accountFilterOptions(list);
    const juliet = opts[0].value;
    expect(accountIdsOf([juliet])).toEqual(["acc-juliet-tt", "single:tiktok:julietcreator"]);
    expect(pickedAccountOptions(opts, accountIdsOf([juliet]))).toEqual([juliet]);
  });
});

// A collection whose stored totals step down on the day the source behind
// them switches (an imported basis with larger share and save counts gives way
// to our own reads on 10/29). The summary's last-less-first gains go negative;
// the cards, the chart and the CSV must not.
describe("gains never fall from a basis switch", () => {
  const SERIES: [string, number, number, number][] = [
    ["2026-10-23", 10_000_000, 40_000, 100_000],
    ["2026-10-24", 10_100_000, 40_010, 100_050],
    ["2026-10-25", 10_200_000, 40_015, 100_100],
    ["2026-10-26", 10_300_000, 40_020, 100_200],
    ["2026-10-27", 10_400_000, 40_030, 100_250],
    ["2026-10-28", 10_500_000, 40_050, 100_350],
    ["2026-10-29", 10_600_000, 20_000, 99_500],
    ["2026-10-30", 10_700_000, 20_010, 99_600],
  ];
  const rows: SeriesRow[] = SERIES.map(([day, views, shares, saves]) => ({
    day,
    views,
    likes: 1_000_000,
    comments: 17_000,
    shares,
    saves,
    engagement: 0,
    uploads: 0,
    tracked: 937,
  }));
  const shown = (value: number | null) => ({ value, display: "" });
  // The summary as the API computed it: last row less first.
  const summary: Summary = {
    from: "2026-10-24",
    to: "2026-10-30",
    days: 7,
    cards: {
      views: shown(700_000),
      engagement: shown(-20_390),
      likes: shown(0),
      comments: shown(0),
      shares: shown(-19_990),
      saves: shown(-400),
    },
    breakdown: {
      daily: Object.fromEntries(KPI_KEYS.map((k) => [k, shown(null)])) as Summary["cards"],
      weekly: Object.fromEntries(KPI_KEYS.map((k) => [k, shown(null)])) as Summary["cards"],
    },
    uploads: { total: 0, perDay: 0, perWeek: 0, display: { perDay: "0", perWeek: "0" } },
  } as Summary;

  it("dayGain reads a fall as 0 and keeps unknown unknown", () => {
    expect(dayGain(20_000, 40_050)).toBe(0);
    expect(dayGain(40_050, 40_030)).toBe(20);
    expect(dayGain(null, 5)).toBeNull();
  });

  it("the KPI cards add up day gains: Shares +60, Saves +450, never negative", () => {
    const s = steadySummary(summary, rows);
    expect(s.cards.shares.value).toBe(10 + 5 + 5 + 10 + 20 + 10);
    expect(s.cards.saves.value).toBe(50 + 50 + 100 + 50 + 100 + 100);
    expect(s.cards.views.value).toBe(700_000);
    for (const k of KPI_KEYS) expect(s.cards[k].value ?? 0).toBeGreaterThanOrEqual(0);
    expect(s.breakdown.weekly.shares.value).toBe(60);
    expect(s.breakdown.daily.saves.value).toBeCloseTo(450 / 7);
  });

  it("an unknown card stays unknown, and a summary without its series floors at 0", () => {
    const ig = { ...summary, cards: { ...summary.cards, shares: shown(null) } };
    expect(steadySummary(ig, rows).cards.shares.value).toBeNull();
    expect(steadySummary(summary, []).cards.shares.value).toBe(0);
    expect(steadySummary(summary, []).cards.views.value).toBe(700_000);
  });

  it("the Daily chart, By Day and the CSV show 0 on the switch day", () => {
    expect(chartPoints(rows, "shares", "daily").map((p) => p.value)).toEqual([
      10, 5, 5, 10, 20, 0, 10,
    ]);
    expect(byDayRows(rows).every((r) => r.viewsGain >= 0)).toBe(true);
    expect(seriesCsv(rows)).not.toMatch(/,-\d/);
  });
});
