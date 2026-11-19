// The day-30 lens reads source.day30, the
// payouts' reading, so its views, sort and filters agree with the Views at
// Day 30 column. The imported upload day can sit a day from the UTC one; the
// reading is then a day from the UTC row (rare, but it happens).
import { describe, expect, it } from "vitest";
import { createTrackingApi } from "./engine";
import { memorySource } from "./memory-source";
import type { Day30Reading, VideoMeta } from "./types";

const video = (id: string, uploadDay: string): VideoMeta => ({
  id,
  platform: "tiktok",
  accountId: "a1",
  username: "creator",
  url: `https://www.tiktok.com/@creator/video/${id}`,
  caption: null,
  uploadDay,
  firstSeenAt: "2026-08-20T00:00:00Z",
  lastRefreshedAt: "2026-10-29T21:20:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
});

// Shifted: UTC upload Sep 1, imported Aug 31, so payouts read Sep 30.
// plain: both Sep 1. young: inside its window.
const videos = [
  video("shifted", "2026-09-01"),
  video("plain", "2026-09-01"),
  video("young", "2026-10-19"),
];
const readings = {
  shifted: [
    ["2026-09-30", 38_000, 380, 3, 1, 1],
    ["2026-10-01", 40_000, 400, 4, 2, 2],
    ["2026-10-29", 90_000, 900, 9, 3, 3],
  ],
  plain: [
    ["2026-09-30", 37_000, 370, 3, 0, 0],
    ["2026-10-01", 39_000, 390, 4, 0, 0],
    ["2026-10-29", 80_000, 800, 8, 0, 0],
  ],
  young: [["2026-10-29", 5_000, 50, 1, 0, 0]],
} as const;

function api() {
  const source = memorySource({
    today: "2026-10-29",
    now: "2026-10-29T22:00:00Z",
    videos,
    accounts: [],
    readings: readings as never,
  });
  const day30 = source.day30.bind(source);
  // The ledger's upload day for "shifted" is the imported one (Aug 31).
  source.day30 = async (ids) => {
    const out = await day30(ids);
    if (out.has("shifted"))
      out.set("shifted", {
        uploadDay: "2026-08-31",
        targetDay: "2026-09-30",
        views: 38_000,
        method: "snapshot",
      } satisfies Day30Reading);
    return out;
  };
  return createTrackingApi(source);
}
const page = { offset: 0, limit: 100, sort: [{ field: "views", desc: true }] };

describe("the day-30 lens on the payouts' reading", () => {
  it("shows each video the views its Day 30 column shows", async () => {
    const res = await api().videos({}, { ...page, asOf: "day30" });
    for (const r of res.rows) if (r.day30 !== null) expect(r.views).toBe(r.day30);
    expect(res.rows.map((r) => [r.id, r.views, r.day30])).toEqual([
      ["plain", 39_000, 39_000],
      ["shifted", 38_000, 38_000],
      ["young", 5_000, null],
    ]);
  });

  it("takes the other counts from the reading's day", async () => {
    const res = await api().videos({}, { ...page, asOf: "day30" });
    const shifted = res.rows.find((r) => r.id === "shifted")!;
    expect([shifted.likes, shifted.comments, shifted.shares]).toEqual([380, 3, 1]);
  });

  it("names a video with no upload day as unknown, never showing its lifetime views", async () => {
    const source = memorySource({
      today: "2026-10-29",
      now: "2026-10-29T22:00:00Z",
      videos: [{ ...video("dateless", "2026-09-01"), uploadDay: null }],
      accounts: [],
      readings: { dateless: [["2026-10-29", 70_000, 700, 7, 0, 0]] } as never,
    });
    const res = await createTrackingApi(source).videos({}, { ...page, asOf: "day30" });
    expect(res.rows).toEqual([]);
    expect(res.day30Unknown).toEqual([
      { videoId: "dateless", reason: "no_reading", firstReadAt: null },
    ]);
  });

  it("sorts and filters on those views", async () => {
    const res = await api().videos(
      {},
      {
        ...page,
        sort: [{ field: "views", desc: false }],
        asOf: "day30",
        metrics: [{ metric: "views", op: "gte", value: 38_500 }],
      },
    );
    expect(res.rows.map((r) => r.id)).toEqual(["plain"]);
  });
});
