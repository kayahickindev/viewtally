// One "last refreshed". An account is as fresh as its
// least recently read video, by our own reads, so an import can no
// longer make an unread account look fresh (an Instagram account whose older
// reels went unread by us for 72 h). Paused accounts show "Paused" and are
// never stale (a paused account's TikToks).
import { describe, expect, it } from "vitest";
import { leastRecentRead } from "../cadence";
import { createTrackingApi, freshnessFrom, type FreshnessInput } from "./engine";
import { memorySource } from "./memory-source";
import type { AccountMeta, VideoMeta } from "./types";

const NOW = "2026-10-30T08:00:00Z";
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

const video = (id: string, accountId: string, lastRead: string | null): VideoMeta => ({
  id,
  platform: "instagram",
  accountId,
  username: accountId,
  url: `https://www.instagram.com/reel/${id}`,
  caption: null,
  // Inside 35 days, so the 12 h band holds them (an older reel's is 72 h).
  uploadDay: "2026-10-10",
  firstSeenAt: "2026-10-28T23:10:00Z",
  lastRefreshedAt: lastRead,
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
});

const account = (id: string, paused = false): AccountMeta => ({
  id,
  platform: "instagram",
  username: id,
  url: `https://www.instagram.com/${id}`,
  trackingWindow: "all",
  videosOnPlatform: null,
  followers: null,
  following: null,
  followersInRange: null,
  // The profile read: newer than any video read.
  lastRefreshedAt: hoursAgo(0.5),
  paused,
  flags: { removed: false, private: false },
});

const api = () =>
  createTrackingApi(
    memorySource({
      today: "2026-10-30",
      now: NOW,
      accounts: [account("mike"), account("lima"), account("papa", true)],
      videos: [
        // Mike: his young reel read an hour ago, his older reels 30 h ago.
        video("m1", "mike", hoursAgo(1)),
        video("m2", "mike", hoursAgo(30)),
        video("m3", "mike", hoursAgo(30)),
        // Lima: all read within the hour, plus one reel gone for 9 days.
        video("l1", "lima", hoursAgo(1)),
        video("l2", "lima", hoursAgo(0.9)),
        video("l3", "lima", hoursAgo(24 * 9)),
        // Papa: paused 2 days ago.
        video("p1", "papa", hoursAgo(48)),
      ],
      readings: {},
    }),
  );

