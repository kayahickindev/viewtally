/// <reference types="vitest/globals" />
/* global describe, it, expect */
import {
  FIRST_READ_PENDING,
  READ_TRACKED_CREDIT_RESERVE,
  READ_TRACKED_DAILY_CREDITS,
  READ_TRACKED_MAX_VIDEOS,
  READ_TRACKED_POLL_SECONDS,
  ReadDeadlineError,
  firstReadMissed,
  onlyTheseVideos,
  paidFetchUntil,
  pickNewTracks,
  promotions,
  readDeadline,
  readTrackedPlan,
  runCreditCap,
  scUntil,
  sourcesUntil,
  untilDeadline,
  type NewVideo,
} from "./read-tracked";
import { CreditCapError, scrapeCreatorsClient } from "./scrapecreators";
import { runInstagramCollector, type CrosspostAccount, type MetaStore } from "./meta-collector";
import type { ScClient, TikTokPaidRead } from "./scrapecreators";
import {
  runTikTokCollector,
  type CollectorSources,
  type CollectorStore,
  type RunCounts,
  type SnapshotRow,
} from "./tiktok-collector";

const NOW = new Date("2026-10-30T17:00:00Z");
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

const video = (id: string, platform: string, createdMinutesAgo: number): NewVideo => ({
  id,
  platform,
  externalId: `x${id}`,
  url: `https://example.com/${id}`,
  accountId: null,
  createdAt: minutesAgo(createdMinutesAgo),
  attemptedAt: null,
});

describe("pickNewTracks", () => {
  it("picks videos with no snapshot and no attempt, oldest first", () => {
    const due = pickNewTracks(
      [
        video("b", "tiktok", 5),
        video("a", "tiktok", 30),
        video("listed", "tiktok", 10), // the account listing read it
        { ...video("tried", "tiktok", 90), attemptedAt: minutesAgo(89) }, // it had its attempt
        video("ig", "instagram", 2),
        video("yt", "youtube", 2), // no collector
      ],
      new Set(["listed"]),
    );
    expect(due.get("tiktok")?.map((v) => v.id)).toEqual(["a", "b"]);
    expect(due.get("instagram")?.map((v) => v.id)).toEqual(["ig"]);
    expect([...due.keys()].sort()).toEqual(["instagram", "tiktok"]);
  });

  it("reads at most READ_TRACKED_MAX_VIDEOS per platform and leaves the rest to the cadence", () => {
    const many = Array.from({ length: READ_TRACKED_MAX_VIDEOS + 7 }, (_, i) =>
      video(`v${i}`, "facebook", 50 - i / 100),
    );
    expect(pickNewTracks(many, new Set()).get("facebook")).toHaveLength(READ_TRACKED_MAX_VIDEOS);
  });

  it("finds nothing when every new video has a snapshot", () => {
    expect(pickNewTracks([video("a", "tiktok", 1)], new Set(["a"])).size).toBe(0);
  });
});

