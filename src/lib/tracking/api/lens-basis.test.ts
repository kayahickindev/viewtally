import { describe, expect, it } from "vitest";
import { createTrackingApi, rangeOf } from "./engine";
import { memorySource, type Reading } from "./memory-source";
import type { AccountMeta, TrackingSource, VideoMeta } from "./types";

// The imported history
// read 40,281 on Sep 30 and runs 13,631 above the platform's count; our own
// read on Oct 29 is 26,800. Stored rows mix the two, so month to date read
// -13,481. On one basis (lensRowsAt, lensTotals) it reads 150.
const account: AccountMeta = {
  id: "a1",
  platform: "tiktok",
  username: "foxtrotcreator",
  url: "https://www.tiktok.com/@foxtrotcreator",
  trackingWindow: "all",
  videosOnPlatform: 1,
  followers: null,
  following: null,
  followersInRange: null,
  lastRefreshedAt: "2026-10-29T01:43:00Z",
  flags: { removed: false, private: false },
};
const video: VideoMeta = {
  id: "v1",
  platform: "tiktok",
  accountId: "a1",
  username: "foxtrotcreator",
  url: "https://www.tiktok.com/@foxtrotcreator/video/7667900000000000001",
  caption: null,
  uploadDay: "2026-07-29",
  firstSeenAt: "2026-10-28T22:47:55Z",
  lastRefreshedAt: "2026-10-29T01:43:00Z",
  lengthSec: 20,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
};
const base = {
  today: "2026-10-30",
  now: "2026-10-30T04:39:00Z",
  videos: [video],
  accounts: [account],
};
const stored = (readings: Reading[]) => memorySource({ ...base, readings: { v1: readings } });

const asStored = stored([
  ["2026-09-30", 40281, 4931, 20, 0, 0],
  ["2026-10-28", 40429, 4931, 20, 0, 0],
  ["2026-10-29", 26800, 3487, 20, 0, 0],
]);
const onePlatformBasis = stored([
  ["2026-09-30", 40281 - 13631, 4931 - 1444, 20, 0, 0],
  ["2026-10-28", 40429 - 13631, 4931 - 1444, 20, 0, 0],
  ["2026-10-29", 26800, 3487, 20, 0, 0],
]);
const withLens: TrackingSource = {
  ...asStored,
  lensRowsAt: onePlatformBasis.rowsAt,
  lensTotals: onePlatformBasis.totals,
};
const mtd = { range: { from: "2026-10-01", to: "2026-10-30" } };

describe("range lenses on one basis", () => {
  it("stored rows alone mix the bases: the month reads negative", async () => {
    const [row] = await createTrackingApi(asStored).accounts(mtd, []);
    expect(row.views).toBe(26800 - 40281);
  });

  it("an account's range reads both ends on the platform's basis", async () => {
    const [row] = await createTrackingApi(withLens).accounts(mtd, []);
    expect(row.views).toBe(26800 - (40281 - 13631));
    expect(row.likes).toBe(3487 - (4931 - 1444));
  });

  it("a video's range views and the Overview cards read the same basis", async () => {
    const api = createTrackingApi(withLens);
    const { rows } = await api.videos(mtd, { sort: [], offset: 0, limit: 10 });
    expect(rows[0].views).toBe(150);
    const summary = await api.summary(mtd);
    expect(summary.cards.views.value).toBe(150);
    // The series no longer falls where the imported history hands over to our reads.
    const series = await api.series(mtd);
    expect(series.every((r, i) => i === 0 || r.views >= series[i - 1].views)).toBe(true);
  });

  it("a range series of any length reads on the platform's basis", async () => {
    let lensCalls = 0;
    const api = createTrackingApi({
      ...withLens,
      lensTotals: (...a) => {
        lensCalls++;
        return onePlatformBasis.totals(...a);
      },
    });
    // 122 days: past the old 92-day limit, so it no longer mixes the bases.
    const long = await api.series({ range: { from: "2026-07-01", to: "2026-10-30" } });
    expect(lensCalls).toBe(1);
    expect(long.every((r, i) => i === 0 || r.views >= long[i - 1].views)).toBe(true);
    await api.series(mtd);
    expect(lensCalls).toBe(2);
  });

  it("all time keeps the stored rows", async () => {
    const api = createTrackingApi(withLens);
    const [row] = await api.accounts({}, []);
    expect(row.views).toBe(26800);
    const series = await api.series({});
    expect(series.at(-1)!.views).toBe(26800);
    expect(series.find((r) => r.day === "2026-10-28")!.views).toBe(40429);
  });
});

describe("rangeOf", () => {
  const end = { views: 14100, likes: 10, comments: 1, shares: 0, saves: 0 };
  const start = (views: number) => ({
    day: "2026-09-30",
    method: "snapshot" as const,
    views,
    likes: 10,
    comments: 1,
    shares: 0,
    saves: 0,
  });

  it("reads a fall within 1% of the start as 0 (a rounded public read, a source a few views apart)", () => {
    expect(rangeOf(end, start(14130)).views).toBe(0);
  });

  it("keeps a larger fall: the platform's count fell", () => {
    expect(rangeOf({ ...end, views: 410 }, start(607)).views).toBe(-197);
  });

  it("keeps a small fall in comments or likes: those do fall on the platform", () => {
    const r = rangeOf(
      { ...end, comments: 1484, likes: 9000 },
      { ...start(14130), comments: 1500, likes: 9010 },
    );
    expect(r.comments).toBe(-16);
    expect(r.likes).toBe(-10);
  });

  it("reads a fall within the public page's 0.1K rounding of a count of 10K or more as 0", () => {
    expect(rangeOf({ ...end, likes: 117800 }, { ...start(14130), likes: 117867 }).likes).toBe(0);
  });

  it("counts everything up to the end for a video uploaded inside the range", () => {
    expect(rangeOf(end, undefined).views).toBe(14100);
  });
});
