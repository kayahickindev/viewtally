/// <reference types="vitest/globals" />
/* global describe, it, expect */
import type { TikTokProfile, TikTokVideo } from "./tiktok";
import { CreditCapError, ScHttpError, type TikTokPaidRead } from "./scrapecreators";
import {
  EXACT_FROM_VIEWS,
  needsExact,
  publicMissReason,
  type TrackedVideo,
  type Day30Video,
  FULL_JOB,
  WINDOW_JOB,
  cleanError,
  runTikTokCollector,
  type CollectorSources,
  type CollectorStore,
  type RunCounts,
  type RunStatus,
  type SingleVideo,
  type TrackedAccount,
} from "./tiktok-collector";

const NOW = new Date("2026-10-28T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (n: number) => Math.floor((NOW.getTime() - n * DAY) / 1000);

function entry(id: string, ageDays: number, views: number) {
  return {
    id,
    timestamp: daysAgo(ageDays),
    view_count: views,
    like_count: 1,
    comment_count: 0,
    repost_count: 0,
    save_count: 0,
    uploader: "creator",
  };
}

function memoryStore(
  accounts: TrackedAccount[],
  singles: SingleVideo[] = [],
  lastFull: Date | null = null,
) {
  const state = {
    runs: [] as Array<{
      id: number;
      job: string;
      status: RunStatus | "running";
      counts?: RunCounts;
    }>,
    videos: new Map<string, { id: string; accountId: string | null }>(),
    snapshots: [] as Array<{ videoId: string; views: number | null; source?: string }>,
    profiles: [] as TikTokProfile[],
    captions: new Map<string, string | null>(),
  };
  const store: CollectorStore = {
    lastFullSweepAt: async () => lastFull,
    startRun: async (job) => {
      state.runs.push({ id: state.runs.length + 1, job, status: "running" });
      return state.runs.length;
    },
    heartbeat: async () => {},
    finishRun: async (id, status, counts) => {
      Object.assign(state.runs[id - 1], { status, counts });
    },
    trackedAccounts: async () => accounts,
    singleVideos: async () => singles,
    saveProfile: async (_a, p) => {
      state.profiles.push(p);
    },
    saveVideos: async (accountId, videos: TikTokVideo[]) => {
      const ids = new Map<string, string>();
      for (const v of videos) {
        const known = state.videos.get(v.externalId);
        const id = known?.id ?? `vid-${v.externalId}`;
        state.videos.set(v.externalId, { id, accountId: accountId ?? known?.accountId ?? null });
        state.captions.set(v.externalId, v.caption);
        ids.set(v.externalId, id);
      }
      return ids;
    },
    saveSnapshots: async (rows) => {
      rows.forEach((r) =>
        state.snapshots.push({ videoId: r.videoId, views: r.video.views, source: r.source }),
      );
      return rows.length;
    },
  };
  return { store, state };
}

const profileHtml = `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(
  {
    __DEFAULT_SCOPE__: {
      "webapp.user-detail": {
        statusCode: 0,
        userInfo: {
          user: { id: "1", uniqueId: "creator" },
          stats: { followerCount: 5, videoCount: 1 },
        },
      },
    },
  },
)}</script>`;

function fakeSources(
  listing: (args: string[]) => unknown,
  html: (url: string) => string = () => profileHtml,
) {
  const calls: string[][] = [];
  const sources: CollectorSources = {
    fetchHtml: async (url) => html(url),
    ytdlp: async (args) => {
      calls.push(args);
      return JSON.stringify(listing(args));
    },
    sleep: async () => {},
  };
  return { sources, calls };
}

describe("runTikTokCollector", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };

  it("pages the listing until it passes 35 days and snapshots only the window", async () => {
    // 100 videos, one a day, newest first, plus an old pinned video on top.
    const all = [
      entry("9000", 400, 7),
      ...Array.from({ length: 100 }, (_, i) => entry(String(1000 + i), i, i * 10 + 1)),
    ];
    const { sources, calls } = fakeSources((args) => {
      const range = args[args.indexOf("--playlist-items") + 1];
      const n = Number(range.split(":")[1]);
      return { entries: all.slice(0, n) };
    });
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - DAY));

    const result = await runTikTokCollector(store, sources, { now: () => NOW });

    expect(result.job).toBe(WINDOW_JOB);
    expect(result.status).toBe("ok");
    // 60 items reached day 58, past the cutoff: one page was enough.
    expect(calls.map((c) => c[c.indexOf("--playlist-items") + 1])).toEqual(["1:60"]);
    // Days 0..35 inclusive; the pinned 400-day-old video is outside the window.
    expect(state.snapshots).toHaveLength(36);
    expect(state.snapshots.some((s) => s.videoId === "vid-9000")).toBe(false);
    expect(state.profiles).toHaveLength(1);
    expect(state.runs[0].counts).toMatchObject({
      accountsSeen: 1,
      videosSeen: 36,
      snapshotsWritten: 36,
    });
  });

  it("asks for a longer listing when 60 items do not reach the cutoff", async () => {
    const all = Array.from({ length: 150 }, (_, i) => entry(String(1000 + i), i / 4, 1));
    const { sources, calls } = fakeSources((args) => {
      const n = Number(args[args.indexOf("--playlist-items") + 1].split(":")[1]);
      return { entries: all.slice(0, n) };
    });
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - DAY));

    await runTikTokCollector(store, sources, { now: () => NOW });

    expect(calls.map((c) => c[c.indexOf("--playlist-items") + 1])).toEqual([
      "1:60",
      "1:120",
      "1:240",
    ]);
    expect(state.snapshots).toHaveLength(141); // ages 0 to 35 days at 4 a day
  });

  it("runs the full sweep when the last one is a week old", async () => {
    const all = Array.from({ length: 10 }, (_, i) => entry(String(1000 + i), i * 30, 1));
    const { sources, calls } = fakeSources(() => ({ entries: all }));
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - 7 * DAY));

    const result = await runTikTokCollector(store, sources, { now: () => NOW });

    expect(result.job).toBe(FULL_JOB);
    expect(calls[0]).not.toContain("--playlist-items");
    expect(state.snapshots).toHaveLength(10);
  });

  it("reads single videos from the page, falls back to yt-dlp, and skips ones already listed", async () => {
    const videoPage = (id: string) =>
      `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({
        __DEFAULT_SCOPE__: {
          "webapp.video-detail": {
            statusCode: 0,
            itemInfo: {
              itemStruct: {
                id,
                createTime: "1792892060",
                author: { uniqueId: "x" },
                stats: { playCount: 42 },
              },
            },
          },
        },
      })}</script>`;
    const { sources, calls } = fakeSources(
      (args) =>
        args.includes("--skip-download")
          ? entry("3000", 50, 99)
          : { entries: [entry("1000", 1, 5)] },
      (url) =>
        url.includes("/video/2000")
          ? videoPage("2000")
          : url.includes("/video/")
            ? "<html>blocked</html>"
            : profileHtml,
    );
    const singles: SingleVideo[] = [
      { id: "vid-1000", externalId: "1000", url: "https://www.tiktok.com/@creator/video/1000" },
      { id: "s-2000", externalId: "2000", url: "https://www.tiktok.com/@x/video/2000" },
      { id: "s-3000", externalId: "3000", url: "https://www.tiktok.com/@x/video/3000" },
    ];
    const { store, state } = memoryStore([account], singles, new Date(NOW.getTime() - DAY));

    const result = await runTikTokCollector(store, sources, { now: () => NOW });

    expect(result.status).toBe("ok");
    expect(state.snapshots).toEqual([
      { videoId: "vid-1000", views: 5 },
      { videoId: "s-2000", views: 42 },
      { videoId: "s-3000", views: 99 },
    ]);
    expect(calls.filter((c) => c.includes("--skip-download"))).toHaveLength(1);
  });

  // Seen 2026-10-28 on 18 of Lima's videos: the listing API returns views,
  // likes, shares and saves as 0 (comments intact) while the video page has
  // the real counts (7648900000000000001: listing 0, page 152,400, imported 152,353).
  it("re-reads a listed video with zero views from its own page", async () => {
    const zeroed = { ...entry("7648900000000000001", 140, 0), like_count: 0, comment_count: 131 };
    const videoPage = `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(
      {
        __DEFAULT_SCOPE__: {
          "webapp.video-detail": {
            statusCode: 0,
            itemInfo: {
              itemStruct: {
                id: "7648900000000000001",
                createTime: String(daysAgo(140)),
                author: { uniqueId: "creator" },
                stats: {
                  playCount: 152400,
                  diggCount: 19700,
                  commentCount: 131,
                  shareCount: 612,
                  collectCount: "7318",
                },
              },
            },
          },
        },
      },
    )}</script>`;
    const { sources } = fakeSources(
      () => ({ entries: [entry("1000", 1, 5), zeroed] }),
      (url) => (url.includes("/video/") ? videoPage : profileHtml),
    );
    const { store, state } = memoryStore([account], [], null);

    const result = await runTikTokCollector(store, sources, { now: () => NOW });

    expect(result.status).toBe("ok");
    expect(state.snapshots).toEqual([
      { videoId: "vid-1000", views: 5 },
      { videoId: "vid-7648900000000000001", views: 152400 },
    ]);
  });

  it("stores a listed '' caption but not a zeroed entry's, a degraded read", async () => {
    const zeroed = { ...entry("2000", 140, 0), description: "" };
    const { sources } = fakeSources(
      () => ({ entries: [{ ...entry("1000", 1, 5), description: "" }, zeroed] }),
      (url) => (url.includes("/video/") ? "" : profileHtml),
    );
    const { store, state } = memoryStore([account], [], null);

    await runTikTokCollector(store, sources, { now: () => NOW });

    expect(state.captions.get("1000")).toBe("");
    expect(state.captions.get("2000")).toBeNull();
  });

  it("keeps going when one account fails and marks the run partial", async () => {
    const accounts = [account, { id: "acc-2", handle: "broken", externalId: null }];
    const { sources } = fakeSources((args) => {
      if (args.some((a) => a.includes("@broken")))
        throw new Error("ERROR: Unable to extract secondary user ID\nmore");
      return { entries: [entry("1000", 1, 5)] };
    });
    const { store, state } = memoryStore(accounts, [], new Date(NOW.getTime() - DAY));

    const result = await runTikTokCollector(store, sources, { now: () => NOW });

    expect(result.status).toBe("partial");
    expect(state.snapshots).toHaveLength(1);
    expect(result.counts.errors).toEqual([
      "@broken listing: ERROR: Unable to extract secondary user ID",
    ]);
  });

  it("marks the run failed when every account fails", async () => {
    const { sources } = fakeSources(() => {
      throw new Error("blocked");
    });
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - DAY));

    const result = await runTikTokCollector(store, sources, { now: () => NOW });

    expect(result.status).toBe("failed");
    expect(state.runs[0].status).toBe("failed");
  });
});

