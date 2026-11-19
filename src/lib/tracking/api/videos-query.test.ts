// /api/v1/videos features added for All Videos: caption sort,
// metric filters before paging, individually tracked only, @account search,
// and thumbnail links.
import { describe, expect, it } from "vitest";
import { createTrackingApi, parseMetricRules } from "./engine";
import { memorySource } from "./memory-source";
import { parseScope } from "./scope";
import type { VideoMeta } from "./types";

const video = (id: string, over: Partial<VideoMeta>): VideoMeta => ({
  id,
  platform: "tiktok",
  accountId: "a1",
  username: "lima",
  url: `https://www.tiktok.com/@lima/video/77000000000000000${id.slice(1)}`,
  caption: null,
  uploadDay: "2026-10-01",
  firstSeenAt: "2026-10-01T00:00:00Z",
  lastRefreshedAt: "2026-10-28T00:00:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
  ...over,
});

const videos = [
  video("v1", { caption: "banana split", lengthSec: 12 }),
  video("v2", {
    caption: "Apple pie",
    lengthSec: 61,
    thumbnailPath: "w/v2.jpg",
    thumbnailSourceUrl: "https://cdn/v2",
  }),
  video("v3", { caption: null, thumbnailSourceUrl: "https://p16-sign.tiktokcdn.com/v3" }),
  video("v4", { caption: "cherry", accountId: null, username: "papa", trackingMode: "single" }),
];
const readings = {
  v1: [["2026-10-28", 500, 10, 1, 0, 0]],
  v2: [["2026-10-28", 2000, 100, 5, 1, 2]],
  v3: [["2026-10-28", 1000, 50, 0, 0, 0]],
  v4: [["2026-10-28", 50, 5, 0, 0, 0]],
} as const;

const api = () =>
  createTrackingApi({
    ...memorySource({
      today: "2026-10-28",
      now: "2026-10-28T12:00:00Z",
      videos,
      accounts: [],
      readings: readings as never,
    }),
    thumbnailLinks: async (paths) => new Map(paths.map((p) => [p, `https://signed/${p}`])),
  });

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const page = { offset: 0, limit: 100 };

describe("videos", () => {
  it("sorts by caption, empty captions last in either direction", async () => {
    const asc = await api().videos(
      {},
      {
        ...page,
        sort: [
          { field: "caption", desc: false },
          { field: "id", desc: false },
        ],
      },
    );
    expect(ids(asc.rows)).toEqual(["v2", "v1", "v4", "v3"]);
    const desc = await api().videos(
      {},
      {
        ...page,
        sort: [
          { field: "caption", desc: true },
          { field: "id", desc: false },
        ],
      },
    );
    expect(ids(desc.rows)).toEqual(["v4", "v1", "v2", "v3"]);
  });

  it("applies metric rules before paging, so total counts only matches", async () => {
    const r = await api().videos(
      {},
      {
        offset: 0,
        limit: 1,
        sort: [{ field: "views", desc: true }],
        metrics: parseMetricRules("views:gte:600,lengthSec:lt:60"),
      },
    );
    expect([r.total, ids(r.rows)]).toEqual([1, ["v3"]]);
  });

  it("rejects an unknown metric, operator or a missing number", () => {
    expect(() => parseMetricRules("reach:gt:1")).toThrow("cannot filter by reach");
    expect(() => parseMetricRules("views:ne:1")).toThrow("filter operator ne");
    expect(() => parseMetricRules("views:gt:")).toThrow("needs a number");
  });

  it("trackingMode=single keeps the individually tracked videos", async () => {
    const r = await api().videos(parseScope(new URLSearchParams("trackingMode=single")), {
      ...page,
      sort: [{ field: "id", desc: false }],
    });
    expect(ids(r.rows)).toEqual(["v4"]);
  });

  it("@search matches handles only; plain search also matches captions and links", async () => {
    const at = await api().videos(
      {},
      { ...page, search: "@papa", sort: [{ field: "id", desc: false }] },
    );
    expect(ids(at.rows)).toEqual(["v4"]);
    const plain = await api().videos(
      {},
      { ...page, search: "APPLE", sort: [{ field: "id", desc: false }] },
    );
    expect(ids(plain.rows)).toEqual(["v2"]);
    const link = await api().videos(
      {},
      { ...page, search: "0000000003", sort: [{ field: "id", desc: false }] },
    );
    expect(ids(link.rows)).toEqual(["v3"]);
  });

  it("thumbnails: our stored copy when there is one, else the platform link", async () => {
    const r = await api().videos({}, { ...page, sort: [{ field: "id", desc: false }] });
    expect(r.rows.map((x) => x.thumbnailUrl)).toEqual([
      null,
      "https://signed/w/v2.jpg",
      "https://p16-sign.tiktokcdn.com/v3",
      null,
    ]);
  });
});
