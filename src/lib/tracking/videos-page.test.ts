import { describe, expect, it } from "vitest";
import type { VideoRow } from "./api/types";
import {
  hashtags,
  isFiltered,
  metricFilterParam,
  videosCsv,
  videosQuery,
  type VideosPageState,
} from "./videos-page";

const base: VideosPageState = {
  search: "",
  platforms: [],
  lens: null,
  day30: false,
  collectionIds: [],
  sort: [{ id: "uploadDay", desc: true }],
  metrics: [],
  individualOnly: false,
  issues: [],
};

describe("videosQuery", () => {
  it("sends the default sort and nothing else", () => {
    expect(videosQuery(base)).toMatchObject({ sort: "uploadDay:desc", platforms: [] });
    expect(isFiltered(base)).toBe(false);
  });

  it("a collection's own scope is not a filter; a picked collection is", () => {
    const scoped = { ...base, collectionIds: ["c1"] };
    expect(isFiltered(scoped, "c1")).toBe(false);
    expect(isFiltered(scoped)).toBe(true);
    expect(isFiltered({ ...scoped, collectionIds: ["c1", "c2"] }, "c1")).toBe(true);
    expect(isFiltered({ ...scoped, search: "lima" }, "c1")).toBe(true);
  });

  it("maps every control to its API parameter", () => {
    const q = videosQuery({
      ...base,
      search: " @lima ",
      platforms: ["tiktok", "snapchat", "instagram"],
      lens: { from: "2026-10-01", to: "2026-10-28" },
      collectionIds: ["c1"],
      sort: [
        { id: "caption", desc: false },
        { id: "views", desc: true },
      ],
      metrics: [
        { metric: "Views", op: ">=", value: 1000 },
        { metric: "Length", op: "<", value: 30 },
        { metric: "Likes", op: "=", value: null },
      ],
      individualOnly: true,
      issues: ["removed"],
    });
    expect(q).toEqual({
      platforms: ["tiktok", "instagram"],
      from: "2026-10-01",
      to: "2026-10-28",
      onlyUploadedInRange: true,
      search: "@lima",
      sort: "caption:asc,views:desc",
      collectionIds: ["c1"],
      trackingMode: "single",
      private: undefined,
      notSafe: undefined,
      removed: true,
      filters: "views:gte:1000,lengthSec:lt:30",
    });
  });

  it("the day-30 lens replaces the date lens", () => {
    const q = videosQuery({ ...base, day30: true, lens: { from: "2026-10-01", to: "2026-10-28" } });
    expect(q.asOf).toBe("day30");
    expect(q.from).toBeUndefined();
  });

  it("ignores incomplete metric rules", () => {
    expect(metricFilterParam([{ metric: "Views", op: ">", value: null }])).toBeUndefined();
  });
});

describe("videosCsv", () => {
  const row = {
    id: "v1",
    platform: "tiktok",
    url: "https://www.tiktok.com/@a/video/1",
    caption: 'Say "hi", #More #more #confidence',
    account: { id: "a1", username: "a" },
    uploadDay: "2026-10-22",
    firstSeenAt: "2026-10-22T10:00:00Z",
    lastRefreshedAt: "2026-10-28T12:00:00Z",
    lengthSec: 33,
    sound: { name: "original sound", link: null },
    trackingMode: "account",
    flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
    views: 36140,
    viewsIgOnly: null,
    likes: 1820,
    comments: 133,
    shares: null,
    saves: null,
    engagement: 1953,
    engagementRate: 5.404,
    metricsFrom: null,
    metricsTo: null,
    outlierMultiplier: 0.31,
    viralLabel: "Below the usual views",
    increase: { "1d": 1, "7d": 2, "14d": 3, "30d": 4 },
    day30: null,
    thumbnailUrl: null,
    collectionIds: [],
  } as VideoRow;

  it("writes full numbers, quotes captions and keeps unknown counts empty", () => {
    const [head, line] = videosCsv([row]).split("\r\n");
    expect(head.split(",")[0]).toBe("Account Name");
    // The day-30 column has the table's name for it.
    expect(head.split(",")).toContain("Views at Day 30");
    expect(line).toBe(
      'a,tiktok,https://www.tiktok.com/@a/video/1,"Say ""hi"", #More #more #confidence",10/22/2026,36140,1820,133,,,1953,5.40,0.31,1.00,2.00,3.00,4.00,,33,original sound,#More #confidence,2026-10-22,2026-10-28T12:00:00Z,,',
    );
  });

  it("guards a caption that reads as a negative number; number columns stay numbers", () => {
    const line = videosCsv([
      { ...row, caption: "-5", increase: { "1d": -2, "7d": 0, "14d": 0, "30d": 0 } },
    ]).split("\r\n")[1];
    expect(line).toContain(",'-5,");
    expect(line).toContain(",-2.00,");
  });

  it("reads hashtags from the caption once each", () => {
    expect(hashtags("a #One #one #two_2")).toEqual(["#One", "#two_2"]);
  });
});