describe("cleanError", () => {
  it("keeps one bounded line and drops query strings", () => {
    expect(cleanError("x", new Error("GET https://t.example/a?token=abc failed\nstack"))).toBe(
      "x: GET https://t.example/a?… failed",
    );
  });
});

const paid = (id: string, views: number, flags: string[] = []): TikTokPaidRead => ({
  video: {
    externalId: id,
    handle: "creator",
    url: `https://www.tiktok.com/@creator/video/${id}`,
    uploadedAt: null,
    caption: null,
    durationSeconds: null,
    sound: null,
    views,
    likes: 133_005,
    comments: 1,
    shares: 1,
    saves: 1,
  },
  flags,
});

describe("exact counts above 1M views", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };

  it("replaces the rounded count of a 1M+ video and tags the row, leaving the rest public", async () => {
    // 2026-10-28: the public page said 1,000,000; ScrapeCreators said 1,062,418.
    const { sources } = fakeSources(() => ({
      entries: [entry("7001", 1, 1_000_000), entry("7002", 2, 971_300)],
    }));
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - DAY));
    const asked: string[] = [];
    let credits = 0;
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async (url) => {
        asked.push(url.split("/").pop()!);
        credits += 1;
        return paid("7001", 1_062_418);
      },
      creditsUsed: () => credits,
    });
    expect(EXACT_FROM_VIEWS).toBe(1_000_000);
    expect(asked).toEqual(["7001"]);
    expect(state.snapshots).toEqual([
      { videoId: "vid-7001", views: 1_062_418, source: "scrapecreators" },
      { videoId: "vid-7002", views: 971_300, source: undefined },
    ]);
    expect(result.counts.creditsUsed).toBe(1);
  });

  it("keeps the public count when the exact read fails", async () => {
    const { sources } = fakeSources(() => ({ entries: [entry("7001", 1, 1_100_000)] }));
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - DAY));
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async () => {
        throw new Error("HTTP 500");
      },
    });
    expect(state.snapshots).toEqual([{ videoId: "vid-7001", views: 1_100_000, source: undefined }]);
    expect(result.status).toBe("partial");
  });
});

