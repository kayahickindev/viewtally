// A server instance keeps catalog rows across data
// versions, and a cover link change marks no row when the video has a stored
// copy (the collector writes a fresh signed link at every read). The link is
// shown only when that copy cannot be signed, and then it is the current one.
import { describe, expect, it } from "vitest";
import { createTrackingApi } from "./engine";
import { memorySource } from "./memory-source";
import type { TrackingSource, VideoMeta } from "./types";

const video = (id: string, thumbnailPath: string | null): VideoMeta => ({
  id,
  platform: "tiktok",
  accountId: null,
  username: "mike",
  url: `https://www.tiktok.com/@mike/video/${id}`,
  caption: null,
  uploadDay: "2026-10-01",
  firstSeenAt: "2026-10-02T00:00:00Z",
  lastRefreshedAt: "2026-10-29T00:00:00Z",
  lengthSec: 20,
  sound: { name: null, link: null },
  trackingMode: "single",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
  thumbnailSourceUrl: `https://p16.tiktokcdn.com/${id}.jpg?x-expires=1`,
  thumbnailPath,
});

const base = memorySource({
  today: "2026-10-30",
  now: "2026-10-30T12:00:00Z",
  videos: [video("a", "ws/a.jpg"), video("b", "ws/b.jpg"), video("c", null)],
  accounts: [],
  readings: {},
});

const page = { sort: [], offset: 0, limit: 10 };

describe("cover links of videos with a stored copy", () => {
  it("a signed copy is shown, and no link is read", async () => {
    let asked: readonly string[] | null = null;
    const api = createTrackingApi({
      ...base,
      thumbnailLinks: async (paths) => new Map(paths.map((p) => [p, `https://signed/${p}`])),
      thumbnailSources: async (ids) => ((asked = ids), new Map()),
    } as TrackingSource);
    const { rows } = await api.videos({}, page);
    expect(rows.map((r) => r.thumbnailUrl)).toEqual([
      "https://signed/ws/a.jpg",
      "https://signed/ws/b.jpg",
      "https://p16.tiktokcdn.com/c.jpg?x-expires=1",
    ]);
    expect(asked).toBeNull();
  });

  it("a copy that cannot be signed shows the video's current link, not the kept one", async () => {
    let asked: readonly string[] | null = null;
    const api = createTrackingApi({
      ...base,
      thumbnailLinks: async (paths) =>
        new Map(paths.filter((p) => p !== "ws/b.jpg").map((p) => [p, `https://signed/${p}`])),
      thumbnailSources: async (ids) => (
        (asked = ids),
        new Map([["b", "https://p16.tiktokcdn.com/b.jpg?x-expires=2"]])
      ),
    } as TrackingSource);
    const { rows } = await api.videos({}, page);
    expect(rows.map((r) => r.thumbnailUrl)).toEqual([
      "https://signed/ws/a.jpg",
      "https://p16.tiktokcdn.com/b.jpg?x-expires=2",
      "https://p16.tiktokcdn.com/c.jpg?x-expires=1",
    ]);
    expect(asked).toEqual(["b"]);
  });
});