describe("one last refreshed", () => {
  it("an account is as fresh as its least recently read video, not its newest read or profile", async () => {
    const rows = await api().accounts({}, [{ field: "username", desc: false }]);
    const by = new Map(rows.map((r) => [r.username, r]));
    expect(by.get("mike")!.lastRefreshedAt).toBe(hoursAgo(30));
    // A reel unread for 7 days or more is likely deleted and is left out.
    expect(by.get("lima")!.lastRefreshedAt).toBe(hoursAgo(1));
    expect(by.get("papa")!.paused).toBe(true);
    expect(by.get("mike")!.paused).toBe(false);
  });

  it("/freshness gives the account the same time, and never counts a paused account stale", async () => {
    const f = await api().freshness();
    const by = new Map(f.accounts.map((a) => [a.username, a]));
    expect(by.get("mike")).toMatchObject({ lastRefreshedAt: hoursAgo(30), staleVideos: 2 });
    expect(by.get("papa")).toMatchObject({ paused: true, staleVideos: 0, lastRefreshedAt: null });
    // The platform tile: the paused account's 48 h read neither counts stale nor sets the time.
    expect(f.platforms[0]).toMatchObject({
      videos: 7,
      staleVideos: 2 + 1,
      lastRefreshedAt: hoursAgo(30),
    });
  });

  it("leastRecentRead: never-read videos are left out; only stale reads left gives the latest", () => {
    const now = new Date(NOW);
    expect(leastRecentRead([hoursAgo(2), null, hoursAgo(5)], now)).toBe(hoursAgo(5));
    expect(leastRecentRead([hoursAgo(200), hoursAgo(300)], now)).toBe(hoursAgo(200));
    expect(leastRecentRead([null], now)).toBeNull();
  });

  // The hourly check's one true alarm (11-13): TikTok's tile said an old time
  // while every read was current, held back by a removed video the collectors
  // no longer read. The tile now reads the collectors' rule (collectorsRead).
  it("freshnessFrom leaves out a removed video and one its tracking mode does not read", () => {
    const v = (
      id: string,
      accountId: string | null,
      lastRefreshedAt: string | null,
      more: Partial<FreshnessInput["videos"][number]> = {},
    ): FreshnessInput["videos"][number] & { id: string } => ({
      id,
      platform: "tiktok",
      uploadDay: "2026-10-28",
      lastRefreshedAt,
      accountId,
      trackingMode: "account",
      removed: false,
      ...more,
    });
    const videos = [
      v("k1", "kilo", hoursAgo(1)),
      // Removed 2 days ago: its last read is old, but inside the 7 days
      // leastRecentRead would otherwise still count.
      v("k2", "kilo", hoursAgo(48), { removed: true }),
      // An account video with no account: the collectors never read it.
      v("x1", null, hoursAgo(50)),
      // A paused account's own video.
      v("s1", "sierra", hoursAgo(60)),
      // A single, read whatever its account: it counts.
      v("o1", null, hoursAgo(2), { trackingMode: "single" }),
      // A removed single.
      v("o2", null, hoursAgo(70), { trackingMode: "single", removed: true }),
    ];
    const input: FreshnessInput = {
      accounts: [
        { id: "kilo", platform: "tiktok", username: "kilo", paused: false },
        { id: "sierra", platform: "tiktok", username: "sierra", paused: true },
      ],
      videos,
      runs: [],
    };
    const f = freshnessFrom(input, NOW);
    expect(f.platforms).toEqual([
      {
        platform: "tiktok",
        accounts: 2,
        // The tile's total is every video it covers, as All Videos lists them.
        videos: 6,
        staleVideos: 0,
        lastRefreshedAt: hoursAgo(2),
      },
    ]);
    const by = new Map(f.accounts.map((a) => [a.id, a]));
    expect(by.get("kilo")).toMatchObject({
      videos: 2,
      staleVideos: 0,
      lastRefreshedAt: hoursAgo(1),
    });
    expect(by.get("sierra")).toMatchObject({ videos: 1, staleVideos: 0, lastRefreshedAt: null });
    expect(f.singles).toEqual({ videos: 3, staleVideos: 0, lastRefreshedAt: hoursAgo(2) });
    // Read as stale, the removed and the unread ones still never count.
    const unread = freshnessFrom(
      {
        ...input,
        videos: videos.map((x) =>
          x.id === "k1" || x.id === "o1" ? x : { ...x, lastRefreshedAt: null },
        ),
      },
      NOW,
    );
    expect(unread.platforms[0].staleVideos).toBe(0);
  });

  it("All Accounts leaves a removed video out of its last refresh, as /freshness does", async () => {
    const removed = { ...video("m4", "mike", hoursAgo(60)) };
    removed.flags = { ...removed.flags, removed: true };
    const t = createTrackingApi(
      memorySource({
        today: "2026-10-30",
        now: NOW,
        accounts: [account("mike")],
        videos: [video("m1", "mike", hoursAgo(1)), video("m2", "mike", hoursAgo(30)), removed],
        readings: {},
      }),
    );
    const [row] = await t.accounts({}, []);
    expect(row.lastRefreshedAt).toBe(hoursAgo(30));
    expect(row.videosTracked).toBe(3);
    const f = await t.freshness();
    expect(f.accounts[0].lastRefreshedAt).toBe(row.lastRefreshedAt);
    expect(f.platforms[0].lastRefreshedAt).toBe(hoursAgo(30));
  });
});