describe("exact counts on the days around day 30 (payouts read day 30)", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };
  const at = (ageDays: number) => new Date(NOW.getTime() - ageDays * DAY).toISOString();

  it("needs an exact read from 10,000 views on days 29 to 31, and from 1M always", () => {
    expect(needsExact({ views: 49_800, uploadedAt: at(30) }, NOW, true)).toBe(true);
    expect(needsExact({ views: 49_800, uploadedAt: at(29) }, NOW, true)).toBe(true);
    expect(needsExact({ views: 49_800, uploadedAt: at(31) }, NOW, true)).toBe(true);
    expect(needsExact({ views: 49_800, uploadedAt: at(28) }, NOW, true)).toBe(false);
    expect(needsExact({ views: 49_800, uploadedAt: at(32) }, NOW, true)).toBe(false);
    // Under 10,000 the public count is exact.
    expect(needsExact({ views: 9_999, uploadedAt: at(30) }, NOW, true)).toBe(false);
    expect(needsExact({ views: 1_000_000, uploadedAt: at(90) }, NOW, true)).toBe(true);
    expect(needsExact({ views: 49_800, uploadedAt: null }, NOW, true)).toBe(false);
    expect(needsExact({ views: null, uploadedAt: at(30) }, NOW, true)).toBe(false);
  });

  it("replaces a rounded day-30 count with the exact one and leaves other ages public", async () => {
    // The page showed 49,800 where the exact count was 49,771.
    const { sources } = fakeSources(() => ({
      entries: [entry("7101", 30, 49_800), entry("7102", 20, 49_800), entry("7103", 30, 9_500)],
    }));
    const { store, state } = memoryStore([account], [], new Date(NOW.getTime() - DAY));
    const asked: string[] = [];
    await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async (url) => {
        asked.push(url.split("/").pop()!);
        return paid("7101", 49_771);
      },
    });
    expect(asked).toEqual(["7101"]);
    expect(state.snapshots).toEqual([
      { videoId: "vid-7101", views: 49_771, source: "scrapecreators" },
      { videoId: "vid-7102", views: 49_800, source: undefined },
      { videoId: "vid-7103", views: 9_500, source: undefined },
    ]);
  });
});