describe("a read-tracked run reads only the new videos", () => {
  function baseStore() {
    const snapshots: SnapshotRow[] = [];
    const runs: Array<{ job: string; status?: string; counts?: RunCounts }> = [];
    const store: CollectorStore = {
      lastFullSweepAt: async () => null,
      startRun: async (job) => runs.push({ job }),
      heartbeat: async () => {},
      finishRun: async (id, status, counts) => {
        Object.assign(runs[id - 1], { status, counts });
      },
      // The real store's: an account with a listing, and an old single.
      trackedAccounts: async () => [{ id: "acc-1", handle: "creator", externalId: null }],
      singleVideos: async () => [
        { id: "old-single", externalId: "5000", url: "https://www.tiktok.com/@x/video/5000" },
      ],
      saveProfile: async () => {},
      saveVideos: async (_a, videos) =>
        new Map(videos.map((v) => [v.externalId, `id-${v.externalId}`])),
      saveSnapshots: async (rows) => {
        snapshots.push(...rows);
        return rows.length;
      },
    };
    return { store, snapshots, runs };
  }

  const page = (id: string, plays: number) =>
    `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        "webapp.video-detail": {
          statusCode: 0,
          itemInfo: {
            itemStruct: {
              id,
              createTime: "1793120000",
              author: { uniqueId: "x" },
              stats: { playCount: plays },
            },
          },
        },
      },
    })}</script>`;

  it("reads the new TikTok from its page: no profile, no listing, no other single", async () => {
    const fetched: string[] = [];
    const ytdlp: string[][] = [];
    const sources: CollectorSources = {
      fetchHtml: async (url) => {
        fetched.push(url);
        return url.includes("/video/7702900000000000001") ? page("7702900000000000001", 293) : "";
      },
      ytdlp: async (args) => {
        ytdlp.push(args);
        return "{}";
      },
      sleep: async () => {},
    };
    const { store, snapshots, runs } = baseStore();
    const fresh = { ...video("new-1", "tiktok", 1), externalId: "7702900000000000001" };
    const authors = new Map<string, string>();
    const result = await runTikTokCollector(onlyTheseVideos(store, [fresh], authors), sources, {
      now: () => NOW,
      plan: readTrackedPlan("tiktok"),
    });
    expect(result.job).toBe("tiktok-tracked");
    expect(result.status).toBe("ok");
    expect(snapshots.map((s) => [s.videoId, s.video.views])).toEqual([["new-1", 293]]);
    expect(fetched.every((u) => u.includes("/video/7702900000000000001"))).toBe(true);
    expect(ytdlp).toEqual([]);
    expect(runs).toHaveLength(1);
    expect(authors.get("7702900000000000001")).toBe("x"); // the page's author
  });

  it("gives a new TikTok its paid read when the public reads miss it", async () => {
    const sources: CollectorSources = {
      fetchHtml: async () => "<html>blocked</html>",
      ytdlp: async () => {
        throw new Error("blocked");
      },
      sleep: async () => {},
    };
    const { store, snapshots } = baseStore();
    const fresh = { ...video("new-2", "tiktok", 1), externalId: "7702900000000000002" };
    const tracked = onlyTheseVideos(store, [fresh]);
    tracked.setPublicMiss = async () => {};
    await runTikTokCollector(tracked, sources, {
      now: () => NOW,
      plan: readTrackedPlan("tiktok"),
      paidRead: async (): Promise<TikTokPaidRead> => ({
        video: {
          externalId: "7702900000000000002",
          handle: "deltacreator",
          url: "https://www.tiktok.com/@deltacreator/video/7702900000000000002",
          uploadedAt: "2026-10-30T16:10:00Z",
          caption: null,
          durationSeconds: null,
          sound: null,
          views: 300,
          likes: 1,
          comments: 0,
          shares: 0,
          saves: 0,
        },
        flags: [],
      }),
    });
    expect(snapshots.map((s) => [s.videoId, s.video.views, s.source])).toEqual([
      ["new-2", 300, "scrapecreators"],
    ]);
  });

  it("never starts a paid request after the deadline, though one in flight gets the grace", async () => {
    // A 5xx retry that wakes just after the deadline must not reach ScrapeCreators.
    const sent: string[] = [];
    const ok: typeof fetch = async (input) => {
      sent.push(String(input));
      return new Response("{}");
    };
    const deadline = new Date(Date.now() - 1);
    await expect(paidFetchUntil(ok, deadline)("https://x/late")).rejects.toBeInstanceOf(
      ReadDeadlineError,
    );
    expect(sent).toEqual([]);
    await expect(
      paidFetchUntil(ok, new Date(Date.now() + 60_000))("https://x/on-time"),
    ).resolves.toBeInstanceOf(Response);
    expect(sent).toEqual(["https://x/on-time"]);
  });

  it("records a paid read cut at the deadline as the credit cap, not a timeout", async () => {
    // A ScrapeCreators call that hangs until it is aborted.
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    const deadline = new Date(Date.now() + 40);
    // The fetch is set up after the cut armed its timer, so its clock reads a
    // few ms later: a timeout of exactly the time left fired before the cut.
    const later = () => new Date(Date.now() + 5);
    const sc = scUntil(
      scrapeCreatorsClient({
        key: "k",
        maxCredits: 10,
        fetch: paidFetchUntil(hanging, deadline, later),
      }),
      deadline,
    );
    await expect(sc.get("/v1/instagram/post", { url: "u" })).rejects.toBeInstanceOf(CreditCapError);

    const { store } = baseStore();
    const meta: CollectorStore & MetaStore = {
      ...store,
      crosspostAccounts: async () => [],
      setCrosspostProfile: async () => {},
      crosspostState: async () => new Map(),
      setVideoCrosspost: async () => {},
    };
    const fresh = { ...video("new-ig", "instagram", 1), externalId: "DQnew" };
    const run = await runInstagramCollector(
      onlyTheseVideos(meta, [fresh], new Map()),
      scUntil(
        scrapeCreatorsClient({
          key: "k",
          maxCredits: 10,
          fetch: paidFetchUntil(hanging, new Date(Date.now() + 40), later),
        }),
        new Date(Date.now() + 40),
      ),
      { now: () => NOW, plan: readTrackedPlan("instagram"), readProfiles: false },
    );
    expect(run.status).toBe("partial");
    expect(run.counts.errors.join(" ")).not.toMatch(/timeout|aborted/i);
  });

  it("reads a new Instagram reel with one post read, under its owner's views basis", async () => {
    const calls: string[] = [];
    const sc: ScClient = {
      creditsUsed: () => calls.length,
      async get(route, params) {
        calls.push(`${route} ${params.url ?? params.handle ?? ""}`);
        if (route !== "/v1/instagram/post") throw new Error(`${route} HTTP 404`);
        return {
          data: {
            xdt_shortcode_media: {
              shortcode: "DQnew",
              video_play_count: 812,
              taken_at_timestamp: 1793120000,
              video_duration: 20,
              owner: { username: "deltacreator" },
            },
          },
        };
      },
    };
    const owner: CrosspostAccount = {
      id: "acc-d",
      handle: "deltacreator",
      profileId: null,
      profileUrl: null,
      checkedAt: NOW,
      viewsBasis: "instagram_only",
    };
    const { store, snapshots } = baseStore();
    const meta: CollectorStore & MetaStore = {
      ...store,
      crosspostAccounts: async () => [owner],
      setCrosspostProfile: async () => {},
      crosspostState: async () => new Map(),
      setVideoCrosspost: async () => {},
    };
    // Track gives an Instagram link no account: /reel/<code> names no handle.
    const fresh = { ...video("new-ig", "instagram", 1), externalId: "DQnew" };
    const authors = new Map<string, string>();
    const result = await runInstagramCollector(onlyTheseVideos(meta, [fresh], authors), sc, {
      now: () => NOW,
      plan: readTrackedPlan("instagram"),
      readProfiles: false,
    });
    expect(result.job).toBe("instagram-tracked");
    expect(calls).toEqual(["/v1/instagram/post https://www.instagram.com/reel/DQnew"]);
    expect(snapshots.map((s) => s.videoId)).toEqual(["new-ig"]);
    // The read names its author, so the reel is filed under the account.
    expect(authors.get("DQnew")).toBe("deltacreator");
    expect(
      promotions("instagram", [fresh], authors, [
        { id: "acc-d", platform: "instagram", handle: "DeltaCreator" },
      ]).promote,
    ).toEqual([{ videoId: "new-ig", accountId: "acc-d" }]);
  });
});

