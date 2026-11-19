// A video first read after its day 30 has no day-30
// count. Its row's day30 is null with the reason, and the day-30 lens leaves
// it out and names it, never showing its lifetime views as day 30.
import { describe, expect, it } from "vitest";
import { createTrackingApi, day30Unknown } from "./engine";
import { memorySource } from "./memory-source";
import type { VideoMeta } from "./types";

const video = (id: string, uploadDay: string): VideoMeta => ({
  id,
  platform: "tiktok",
  accountId: "a1",
  username: "julietcreator",
  url: `https://www.tiktok.com/@julietcreator/video/76119000000000001${id.slice(1)}`,
  caption: null,
  uploadDay,
  firstSeenAt: "2026-10-29T01:35:00Z",
  lastRefreshedAt: "2026-10-29T21:20:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
});

// Late: uploaded Feb 27, first read Oct 29 (julietcreator 7611900000000000001).
// tracked: read on its day 30 and since. young: 10 days old.
const videos = [
  video("late", "2026-02-27"),
  video("tracked", "2026-09-01"),
  video("young", "2026-10-19"),
];
const readings = {
  late: [["2026-10-29", 8_430_512, 1000, 10, 5, 5]],
  tracked: [
    ["2026-10-01", 40_000, 400, 4, 0, 0],
    ["2026-10-29", 90_000, 900, 9, 0, 0],
  ],
  young: [["2026-10-29", 5_000, 50, 1, 0, 0]],
} as const;

const api = () =>
  createTrackingApi(
    memorySource({
      today: "2026-10-29",
      now: "2026-10-29T22:00:00Z",
      videos,
      accounts: [],
      readings: readings as never,
    }),
  );
const page = { offset: 0, limit: 100, sort: [{ field: "id", desc: false }] };

describe("day 30 for a video tracked after its day 30", () => {
  it("the row's day30 is unknown with the reason, not the lifetime count", async () => {
    const { rows } = await api().videos({}, page);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get("late")!.views).toBe(8_430_512);
    expect(byId.get("late")!.day30).toBeNull();
    expect(byId.get("late")!.day30Unknown).toEqual({
      reason: "first_read_after_day_30",
      firstReadAt: null,
    });
    expect(byId.get("tracked")!.day30).toBe(40_000);
    expect(byId.get("tracked")!.day30Unknown).toBeNull();
    // Open window: pending, which is not unknown.
    expect(byId.get("young")!.day30).toBeNull();
    expect(byId.get("young")!.day30Unknown).toBeNull();
  });

  it("the day-30 lens leaves it out and names it with the reason", async () => {
    const res = await api().videos({}, { ...page, asOf: "day30" });
    expect(res.rows.map((r) => [r.id, r.views])).toEqual([
      ["tracked", 40_000],
      ["young", 5_000],
    ]);
    expect(res.total).toBe(2);
    expect(res.day30Unknown).toEqual([
      { videoId: "late", reason: "first_read_after_day_30", firstReadAt: null },
    ]);
  });

  it("without the lens nothing is left out", async () => {
    const res = await api().videos({}, page);
    expect(res.total).toBe(3);
    expect(res.day30Unknown).toBeUndefined();
  });

  it("only backfill and missing readings are unknown", () => {
    const r = (method: string) => ({ uploadDay: "d", targetDay: "t", views: 1, method });
    expect(day30Unknown({ ...r("backfill"), firstReadAt: "2026-10-29T01:35:00Z" })).toEqual({
      reason: "first_read_after_day_30",
      firstReadAt: "2026-10-29T01:35:00Z",
    });
    expect(day30Unknown(r("missing"))).toEqual({ reason: "no_reading", firstReadAt: null });
    for (const m of ["snapshot", "interpolated", "carried", "pending"])
      expect(day30Unknown(r(m))).toBeNull();
    expect(day30Unknown(undefined)).toBeNull();
  });
});