describe("tracked videos the public reads miss", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };
  // Lima 7653900000000000001 (2026-10-28): public, in no listing, page returns no item.
  const hidden: TrackedVideo = {
    id: "vid-7653",
    externalId: "7653",
    url: "https://www.tiktok.com/@creator/video/7653",
    uploadedAt: new Date(NOW.getTime() - 130 * DAY).toISOString(),
    accountId: "acc-1",
    publicMissAt: null,
  };
  const noItemPage = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({
    __DEFAULT_SCOPE__: { "webapp.video-detail": { statusCode: 10204 } },
  })}</script>`;
  const sourcesFor = () =>
    fakeSources(
      (args) => (args.includes("--flat-playlist") ? { entries: [entry("7001", 1, 5)] } : {}),
      (url) => (url.includes("/video/") ? noItemPage : profileHtml),
    );
  const withTracked = (videos: TrackedVideo[], lastFull: Date | null) => {
    const mem = memoryStore([account], [], lastFull);
    const misses: Array<{ id: string; reason: string }> = [];
    mem.store.trackedVideos = async () => videos;
    mem.store.setPublicMiss = async (id, reason) => {
      misses.push({ id, reason: reason ?? "cleared" });
      videos.find((v) => v.id === id)!.publicMissAt = reason ? NOW : null;
    };
    return { ...mem, misses };
  };

  it("reads a missed video through the paid read and records why", async () => {
    const videos = [{ ...hidden }];
    const { store, state, misses } = withTracked(videos, null);
    const { sources } = sourcesFor();
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async () => paid("7653", 237_367),
    });
    expect(result.job).toBe(FULL_JOB);
    expect(state.snapshots).toContainEqual({
      videoId: "vid-7653",
      views: 237_367,
      source: "scrapecreators",
    });
    expect(misses).toEqual([
      {
        id: "vid-7653",
        reason: expect.stringMatching(
          /^not in the public listing; public read: page not_found 10204; yt-dlp returned no video; ScrapeCreators: no flag on the video$/,
        ),
      },
    ]);
    expect(result.status).toBe("ok");
  });

  it("treats a yt-dlp read without counts as a miss and reads it paid", async () => {
    const videos = [{ ...hidden }];
    const { store, state, misses } = withTracked(videos, null);
    const { sources } = fakeSources(
      (args) =>
        args.includes("--flat-playlist")
          ? { entries: [entry("7001", 1, 5)] }
          : { id: "7653", timestamp: 1781921521, uploader: "creator" },
      (url) => (url.includes("/video/") ? noItemPage : profileHtml),
    );
    await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async () => paid("7653", 237_367),
    });
    expect(state.snapshots.filter((s) => s.videoId === "vid-7653")).toEqual([
      { videoId: "vid-7653", views: 237_367, source: "scrapecreators" },
    ]);
    expect(misses[0].reason).toContain("yt-dlp returned no counts");
  });

  it("names what hides a video when ScrapeCreators shows it", async () => {
    expect(publicMissReason(paid("1", 1, ["slideshow", "pinned"]), "page: no item")).toBe(
      "not in the public listing; page: no item; ScrapeCreators: slideshow, pinned",
    );
  });

  it("reads a known miss in every run whose window holds it, free first, paid only when the free read fails", async () => {
    const recent = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const videos = [{ ...hidden, uploadedAt: recent, publicMissAt: NOW }];
    const { store, state } = withTracked(videos, new Date(NOW.getTime() - DAY));
    const { sources, calls } = sourcesFor();
    let paidCalls = 0;
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      plan: { job: "tiktok-young", windowDays: 7 },
      paidRead: async () => {
        paidCalls += 1;
        return paid("7653", 237_400);
      },
    });
    expect(result.job).toBe("tiktok-young");
    expect(calls.some((c) => c.some((a) => a.includes("7653")))).toBe(true);
    expect(paidCalls).toBe(1);
    expect(state.snapshots).toContainEqual({
      videoId: "vid-7653",
      views: 237_400,
      source: "scrapecreators",
    });
  });

  it("leaves an old known miss to the full sweep, so a short run never repeats its paid read", async () => {
    let paidCalls = 0;
    const paidRead = async () => {
      paidCalls += 1;
      return paid("7653", 237_400);
    };
    const young = withTracked([{ ...hidden, publicMissAt: NOW }], NOW);
    await runTikTokCollector(young.store, sourcesFor().sources, {
      now: () => NOW,
      plan: { job: "tiktok-young", windowDays: 7 },
      paidRead,
    });
    expect(paidCalls).toBe(0);
    expect(young.state.snapshots.some((s) => s.videoId === "vid-7653")).toBe(false);

    const full = withTracked([{ ...hidden, publicMissAt: NOW }], NOW);
    await runTikTokCollector(full.store, sourcesFor().sources, {
      now: () => NOW,
      plan: { job: FULL_JOB, windowDays: null },
      paidRead,
    });
    expect(paidCalls).toBe(1);
    expect(full.state.snapshots).toContainEqual({
      videoId: "vid-7653",
      views: 237_400,
      source: "scrapecreators",
    });
  });

  it("clears the mark when the free read works again", async () => {
    const videos = [
      { ...hidden, uploadedAt: new Date(NOW.getTime() - 3 * DAY).toISOString(), publicMissAt: NOW },
    ];
    const { store, state, misses } = withTracked(videos, new Date(NOW.getTime() - DAY));
    const { sources } = fakeSources(
      (args) =>
        args.includes("--flat-playlist")
          ? { entries: [entry("7001", 1, 5)] }
          : entry("7653", 130, 240_000),
      (url) => (url.includes("/video/") ? noItemPage : profileHtml),
    );
    let paidCalls = 0;
    await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async () => {
        paidCalls += 1;
        return paid("7653", 1);
      },
    });
    expect(paidCalls).toBe(0);
    expect(state.snapshots).toContainEqual({
      videoId: "vid-7653",
      views: 240_000,
      source: undefined,
    });
    expect(misses).toEqual([{ id: "vid-7653", reason: "cleared" }]);
  });

  it("never marks or pays for an account whose listing failed this run (yt-dlp blocked)", async () => {
    const videos = [
      { ...hidden },
      { ...hidden, id: "vid-7654", externalId: "7654", url: hidden.url.replace("7653", "7654") },
    ];
    const { store, misses } = withTracked(videos, null);
    const { sources } = fakeSources(
      () => {
        throw new Error("HTTP Error 403: Forbidden");
      },
      (url) => (url.includes("/video/") ? noItemPage : profileHtml),
    );
    let paidCalls = 0;
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async () => {
        paidCalls += 1;
        return paid("7653", 1);
      },
    });
    expect(paidCalls).toBe(0);
    expect(misses).toEqual([]);
    expect(result.status).toBe("failed");
  });

  it("reads a video we have never read, in a window run too (Lima 7653900000000000001)", async () => {
    const videos = [{ ...hidden, neverRead: true }];
    const { store, state, misses } = withTracked(videos, new Date(NOW.getTime() - DAY));
    const { sources } = sourcesFor();
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async () => paid("7653", 237_367),
    });
    expect(result.job).toBe(WINDOW_JOB);
    expect(state.snapshots).toContainEqual({
      videoId: "vid-7653",
      views: 237_367,
      source: "scrapecreators",
    });
    expect(misses.map((m) => m.id)).toEqual(["vid-7653"]);
  });

  it("leaves an old never-read video out of a young run, so a gone video is not paid for every 3 hours", async () => {
    const videos = [{ ...hidden, neverRead: true }];
    const { store, state } = withTracked(videos, NOW);
    let paidCalls = 0;
    await runTikTokCollector(store, sourcesFor().sources, {
      now: () => NOW,
      plan: { job: "tiktok-young", windowDays: 7 },
      paidRead: async () => {
        paidCalls += 1;
        return paid("7653", 1);
      },
    });
    expect(paidCalls).toBe(0);
    expect(state.snapshots.some((s) => s.videoId === "vid-7653")).toBe(false);
  });

  it("never pays for an account whose listing came back truncated (Mike: 0 of 497 while TikTok throttled)", async () => {
    const big = profileHtml.replace('"videoCount":1', '"videoCount":497');
    for (const lastFull of [null, new Date(NOW.getTime() - DAY)]) {
      const videos = [{ ...hidden, uploadedAt: new Date(NOW.getTime() - DAY).toISOString() }];
      const { store, misses } = withTracked(videos, lastFull);
      const { sources } = fakeSources(
        (args) => (args.includes("--flat-playlist") ? { entries: [] } : {}),
        (url) => (url.includes("/video/") ? noItemPage : big),
      );
      let paidCalls = 0;
      const result = await runTikTokCollector(store, sources, {
        now: () => NOW,
        paidRead: async () => {
          paidCalls += 1;
          return paid("7653", 1);
        },
      });
      expect(paidCalls).toBe(0);
      expect(misses).toEqual([]);
      expect(result.counts.errors.join("\n")).toContain("@creator listing incomplete: 0 of 497");
    }
  });

  it("gives an old single whose public read fails a paid read on the full sweep, and leaves it to that sweep otherwise", async () => {
    const single: TrackedVideo = {
      ...hidden,
      id: "vid-s",
      externalId: "7999",
      url: "https://www.tiktok.com/@creator/video/7999",
      accountId: null,
      trackingMode: "single",
    };
    const mem = memoryStore([account], [single], new Date(NOW.getTime() - DAY));
    mem.store.trackedVideos = async () => [single];
    mem.store.setPublicMiss = async () => {};
    const window = await runTikTokCollector(mem.store, sourcesFor().sources, {
      now: () => NOW,
      paidRead: async () => paid("7999", 77),
    });
    expect(window.job).toBe(WINDOW_JOB);
    expect(mem.state.snapshots.some((s) => s.videoId === "vid-s")).toBe(false);
    const result = await runTikTokCollector(mem.store, sourcesFor().sources, {
      now: () => NOW,
      plan: { job: FULL_JOB, windowDays: null },
      paidRead: async () => paid("7999", 77),
    });
    expect(result.job).toBe(FULL_JOB);
    expect(mem.state.snapshots).toContainEqual({
      videoId: "vid-s",
      views: 77,
      source: "scrapecreators",
    });
  });

  it("leaves an old unmissed video to the weekly sweep and reports a miss when no paid read is set", async () => {
    const videos = [{ ...hidden }];
    const win = withTracked(videos, new Date(NOW.getTime() - DAY));
    const w = sourcesFor();
    await runTikTokCollector(win.store, w.sources, {
      now: () => NOW,
      paidRead: async () => paid("7653", 1),
    });
    expect(win.state.snapshots.some((s) => s.videoId === "vid-7653")).toBe(false);

    const full = withTracked([{ ...hidden }], null);
    const f = sourcesFor();
    const result = await runTikTokCollector(full.store, f.sources, { now: () => NOW });
    expect(result.status).toBe("partial");
    expect(result.counts.errors.join("\n")).toContain("video 7653: missed by the public reads");
  });
});

describe("links are rebuilt from the video id, never taken from the row", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };

  it("reads a single and a missed video from tiktok.com by id even when the stored url points elsewhere", async () => {
    const single: SingleVideo = {
      id: "vid-s",
      externalId: "7999",
      url: "https://evil.example/steal",
    };
    const mem = memoryStore([account], [single], null);
    const missed: TrackedVideo = {
      id: "vid-m",
      externalId: "7888",
      url: "http://169.254.169.254/latest",
      uploadedAt: null,
      accountId: "acc-1",
      publicMissAt: null,
      trackingMode: "account",
    };
    mem.store.trackedVideos = async () => [
      { ...single, uploadedAt: null, accountId: null, publicMissAt: null, trackingMode: "single" },
      missed,
    ];
    mem.store.setPublicMiss = async () => {};
    const fetched: string[] = [];
    const paidUrls: string[] = [];
    const { sources, calls } = fakeSources(
      (args) => (args.includes("--flat-playlist") ? { entries: [entry("7001", 1, 5)] } : {}),
      (url) => {
        fetched.push(url);
        return profileHtml;
      },
    );
    await runTikTokCollector(mem.store, sources, {
      now: () => NOW,
      paidRead: async (url) => {
        paidUrls.push(url);
        return paid(url.split("/").pop()!, 1);
      },
    });
    const all = [...fetched, ...paidUrls, ...calls.flat()];
    expect(all.some((u) => u.includes("evil.example") || u.includes("169.254"))).toBe(false);
    expect(fetched).toContain("https://www.tiktok.com/@_/video/7999");
    expect(paidUrls).toEqual([
      "https://www.tiktok.com/@_/video/7999",
      "https://www.tiktok.com/@_/video/7888",
    ]);
  });
});

describe("the UTC day's last run reads day 30", () => {
  const at = (ageDays: number) => new Date(NOW.getTime() - ageDays * DAY).toISOString();
  const today = NOW.toISOString().slice(0, 10);
  const pageFor = (id: string, views: number) =>
    `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        "webapp.video-detail": {
          statusCode: 0,
          itemInfo: {
            itemStruct: {
              id,
              createTime: String(daysAgo(30)),
              author: { uniqueId: "charlie_creator" },
              stats: { playCount: views },
            },
          },
        },
      },
    })}</script>`;
  const due = (over: Partial<Day30Video>): Day30Video => ({
    id: "vid-8001",
    externalId: "8001",
    uploadedAt: at(30),
    paused: false,
    readToday: false,
    exactToday: false,
    ...over,
  });
  const setup = (videos: Day30Video[], page = pageFor("8001", 4_200)) => {
    const mem = memoryStore([], [], new Date(NOW.getTime() - DAY));
    const asked: string[] = [];
    mem.store.day30Due = async (day) => {
      asked.push(day);
      return videos;
    };
    const { sources } = fakeSources(
      () => ({ entries: [] }),
      (url) => (url.includes("/video/") ? page : profileHtml),
    );
    return { ...mem, asked, sources };
  };

  it("a paused account's video gets one read on its day 30 in the day's last run (Papa)", async () => {
    const { store, state, sources, asked } = setup([due({ paused: true })]);
    const result = await runTikTokCollector(store, sources, { now: () => NOW, day30Pass: true });
    expect(asked).toEqual([today]);
    expect(state.snapshots).toEqual([{ videoId: "vid-8001", views: 4_200, source: undefined }]);
    expect(result.status).toBe("ok");
  });

  it("reads the slot's day-30 videos, not the clock's, when the run crosses midnight", async () => {
    const { store, sources, asked } = setup([due({ paused: true })]);
    await runTikTokCollector(store, sources, {
      now: () => NOW,
      day30Pass: true,
      day30Day: "2026-10-27",
    });
    expect(asked).toEqual(["2026-10-27"]);
  });

  it("a paused video at 10,000 or more is read exact, the payout read", async () => {
    const { store, state, sources } = setup([due({ paused: true })], pageFor("8001", 40_500));
    await runTikTokCollector(store, sources, {
      now: () => NOW,
      day30Pass: true,
      paidRead: async () => paid("8001", 40_523),
    });
    expect(state.snapshots).toEqual([
      { videoId: "vid-8001", views: 40_523, source: "scrapecreators" },
    ]);
  });

  it("a video whose only read today is rounded gets one exact read", async () => {
    const { store, state, sources } = setup([
      due({ readToday: true }),
      due({ id: "vid-8002", externalId: "8002", readToday: true, exactToday: true }),
      due({ id: "vid-8003", externalId: "8003", paused: true, readToday: true, exactToday: true }),
    ]);
    const asked: string[] = [];
    await runTikTokCollector(store, sources, {
      now: () => NOW,
      day30Pass: true,
      paidRead: async (url) => {
        asked.push(url.split("/").pop()!);
        return paid("8001", 40_523);
      },
    });
    expect(asked).toEqual(["8001"]);
    expect(state.snapshots).toEqual([
      { videoId: "vid-8001", views: 40_523, source: "scrapecreators" },
    ]);
  });

  it("only in the day's last run, and a credit cap stops it without failing the run", async () => {
    const { store, state, sources, asked } = setup([due({ readToday: true })]);
    await runTikTokCollector(store, sources, { now: () => NOW });
    expect(asked).toEqual([]);

    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      day30Pass: true,
      paidRead: async () => {
        throw new CreditCapError("ScrapeCreators credit cap 100 reached");
      },
    });
    expect(state.snapshots).toEqual([]);
    expect(result.status).toBe("partial");
    expect(result.counts.errors.join()).toContain("credit cap");
  });
});

describe("exact reads only where they pay", () => {
  const juliet: TrackedAccount = { id: "acc-juliet", handle: "juliet", externalId: null };
  const lima: TrackedAccount = { id: "acc-lima", handle: "lima", externalId: null };
  const at = (ageDays: number) => new Date(NOW.getTime() - ageDays * DAY).toISOString();

  it("needs no exact read for an account outside a payout program, at any count or age", () => {
    expect(needsExact({ views: 5_000_000, uploadedAt: at(150) }, NOW, false)).toBe(false);
    expect(needsExact({ views: 49_800, uploadedAt: at(30) }, NOW, false)).toBe(false);
    expect(needsExact({ views: 5_000_000, uploadedAt: at(150) }, NOW, true)).toBe(true);
    expect(needsExact({ views: 49_800, uploadedAt: at(30) }, NOW, true)).toBe(true);
  });

  const run = async (payout: () => Promise<Set<string>>, accounts = [juliet, lima]) => {
    // Every account lists a 1.2M video 150 days old and a 49,800 one on day 30.
    const { sources } = fakeSources((args) => {
      const handle = args.find((a) => a.includes("tiktok.com/@"))?.split("@")[1] ?? "";
      const n = handle.startsWith("juliet") ? "1" : "2";
      return { entries: [entry(`${n}01`, 150, 1_200_000), entry(`${n}02`, 30, 49_800)] };
    });
    // A full sweep (no earlier one), so the 150-day video is read.
    const { store, state } = memoryStore(accounts, [], null);
    store.payoutAccountIds = payout;
    const asked: string[] = [];
    const result = await runTikTokCollector(store, sources, {
      now: () => NOW,
      paidRead: async (url) => {
        const id = url.split("/").pop()!;
        asked.push(id);
        return paid(id, 1);
      },
    });
    return { state, asked, result };
  };

  it("reads a program creator's videos exact and leaves the others' free public reads", async () => {
    // 170 of a full run's 175 exact reads were Juliet's, whose creator has no payout group.
    const { state, asked, result } = await run(async () => new Set([lima.id]));
    expect(asked.sort()).toEqual(["201", "202"]);
    expect(
      state.snapshots.filter((s) => s.source === "scrapecreators").map((s) => s.videoId),
    ).toEqual(["vid-201", "vid-202"]);
    expect(state.snapshots.find((s) => s.videoId === "vid-101")).toEqual({
      videoId: "vid-101",
      views: 1_200_000,
      source: undefined,
    });
    expect(result.status).toBe("ok");
  });

  it("reads every account exact when the program can not be read, and records why", async () => {
    const { asked, result } = await run(async () => {
      throw new Error("creators: timeout");
    });
    expect(asked.sort()).toEqual(["101", "102", "201", "202"]);
    expect(result.counts.errors[0]).toMatch(
      /^payout accounts \(exact reads for every account\): creators: timeout/,
    );
  });

  it("the day-30 pass reads exact only a program account's video", async () => {
    const mem = memoryStore([], [], new Date(NOW.getTime() - DAY));
    mem.store.payoutAccountIds = async () => new Set([lima.id]);
    const due = (id: string, accountId: string): Day30Video => ({
      id: `vid-${id}`,
      externalId: id,
      uploadedAt: at(30),
      accountId,
      paused: false,
      readToday: true,
      exactToday: false,
    });
    // 303: its account was not found (a missed lookup): read exact, never lost to the gate.
    mem.store.day30Due = async () => [
      due("301", juliet.id),
      due("302", lima.id),
      { ...due("303", lima.id), accountId: undefined },
    ];
    const { sources } = fakeSources(() => ({ entries: [] }));
    const asked: string[] = [];
    await runTikTokCollector(mem.store, sources, {
      now: () => NOW,
      day30Pass: true,
      paidRead: async (url) => {
        const id = url.split("/").pop()!;
        asked.push(id);
        return paid(id, 40_523);
      },
    });
    expect(asked).toEqual(["302", "303"]);
    expect(mem.state.snapshots).toEqual([
      { videoId: "vid-302", views: 40_523, source: "scrapecreators" },
      { videoId: "vid-303", views: 40_523, source: "scrapecreators" },
    ]);
  });
});

describe("deleted TikToks", () => {
  it("a paid read's 404 counts toward marking the video removed", async () => {
    const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };
    const gone: TrackedVideo = {
      id: "vid-7777",
      externalId: "7777",
      url: "u",
      uploadedAt: new Date(NOW.getTime() - 3 * DAY).toISOString(),
      accountId: "acc-1",
      publicMissAt: NOW,
    };
    const mem = memoryStore([account], [], new Date(NOW.getTime() - DAY));
    mem.store.trackedVideos = async () => [gone];
    const noted: string[] = [];
    mem.store.noteNotFound = async (id) => {
      noted.push(id);
      return noted.length >= 2;
    };
    const { sources } = fakeSources(
      (args) => (args.includes("--flat-playlist") ? { entries: [entry("7001", 1, 5)] } : {}),
      (url) => (url.includes("/video/") ? "<html>gone</html>" : profileHtml),
    );
    await runTikTokCollector(mem.store, sources, {
      now: () => NOW,
      paidRead: async () => {
        throw new ScHttpError("/v2/tiktok/video HTTP 404: not found", 404);
      },
    });
    expect(noted).toEqual(["vid-7777"]);
  });
});