describe("a run's time", () => {
  it("stops reading 5 minutes after it starts, whenever the next collect is", () => {
    const start = new Date("2026-10-30T14:19:00-04:00"); // a minute before the 14:20 collect
    expect(readDeadline(start).getTime() - start.getTime()).toBe(5 * 60_000);
  });

  it("cuts a public read that hangs past the deadline, and refuses new ones", async () => {
    const hang: CollectorSources = {
      fetchHtml: () => new Promise(() => {}),
      ytdlp: async () => "{}",
      sleep: async () => {},
    };
    const soon = new Date(Date.now() + 30);
    await expect(sourcesUntil(hang, soon).fetchHtml("u")).rejects.toBeInstanceOf(ReadDeadlineError);
    await expect(sourcesUntil(hang, soon).ytdlp([])).rejects.toBeInstanceOf(ReadDeadlineError);
  });

  it("refuses a new read after a cut even when the clock still reads a millisecond short (117 CI)", async () => {
    // CI saw the timer fire a millisecond before Date.now() reached the deadline:
    // the hanging read was cut, then the next call found 1 ms left and ran.
    const deadline = new Date(1_000_000);
    const short = () => new Date(deadline.getTime() - 1);
    const hang = () => new Promise<string>(() => {});
    // The cut rides the timer, not the wall clock: it lands though now() never reaches the deadline.
    await expect(untilDeadline(deadline, short, hang)).rejects.toBeInstanceOf(ReadDeadlineError);
    await expect(untilDeadline(deadline, short, async () => "{}")).rejects.toBeInstanceOf(
      ReadDeadlineError,
    );
    // Another run's deadline is its own.
    const next = new Date(deadline.getTime());
    await expect(untilDeadline(next, short, async () => "{}")).resolves.toBe("{}");
  });

  it("turns a ScrapeCreators call past the deadline into a credit cap, so the run keeps what it saved", async () => {
    let calls = 0;
    const sc: ScClient = {
      creditsUsed: () => calls,
      get: async () => {
        calls += 1;
        return {};
      },
    };
    const past = new Date(Date.now() - 1);
    await expect(scUntil(sc, past).get("/v1/instagram/post", {})).rejects.toBeInstanceOf(
      CreditCapError,
    );
    expect(calls).toBe(0);
    await expect(
      scUntil(sc, new Date(Date.now() + 60_000)).get("/v1/instagram/post", {}),
    ).resolves.toEqual({});
  });
});

