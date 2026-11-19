// ViewsIgOnly is Instagram's own count of the reading
// the row shows, from video_daily.views_ig_only. It was the combined number
// on every cross-posted combined reel, as much as 2.1x too high
// (CReel000007: 62,376 shown against 29,420 on Instagram).
import { describe, expect, it } from "vitest";
import { createTrackingApi } from "./engine";
import { memorySource } from "./memory-source";
import type { VideoMeta } from "./types";

const video = (id: string, platform: VideoMeta["platform"]): VideoMeta => ({
  id,
  platform,
  accountId: "a",
  username: "a",
  url: `https://example.com/${id}`,
  caption: null,
  uploadDay: "2026-10-01",
  firstSeenAt: "2026-10-01T12:00:00Z",
  lastRefreshedAt: "2026-10-30T21:00:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
});

const api = () =>
  createTrackingApi(
    memorySource({
      today: "2026-10-30",
      now: "2026-10-30T22:00:00Z",
      accounts: [],
      videos: [
        video("combined", "instagram"),
        video("igonly", "instagram"),
        video("tiktok", "tiktok"),
      ],
      readings: {
        combined: [
          ["2026-10-20", 40_000, 500, 20, null, null, 20_000],
          ["2026-10-30", 62_376, 900, 30, null, null, 29_420],
        ],
        igonly: [
          ["2026-10-20", 3_000, 50, 2, null, null, 3_000],
          ["2026-10-30", 7_500, 90, 4, null, null, 7_500],
        ],
        tiktok: [["2026-10-30", 9_000, 100, 5, 1, 1]],
      },
    }),
  );

const sort = [{ field: "id" as const, desc: false }];

describe("viewsIgOnly is Instagram-only", () => {
  it("a combined reel returns Instagram's own count, not the combined one", async () => {
    const { rows } = await api().videos({}, { sort, offset: 0, limit: 10 });
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get("combined")).toMatchObject({ views: 62_376, viewsIgOnly: 29_420 });
  });

  it("an instagram_only reel returns viewsIgOnly equal to views; off Instagram it is null", async () => {
    const { rows } = await api().videos({}, { sort, offset: 0, limit: 10 });
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get("igonly")!.viewsIgOnly).toBe(by.get("igonly")!.views);
    expect(by.get("tiktok")!.viewsIgOnly).toBeNull();
  });

  it("under a range it is the range's Instagram-only gain", async () => {
    const range = { from: "2026-10-21", to: "2026-10-30" };
    const { rows } = await api().videos({ range }, { sort, offset: 0, limit: 10 });
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get("combined")).toMatchObject({ views: 22_376, viewsIgOnly: 9_420 });
  });
});