describe("filing a read video under its account", () => {
  const accounts = [
    { id: "acc-d", platform: "tiktok", handle: "deltacreator" },
    { id: "acc-l", platform: "tiktok", handle: "lima.creator" },
    { id: "acc-f", platform: "facebook", handle: "limacreator" },
  ];
  const v = (id: string, platform: string, accountId: string | null): NewVideo => ({
    ...video(id, platform, 1),
    externalId: `e${id}`,
    accountId,
  });

  it("files a video whose read author is an active account, pasted under that handle or none", () => {
    const authors = new Map([
      ["e1", "DeltaCreator"],
      ["e2", "deltacreator"],
    ]);
    expect(
      promotions("tiktok", [v("1", "tiktok", "acc-d"), v("2", "tiktok", null)], authors, accounts),
    ).toEqual({
      promote: [
        { videoId: "1", accountId: "acc-d" },
        { videoId: "2", accountId: "acc-d" },
      ],
      mismatched: [],
    });
  });

  it("never trusts the pasted handle: another author stays a single, and is reported", () => {
    // Pasted as Lima's link, read as Delta's video.
    const r = promotions(
      "tiktok",
      [v("3", "tiktok", "acc-l")],
      new Map([["e3", "deltacreator"]]),
      accounts,
    );
    expect(r.promote).toEqual([]);
    expect(r.mismatched).toEqual(["e3: pasted under another account, read as @deltacreator"]);
  });

  it("leaves unread videos, authors we do not track (or paused), and Facebook as singles", () => {
    const tt = [v("4", "tiktok", "acc-d"), v("5", "tiktok", null)];
    expect(
      promotions("tiktok", tt, new Map([["e5", "charlie_creator"]]), accounts).promote,
    ).toEqual([]);
    expect(
      promotions(
        "facebook",
        [v("6", "facebook", "acc-f")],
        new Map([["e6", "limacreator"]]),
        accounts,
      ).promote,
    ).toEqual([]);
  });
});

describe("credits and the one attempt", () => {
  it("keeps the collectors' reserve and its own daily cap", () => {
    const budget = 2_500;
    expect(runCreditCap({ all: 0, tracked: 0, dailyBudget: budget })).toBe(120);
    // 1,555 spent by the collectors leaves 945, all of it reserve: no paid reads.
    expect(runCreditCap({ all: 1_555, tracked: 0, dailyBudget: budget })).toBe(0);
    expect(
      runCreditCap({
        all: budget - READ_TRACKED_CREDIT_RESERVE - 40,
        tracked: 0,
        dailyBudget: budget,
      }),
    ).toBe(40);
    expect(
      runCreditCap({ all: 500, tracked: READ_TRACKED_DAILY_CREDITS - 10, dailyBudget: budget }),
    ).toBe(10);
    expect(
      runCreditCap({ all: 500, tracked: READ_TRACKED_DAILY_CREDITS + 5, dailyBudget: budget }),
    ).toBe(0);
  });

  it("gives each link one attempt however often the job looks", () => {
    // The job looks every few seconds; a link whose read failed is never picked again.
    expect(READ_TRACKED_POLL_SECONDS).toBeLessThanOrEqual(5);
    const failing = video("bad", "tiktok", 1);
    let attempts = 0;
    let attemptedAt: string | null = null;
    for (let look = 0; look < 100; look++) {
      const due = pickNewTracks([{ ...failing, attemptedAt }], new Set());
      if (!due.size) continue;
      attempts += 1;
      attemptedAt = NOW.toISOString(); // the claim, which a miss keeps
    }
    expect(attempts).toBe(1);
  });

  it("records a miss with the read's own error, and the claim reason is never a miss reason", () => {
    const reason = firstReadMissed(
      ["video x12: other", "video x123 paid read: HTTP 404", "video x9: other"],
      "x123",
    );
    expect(reason).toContain("HTTP 404");
    expect(reason).not.toContain("x9");
    expect(reason).not.toBe(FIRST_READ_PENDING);
    expect(firstReadMissed([], "x1")).toMatch(/^read-tracked: first read missed; /);
    expect(firstReadMissed(["video x1: " + "e".repeat(900)], "x1").length).toBeLessThanOrEqual(500);
  });
});
