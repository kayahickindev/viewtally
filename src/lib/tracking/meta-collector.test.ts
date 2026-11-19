/// <reference types="vitest/globals" />
/* global describe, it, expect */
import {
  FB_FULL_JOB,
  FB_WINDOW_JOB,
  IG_CATCHUP_JOB,
  facebookListsToEnd,
  lastFacebookListing,
  IG_FULL_JOB,
  IG_WINDOW_JOB,
  runFacebookCollector,
  runInstagramCollector,
  type CrosspostAccount,
} from "./meta-collector";
import { ScHttpError } from "./scrapecreators";
import { pickLastReads, stoppedByCredits } from "./run-planning";
import type { SingleVideo, SnapshotRow, TrackedAccount, TrackedVideo } from "./tiktok-collector";
import { fakeSc, memoryStore, type Handler } from "./__fixtures__/collector-fakes";

const NOW = new Date("2026-10-28T12:00:00Z");
const DAY = 86_400_000;
const at = (daysAgo: number, plusSeconds = 0) =>
  new Date(NOW.getTime() - daysAgo * DAY + plusSeconds * 1000);
const secs = (d: Date) => Math.floor(d.getTime() / 1000);

const igItem = (code: string, uploaded: Date, views: number, duration = 30) => ({
  code,
  product_type: "clips",
  taken_at: secs(uploaded),
  like_count: 10,
  comment_count: 2,
  play_count: views,
  ig_play_count: views,
  video_duration: duration,
  user: { username: "creator" },
});

const igProfile = (handle: string, name: string) => ({
  data: {
    user: {
      id: `id-${handle}`,
      username: handle,
      full_name: name,
      edge_followed_by: { count: 100 },
      edge_follow: { count: 1 },
      edge_owner_to_timeline_media: { count: 3 },
    },
  },
});

const fbReel = (id: string, created: Date, durationS: number, badge = 5000) => ({
  video_id: id,
  url: `https://www.facebook.com/reel/${id}`,
  creation_time: created.toISOString(),
  play_time_in_ms: Math.round(durationS * 1000),
  view_count: badge,
});

const fbPost = (views: number) => ({
  view_count: views,
  like_count: 5,
  comment_count: 1,
  share_count: 2,
  creation_time: NOW.toISOString(),
  video: { length_in_second: 30 },
});

const opts = { now: () => NOW };

describe("runInstagramCollector", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };

  it("reads newest first to 35 days back; a new account with no Facebook page becomes Instagram-only and counts its views", async () => {
    const pages = [
      {
        items: [igItem("A", at(1), 100), igItem("B", at(20), 200)],
        more_available: true,
        next_max_id: "n1",
      },
      {
        items: [igItem("C", at(34), 300), igItem("D", at(40), 400)],
        more_available: true,
        next_max_id: "n2",
      },
      { items: [igItem("E", at(60), 500)], more_available: false },
    ];
    const { sc, calls } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator Name"),
      "/v2/instagram/user/posts": (p) =>
        pages[p.next_max_id === "n1" ? 1 : p.next_max_id === "n2" ? 2 : 0],
      "/v1/facebook/adLibrary/search/companies": () => ({ searchResults: [] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: null,
          viewsBasis: "unverified" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);

    expect(result.job).toBe(IG_WINDOW_JOB);
    expect(result.status).toBe("ok");
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["A", "B", "C"]);
    // The search answered "no page" before the reads were saved: the account is
    // Instagram alone, so its reads carry Instagram's own count as views.
    expect(state.snapshots[0].video).toMatchObject({
      views: 100,
      likes: 10,
      viewsIgOnly: 100,
      likesIgOnly: 10,
    });
    // Stopped after the page that crossed the cutoff; the third page was never paid for.
    expect(calls.filter((c) => c.route === "/v2/instagram/user/posts")).toHaveLength(2);
    // No linked Facebook page: searched by handle and display name, then recorded as checked.
    expect(calls.filter((c) => c.route.includes("adLibrary")).map((c) => c.params.query)).toEqual([
      "creator",
      "Creator Name",
    ]);
    expect(state.owners[0].checkedAt).toEqual(NOW);
    expect(state.owners[0].viewsBasis).toBe("instagram_only");
    expect(result.counts.creditsUsed).toBe(5);
  });

  it("a Graph-verified account (combined, no profile) keeps views null and is never searched for a page", async () => {
    const { sc, calls } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator Name"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("A", at(1), 100)],
        more_available: false,
      }),
      "/v1/facebook/adLibrary/search/companies": () => ({ searchResults: [] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: null,
          viewsBasis: "combined" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(result.counts.errors).toEqual([]);
    expect(calls.filter((c) => c.route.includes("adLibrary"))).toEqual([]);
    expect(state.owners[0].checkedAt).toBeNull();
    expect(state.snapshots[0].video).toMatchObject({ views: null, viewsIgOnly: 100 });
  });

  it("runs the plan collect.ts gives it: a young run keeps its job and window and skips the profile", async () => {
    const { sc, calls } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator Name"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("A", at(1), 100), igItem("B", at(9), 200)],
        more_available: true,
        next_max_id: "n1",
      }),
    });
    const { store, state } = memoryStore({ accounts: [account], lastFull: null });
    const result = await runInstagramCollector(store, sc, {
      now: () => NOW,
      plan: { job: "instagram-young", windowDays: 7 },
      readProfiles: false,
    });
    expect(result.job).toBe("instagram-young");
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["A"]);
    expect(calls.map((c) => c.route)).toEqual(["/v2/instagram/user/posts"]);
  });

  it("does the whole profile on the weekly sweep", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "creator"),
      "/v2/instagram/user/posts": (p) =>
        p.next_max_id
          ? { items: [igItem("Old", at(300), 9)], more_available: false }
          : { items: [igItem("New", at(1), 1)], more_available: true, next_max_id: "n" },
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: NOW,
          viewsBasis: "instagram_only" as const,
        },
      ],
      lastFull: at(8),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(result.job).toBe(IG_FULL_JOB);
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["New", "Old"]);
  });

  it("pairs a cross-posted reel, stores Instagram plus Facebook, and settles the rest", async () => {
    const igUpload = at(2);
    const { sc, calls } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("X", igUpload, 1000, 45.5), igItem("Solo", at(3), 50, 20)],
        more_available: false,
      }),
      "/v1/facebook/adLibrary/search/companies": () => ({
        searchResults: [{ page_id: "page-1", ig_username: "Creator" }],
      }),
      "/v1/facebook/profile": () => ({ id: "fb-1", name: "Creator", followerCount: 10 }),
      "/v1/facebook/profile/reels": () => ({
        reels: [
          fbReel("fb-new", at(0.5), 10),
          fbReel("fb-x", new Date(igUpload.getTime() + 2000), 45.5),
          fbReel("fb-before-solo", at(3, -100), 20),
          fbReel("fb-old", at(4), 12),
        ],
      }),
      "/v1/facebook/post": (p) => {
        expect(p.url).toBe("https://www.facebook.com/reel/fb-x");
        return fbPost(4000);
      },
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: null,
          viewsBasis: "unverified" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);

    expect(result.status).toBe("ok");
    const x = state.snapshots.find((s) => s.video.externalId === "X")!.video;
    expect(x).toMatchObject({
      views: 5000,
      viewsIgOnly: 1000,
      likes: 15,
      likesIgOnly: 10,
      comments: 3,
    });
    // A found profile makes the account combined: a settled reel with no
    // Facebook pair counts Instagram alone.
    const solo = state.snapshots.find((s) => s.video.externalId === "Solo")!.video;
    expect(solo).toMatchObject({ views: 50, viewsIgOnly: 50 });
    expect(state.owners[0].profileId).toBe("fb-1");
    expect(state.owners[0].viewsBasis).toBe("combined");
    expect(state.crosspost.get("vid-X")).toEqual({
      fbId: "fb-x",
      checkedAt: NOW,
    });
    // A Facebook copy uploaded before the Instagram reel is a separate upload: settled as no pair.
    expect(state.crosspost.get("vid-Solo")).toEqual({
      fbId: null,
      checkedAt: NOW,
    });

    // Next run: no listing for settled reels, one detail call for the pair.
    calls.length = 0;
    await runInstagramCollector(store, sc, opts);
    expect(calls.map((c) => c.route).filter((r) => r.startsWith("/v1/facebook"))).toEqual([
      "/v1/facebook/post",
    ]);
  });

  it("on a confirmed combined account, counts a settled unpaired reel as Instagram alone", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Solo", at(3), 50, 20)],
        more_available: false,
      }),
      "/v1/facebook/profile/reels": () => ({ reels: [fbReel("fb-new", at(0.5), 10)] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    expect(state.snapshots[0].video).toMatchObject({ views: 50, viewsIgOnly: 50 });
  });

  it("never settles a reel without a length (it cannot be matched)", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [{ ...igItem("NoLen", at(3), 50), video_duration: null }],
        more_available: false,
      }),
      "/v1/facebook/profile/reels": () => ({ reels: [fbReel("fb-new", at(0.5), 10)] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    expect(state.crosspost.has("vid-NoLen")).toBe(false);
    expect(state.snapshots[0].video).toMatchObject({ views: null, viewsIgOnly: 50 });
  });

  it("leaves a reel unsettled while Facebook has nothing newer than it", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Fresh", at(0.01), 5)],
        more_available: false,
      }),
      "/v1/facebook/profile/reels": () => ({ reels: [fbReel("fb-old", at(2), 9)] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    expect(state.crosspost.has("vid-Fresh")).toBe(false);
    // The Facebook part may still appear: no combined count yet.
    expect(state.snapshots[0].video).toMatchObject({ views: null, viewsIgOnly: 5 });
  });

  it("settles a reel in the run that first reads it once the listing is an hour past it", async () => {
    // Lima's CReel000009: Facebook had nothing newer for a day, so the reel
    // stayed unsettled and read 0. A listing read an hour after the reel shows
    // any Meta cross-post, which comes within two minutes.
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Hour", at(0.1), 1798)],
        more_available: false,
      }),
      "/v1/facebook/profile/reels": () => ({ reels: [fbReel("fb-old", at(2), 9)] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    expect(state.crosspost.get("vid-Hour")).toEqual({ fbId: null, checkedAt: NOW });
    expect(state.snapshots[0].video).toMatchObject({ views: 1798, viewsIgOnly: 1798 });
  });

  it("never settles on an empty Facebook listing, however late", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Hour", at(0.1), 1798)],
        more_available: false,
      }),
      "/v1/facebook/profile/reels": () => ({ reels: [] }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    expect(state.crosspost.has("vid-Hour")).toBe(false);
  });

  it("drops a paired reel whose Facebook read fails rather than store Instagram-only as combined", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({ items: [igItem("X", at(2), 5)], more_available: false }),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      crosspost: { "vid-X": { fbId: "fb-x", checkedAt: NOW } },
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(state.snapshots).toHaveLength(0);
    expect(result.status).toBe("partial");
    expect(result.counts.errors[0]).toContain("facebook reel fb-x for X");
  });

  it("reads single reels inside the window, all of them on the weekly sweep", async () => {
    const singles: SingleVideo[] = [
      {
        id: "s1",
        externalId: "S1",
        url: "https://evil.example/S1",
        uploadedAt: at(3).toISOString(),
        accountId: "papa",
      },
      {
        id: "s2",
        externalId: "S2",
        url: "https://www.instagram.com/reel/S2",
        uploadedAt: at(90).toISOString(),
        accountId: "papa",
      },
    ];
    const post = (p: Record<string, string | null | undefined>) => ({
      data: {
        xdt_shortcode_media: {
          shortcode: String(p.url).split("/").pop(),
          video_play_count: 7,
          taken_at_timestamp: secs(at(3)),
          video_duration: 10,
          owner: { username: "papa" },
        },
      },
    });
    const owners = () => [
      {
        id: "papa",
        handle: "papa",
        profileId: null,
        profileUrl: null,
        checkedAt: NOW,
        viewsBasis: "instagram_only" as const,
      },
    ];

    const w = fakeSc({ "/v1/instagram/post": post });
    const win = memoryStore({ accounts: [], singles, owners: owners(), lastFull: at(1) });
    await runInstagramCollector(win.store, w.sc, opts);
    expect(win.state.snapshots.map((s) => s.videoId)).toEqual(["s1"]);
    // The stored url is member-editable; the read goes to the reel built from its code.
    expect(w.calls.map((c) => c.params.url)).toEqual(["https://www.instagram.com/reel/S1"]);

    const f = fakeSc({ "/v1/instagram/post": post });
    const full = memoryStore({ accounts: [], singles, owners: owners(), lastFull: null });
    const result = await runInstagramCollector(full.store, f.sc, opts);
    expect(result.job).toBe(IG_FULL_JOB);
    expect(full.state.snapshots.map((s) => s.videoId)).toEqual(["s1", "s2"]);
  });

  it("stops paid reads at the credit cap and keeps what it saved", async () => {
    const two: TrackedAccount[] = [account, { id: "acc-2", handle: "second", externalId: null }];
    const { sc } = fakeSc(
      {
        "/v1/instagram/profile": (p) => igProfile(String(p.handle), "x"),
        "/v2/instagram/user/posts": () => ({
          items: [igItem("A", at(1), 1)],
          more_available: false,
        }),
      },
      3,
    );
    const { store, state } = memoryStore({
      accounts: two,
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: NOW,
          viewsBasis: "instagram_only" as const,
        },
        {
          id: "acc-2",
          handle: "second",
          profileId: null,
          profileUrl: null,
          checkedAt: NOW,
          viewsBasis: "instagram_only" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(result.status).toBe("partial");
    expect(state.snapshots).toHaveLength(1);
    expect(result.counts.errors.at(-1)).toContain("credit cap");
    expect(state.runs[0].counts?.creditsUsed).toBe(3);
  });
});

describe("Instagram listings that fail part way", () => {
  const mike: TrackedAccount = { id: "acc-m", handle: "mike", externalId: null };
  const kilo: TrackedAccount = { id: "acc-k", handle: "kilo", externalId: null };
  const owner = (id: string, handle: string): CrosspostAccount => ({
    id,
    handle,
    profileId: null,
    profileUrl: null,
    checkedAt: NOW,
    viewsBasis: "instagram_only",
  });
  // Three pages per handle; page "p1" answers 503 `failures` times.
  function listing(failures: Record<string, number>) {
    const left = { ...failures };
    return (p: Record<string, string | null | undefined>) => {
      const h = String(p.handle);
      const page = p.next_max_id ?? "p0";
      const key = `${h}:${page}`;
      if ((left[key] ?? 0) > 0) {
        left[key] -= 1;
        throw new Error(
          "/v2/instagram/user/posts HTTP 503: Instagram did not return complete post dates. Please retry",
        );
      }
      const n = Number(page.slice(1));
      return {
        items: [igItem(`${h}${n}`, at(100 + n), 10 + n)],
        more_available: n < 2,
        next_max_id: n < 2 ? `p${n + 1}` : undefined,
      };
    };
  }
  const waits: number[] = [];
  const quick = {
    now: () => NOW,
    plan: { job: IG_FULL_JOB, windowDays: null },
    readProfiles: false,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };

  it("retries a failed page after a wait and reads the whole listing", async () => {
    waits.length = 0;
    const { sc } = fakeSc({ "/v2/instagram/user/posts": listing({ "mike:p1": 2 }) });
    const { store, state } = memoryStore({ accounts: [mike], owners: [owner("acc-m", "mike")] });
    const result = await runInstagramCollector(store, sc, quick);
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["mike0", "mike1", "mike2"]);
    expect(waits).toEqual([20_000, 60_000]);
    expect(result.status).toBe("ok");
    expect(result.counts.errors).toEqual([]);
  });

  it("keeps the pages read before a page that keeps failing, and resumes it after the other accounts", async () => {
    // Fails on all three tries in the account's turn, then answers on the resume.
    const { sc, calls } = fakeSc({ "/v2/instagram/user/posts": listing({ "mike:p1": 3 }) });
    const { store, state } = memoryStore({
      accounts: [mike, kilo],
      owners: [owner("acc-m", "mike"), owner("acc-k", "kilo")],
    });
    const result = await runInstagramCollector(store, sc, quick);
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual([
      "mike0",
      "kilo0",
      "kilo1",
      "kilo2",
      "mike1",
      "mike2",
    ]);
    // The resume starts at the failed page, not the top.
    const mattPages = calls
      .filter((c) => c.params.handle === "mike")
      .map((c) => c.params.next_max_id ?? "p0");
    expect(mattPages).toEqual(["p0", "p1", "p1", "p1", "p1", "p2"]);
    // Recovered in the run: a note, not a missed listing.
    expect(result.counts.errors).toHaveLength(1);
    expect(result.counts.errors[0]).toMatch(
      /^@mike listing recovered later in the run \(stopped after 1 pages, 1 reels kept/,
    );
    expect(result.status).toBe("partial");
  });

  it("records a listing that still fails after the resume as missed, with the reels it kept", async () => {
    const { sc } = fakeSc({ "/v2/instagram/user/posts": listing({ "mike:p1": 99 }) });
    const { store, state } = memoryStore({ accounts: [mike], owners: [owner("acc-m", "mike")] });
    const result = await runInstagramCollector(store, sc, quick);
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["mike0"]);
    expect(result.counts.errors[0]).toMatch(
      /^@mike listing: stopped after 1 pages, 1 reels kept: \/v2\/instagram\/user\/posts HTTP 503/,
    );
    expect(result.counts.errors[1]).toMatch(/^@mike listing retry: /);
    expect(result.status).toBe("partial");
  });

  it("counts an account whose listing never answered as failed", async () => {
    const { sc } = fakeSc({ "/v2/instagram/user/posts": listing({ "mike:p0": 99 }) });
    const { store } = memoryStore({ accounts: [mike], owners: [owner("acc-m", "mike")] });
    const result = await runInstagramCollector(store, sc, quick);
    expect(result.status).toBe("failed");
    expect(result.counts.errors[0]).toMatch(
      /^@mike listing: \/v2\/instagram\/user\/posts HTTP 503/,
    );
  });

  it("a catch-up reads only its accounts' listings: no profiles, no singles", async () => {
    const { sc, calls } = fakeSc({
      "/v2/instagram/user/posts": listing({}),
      "/v1/instagram/profile": () => igProfile("x", "x"),
      "/v1/instagram/post": () => ({}),
    });
    const { store, state } = memoryStore({
      accounts: [mike, kilo],
      owners: [owner("acc-m", "mike"), owner("acc-k", "kilo")],
      singles: [
        { id: "s1", externalId: "S1", url: "u", uploadedAt: at(1).toISOString(), accountId: null },
      ],
    });
    const result = await runInstagramCollector(store, sc, {
      ...quick,
      readProfiles: true,
      plan: { job: IG_CATCHUP_JOB, windowDays: null },
      onlyHandles: ["Mike"],
    });
    expect(result.job).toBe(IG_CATCHUP_JOB);
    expect(new Set(calls.map((c) => c.route))).toEqual(new Set(["/v2/instagram/user/posts"]));
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["mike0", "mike1", "mike2"]);
  });

  it("a credit cap mid-listing still ends the run", async () => {
    const { sc } = fakeSc({ "/v2/instagram/user/posts": listing({}) }, 1);
    const { store } = memoryStore({ accounts: [mike], owners: [owner("acc-m", "mike")] });
    const result = await runInstagramCollector(store, sc, quick);
    expect(result.status).toBe("partial");
    expect(result.counts.errors.at(-1)).toMatch(/^run: credit cap/);
  });
});

describe("Instagram reads without a play count", () => {
  it("re-reads a listed reel without a play count from its own page", async () => {
    const { sc, calls } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator Name"),
      "/v2/instagram/user/posts": () => ({
        items: [{ ...igItem("Old", at(2), 0), play_count: null, ig_play_count: null }],
        more_available: false,
      }),
      "/v1/instagram/post": () => ({
        data: {
          xdt_shortcode_media: {
            shortcode: "Old",
            video_play_count: 4321,
            taken_at_timestamp: secs(at(2)),
            owner: { username: "creator" },
          },
        },
      }),
    });
    const { store, state } = memoryStore({
      accounts: [{ id: "acc-1", handle: "creator", externalId: null }],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: NOW,
          viewsBasis: "instagram_only" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(calls.map((c) => c.route)).toContain("/v1/instagram/post");
    expect(state.snapshots[0].video).toMatchObject({
      externalId: "Old",
      views: 4321,
      viewsIgOnly: 4321,
    });
    expect(result.status).toBe("ok");
  });

  it("skips the reel and records it instead of storing a null count", async () => {
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator Name"),
      "/v2/instagram/user/posts": () => ({
        items: [
          igItem("Ok", at(1), 10),
          { ...igItem("Blank", at(2), 0), play_count: null, ig_play_count: null },
        ],
        more_available: false,
      }),
    });
    const { store, state } = memoryStore({
      accounts: [{ id: "acc-1", handle: "creator", externalId: null }],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: NOW,
          viewsBasis: "instagram_only" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(state.snapshots.map((s) => s.video.externalId)).toEqual(["Ok"]);
    expect(result.counts.errors).toEqual([
      "reel Blank re-read: /v1/instagram/post HTTP 404: no route",
      "reel Blank: no play count",
    ]);
  });
});

describe("runFacebookCollector", () => {
  const lima: TrackedAccount = { id: "fb-acc", handle: "limacreator", externalId: "615" };

  it("lists to 35 days back and stores the exact counts from the detail call", async () => {
    const { sc, calls } = fakeSc({
      "/v1/facebook/profile": (p) => {
        expect(p.url).toBe("https://www.facebook.com/profile.php?id=615");
        return { id: "615", name: "Lima", followerCount: 7594 };
      },
      "/v1/facebook/profile/reels": (p) =>
        p.cursor
          ? { reels: [fbReel("r3", at(40), 9, 1300)], cursor: "c2", next_page_id: "p3" }
          : {
              reels: [fbReel("r1", at(1), 9, 1300), fbReel("r2", at(30), 9, 999)],
              cursor: "c",
              next_page_id: "p",
            },
      "/v1/facebook/post": (p) => fbPost(p.url!.endsWith("r1") ? 1335 : 999),
    });
    const { store, state } = memoryStore({ accounts: [lima], lastFull: at(1) });
    const result = await runFacebookCollector(store, sc, opts);

    expect(result.job).toBe(FB_WINDOW_JOB);
    expect(result.status).toBe("ok");
    expect(state.snapshots.map((s) => [s.video.externalId, s.video.views, s.video.likes])).toEqual([
      ["r1", 1335, 5],
      ["r2", 999, 5],
    ]);
    expect(calls.filter((c) => c.route === "/v1/facebook/profile/reels")).toHaveLength(2);
    expect(result.counts.creditsUsed).toBe(5);
  });

  it("skips a reel whose detail call fails instead of storing the rounded badge", async () => {
    const { sc } = fakeSc({
      "/v1/facebook/profile": () => ({ id: "615" }),
      "/v1/facebook/profile/reels": () => ({ reels: [fbReel("r1", at(1), 9, 1300)] }),
    });
    const { store, state } = memoryStore({ accounts: [lima], lastFull: null });
    const result = await runFacebookCollector(store, sc, opts);
    expect(result.job).toBe(FB_FULL_JOB);
    expect(result.status).toBe("partial");
    expect(state.snapshots).toHaveLength(0);
    expect(state.videos.has("r1")).toBe(true);
  });
});

describe("deleted videos", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };
  const owners = (): CrosspostAccount[] => [
    {
      id: "acc-1",
      handle: "creator",
      profileId: null,
      profileUrl: null,
      checkedAt: NOW,
      viewsBasis: "instagram_only",
    },
  ];
  const tracked = (
    id: string,
    code: string,
    daysAgo: number,
    mode: "account" | "single" = "account",
  ): TrackedVideo => ({
    id,
    externalId: code,
    url: `https://www.instagram.com/reel/${code}`,
    uploadedAt: at(daysAgo).toISOString(),
    accountId: "acc-1",
    publicMissAt: null,
    trackingMode: mode,
  });
  const notFound = () => {
    throw new ScHttpError("/v1/instagram/post HTTP 404: Post not found", 404);
  };
  const post = (code: string, views: number) => ({
    data: {
      xdt_shortcode_media: {
        shortcode: code,
        video_play_count: views,
        taken_at_timestamp: secs(at(3)),
        video_duration: 10,
        owner: { username: "creator" },
      },
    },
  });

  it("two consecutive 404s from the post read set is_removed and stop its reads (CReel000006)", async () => {
    const postCalls: string[] = [];
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Live", at(1), 9)],
        more_available: false,
      }),
      "/v1/instagram/post": (p) => {
        postCalls.push(String(p.url));
        return notFound();
      },
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: at(1),
      tracked: [tracked("vid-Gone", "CReel000006", 3), tracked("vid-Live", "Live", 1)],
    });
    const first = await runInstagramCollector(store, sc, opts);
    // A 404 alone can be a blip (a read can answer 404 once, then 200): not an error, not removed.
    expect(first.status).toBe("ok");
    expect(state.removed.has("vid-Gone")).toBe(false);
    await runInstagramCollector(store, sc, opts);
    expect(state.removed.has("vid-Gone")).toBe(true);
    expect(postCalls).toEqual([
      "https://www.instagram.com/reel/CReel000006",
      "https://www.instagram.com/reel/CReel000006",
    ]);
    await runInstagramCollector(store, sc, opts);
    expect(postCalls).toHaveLength(2);
    expect(state.snapshots.map((s) => s.videoId)).toEqual(["vid-Live", "vid-Live", "vid-Live"]);
  });

  it("probes unlisted reels of every age on a full run (a reel restricted late never lists again)", async () => {
    const postCalls: string[] = [];
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({ items: [], more_available: false }),
      "/v1/instagram/post": (p) => {
        postCalls.push(String(p.url));
        return notFound();
      },
    });
    const { store } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: null,
      tracked: [tracked("vid-Old", "Old", 60), tracked("vid-New", "New", 10)],
    });
    await runInstagramCollector(store, sc, opts);
    expect(postCalls.sort()).toEqual([
      "https://www.instagram.com/reel/New",
      "https://www.instagram.com/reel/Old",
    ]);
  });

  it("a read between two 404s resets the count; an unlisted reel that answers is read", async () => {
    let answer = false;
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({ items: [], more_available: false }),
      "/v1/instagram/post": () => (answer ? post("Flaky", 4337) : notFound()),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: at(1),
      tracked: [tracked("vid-Flaky", "Flaky", 3)],
    });
    await runInstagramCollector(store, sc, opts);
    answer = true;
    await runInstagramCollector(store, sc, opts);
    expect(state.snapshots.map((s) => s.video.views)).toEqual([4337]);
    answer = false;
    await runInstagramCollector(store, sc, opts);
    expect(state.removed.has("vid-Flaky")).toBe(false);
  });

  it("a single reel's 404s count too; other failures never do", async () => {
    const single: SingleVideo = {
      id: "s1",
      externalId: "S1",
      url: "u",
      uploadedAt: at(3).toISOString(),
      accountId: "acc-1",
    };
    const { sc } = fakeSc({ "/v1/instagram/post": notFound });
    const { store, state } = memoryStore({
      accounts: [],
      singles: [single],
      owners: owners(),
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    await runInstagramCollector(store, sc, opts);
    expect(state.removed.has("s1")).toBe(true);

    const restricted = fakeSc({
      "/v1/instagram/post": () => {
        throw new ScHttpError("/v1/instagram/post HTTP 403: restricted", 403);
      },
    });
    const other = memoryStore({
      accounts: [],
      singles: [single],
      owners: owners(),
      lastFull: at(1),
    });
    await runInstagramCollector(other.store, restricted.sc, opts);
    await runInstagramCollector(other.store, restricted.sc, opts);
    expect(other.state.notFound.size).toBe(0);
  });

  it("a Facebook single's 404s count", async () => {
    const { sc } = fakeSc({
      "/v1/facebook/post": () => {
        throw new ScHttpError("/v1/facebook/post HTTP 404: not found", 404);
      },
    });
    const { store, state } = memoryStore({
      accounts: [],
      singles: [
        { id: "f1", externalId: "123", url: "u", uploadedAt: at(3).toISOString(), accountId: null },
      ],
      lastFull: at(1),
    });
    await runFacebookCollector(store, sc, opts);
    await runFacebookCollector(store, sc, opts);
    expect(state.removed.has("f1")).toBe(true);
  });
});

describe("restricted reels", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "lima.creator", externalId: null };
  const owners = (): CrosspostAccount[] => [
    {
      id: "acc-1",
      handle: "lima.creator",
      profileId: null,
      profileUrl: null,
      checkedAt: NOW,
      viewsBasis: "instagram_only",
    },
  ];
  const tracked = (
    id: string,
    code: string,
    daysAgo: number,
    extra: Partial<TrackedVideo> = {},
  ): TrackedVideo => ({
    id,
    externalId: code,
    url: `https://www.instagram.com/reel/${code}`,
    uploadedAt: at(daysAgo).toISOString(),
    accountId: "acc-1",
    publicMissAt: null,
    trackingMode: "account",
    ...extra,
  });
  // ScrapeCreators' answer for CReel100010 since 2026-10-30 (free, no credit).
  const ageRestricted = () => {
    throw new ScHttpError(
      "/v1/instagram/post HTTP 403: Shoot it looks like the post is age restricted :( We only scrape public data, so we sadly can't scrape this :( You will not be charged any credits for this.",
      403,
    );
  };
  const post = (code: string, views: number) => ({
    data: {
      xdt_shortcode_media: {
        shortcode: code,
        video_play_count: views,
        taken_at_timestamp: secs(at(13)),
        video_duration: 10,
        owner: { username: "lima.creator" },
      },
    },
  });

  it("an unlisted reel answering 403 age restricted is recorded on the video, not a run error", async () => {
    const lines: string[] = [];
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("lima.creator", "Lima"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Live", at(1), 9)],
        more_available: false,
      }),
      "/v1/instagram/post": ageRestricted,
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: null,
      tracked: [tracked("vid-DepZL", "CReel100010", 13), tracked("vid-Live", "Live", 1)],
    });
    const run = await runInstagramCollector(store, sc, { ...opts, log: (l) => lines.push(l) });
    expect(run.status).toBe("ok");
    expect(state.restricted.get("vid-DepZL")).toEqual({
      reason: "age restricted",
      since: NOW,
      checked: NOW,
    });
    expect(state.notFound.size).toBe(0);
    expect(
      lines.some(
        (l) =>
          l.startsWith("unlisted reel CReel100010: /v1/instagram/post HTTP 403:") &&
          l.endsWith("(age restricted, recorded on the video)"),
      ),
    ).toBe(true);
  });

  it("keeps the first refusal's time, and records a reel restricted after day 35", async () => {
    const later = new Date(NOW.getTime() + 12 * 3_600_000);
    const postCalls: string[] = [];
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("lima.creator", "Lima"),
      "/v2/instagram/user/posts": () => ({ items: [], more_available: false }),
      "/v1/instagram/post": (p) => {
        postCalls.push(String(p.url));
        return ageRestricted();
      },
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: null,
      tracked: [
        tracked("vid-Old", "Old", 60),
        tracked("vid-Mike", "CReel100011", 58, { neverRead: true }),
        tracked("vid-R", "Restricted", 50, { restrictedAt: at(2) }),
      ],
    });
    state.restricted.set("vid-R", { reason: "age restricted", since: at(2), checked: at(1) });
    await runInstagramCollector(store, sc, { now: () => later });
    expect(postCalls.sort()).toEqual([
      "https://www.instagram.com/reel/CReel100011",
      "https://www.instagram.com/reel/Old",
      "https://www.instagram.com/reel/Restricted",
    ]);
    // Read for weeks, then restricted at 60 days old: recorded all the same.
    expect(state.restricted.get("vid-Old")?.reason).toBe("age restricted");
    expect(state.restricted.get("vid-R")).toEqual({
      reason: "age restricted",
      since: at(2),
      checked: later,
    });
    expect(state.restricted.get("vid-Mike")?.reason).toBe("age restricted");
  });

  it("a read that gets through ends the restriction", async () => {
    let restricted = true;
    const { sc } = fakeSc({
      "/v1/instagram/profile": () => igProfile("lima.creator", "Lima"),
      "/v2/instagram/user/posts": () => ({ items: [], more_available: false }),
      "/v1/instagram/post": () => (restricted ? ageRestricted() : post("CReel100010", 11_020)),
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: null,
      tracked: [tracked("vid-DepZL", "CReel100010", 13)],
    });
    await runInstagramCollector(store, sc, opts);
    expect(state.restricted.has("vid-DepZL")).toBe(true);
    restricted = false;
    await runInstagramCollector(store, sc, opts);
    expect(state.restricted.has("vid-DepZL")).toBe(false);
    expect(state.snapshots.map((s) => [s.videoId, s.video.views])).toEqual([["vid-DepZL", 11_020]]);
  });

  it("a Facebook reel its listing shows records a restriction from its detail read, and a 404 there never counts", async () => {
    let answer: "restricted" | "gone" = "restricted";
    const { sc } = fakeSc({
      "/v1/facebook/profile": () => ({ id: "fb1", name: "Lima", url: "https://facebook.com/fb1" }),
      "/v1/facebook/profile/reels": () => ({ reels: [fbReel("777", at(3), 20)] }),
      "/v1/facebook/post": () => {
        if (answer === "restricted")
          throw new ScHttpError("/v1/facebook/post HTTP 403: this video is age restricted", 403);
        throw new ScHttpError("/v1/facebook/post HTTP 404: not found", 404);
      },
    });
    const { store, state } = memoryStore({
      accounts: [{ id: "fb-acc", handle: "lima", externalId: "fb1" }],
      lastFull: at(1),
    });
    const run = await runFacebookCollector(store, sc, opts);
    expect(run.status).toBe("ok");
    expect(state.restricted.get("vid-777")?.reason).toBe("age restricted");
    answer = "gone";
    await runFacebookCollector(store, sc, opts);
    await runFacebookCollector(store, sc, opts);
    expect(state.notFound.size).toBe(0);
    expect(state.removed.size).toBe(0);
  });

  it("a restricted single is recorded too, and other 403s stay run errors", async () => {
    const single: SingleVideo = {
      id: "s1",
      externalId: "S1",
      url: "u",
      uploadedAt: at(3).toISOString(),
      accountId: "acc-1",
    };
    const { sc } = fakeSc({ "/v1/instagram/post": ageRestricted });
    const { store, state } = memoryStore({
      accounts: [],
      singles: [single],
      owners: owners(),
      lastFull: at(1),
    });
    const run = await runInstagramCollector(store, sc, opts);
    expect(run.status).toBe("ok");
    expect(state.restricted.get("s1")?.reason).toBe("age restricted");

    const forbidden = fakeSc({
      "/v1/instagram/post": () => {
        throw new ScHttpError("/v1/instagram/post HTTP 403: forbidden", 403);
      },
    });
    const other = memoryStore({
      accounts: [],
      singles: [single],
      owners: owners(),
      lastFull: at(1),
    });
    const r2 = await runInstagramCollector(other.store, forbidden.sc, opts);
    expect(r2.status).toBe("partial");
    expect(other.state.restricted.size).toBe(0);
  });
});

describe("settling a cross-post from a listing that may not reach the reel", () => {
  const account: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };
  const owners = (): CrosspostAccount[] => [
    {
      id: "acc-1",
      handle: "creator",
      profileId: "fb-1",
      profileUrl: "u",
      checkedAt: NOW,
      viewsBasis: "combined",
    },
  ];
  const reelAt = at(2);
  const run = async (reels: Handler) => {
    const { sc, calls } = fakeSc({
      "/v1/instagram/profile": () => igProfile("creator", "Creator"),
      "/v2/instagram/user/posts": () => ({
        items: [igItem("Reel", reelAt, 700, 30)],
        more_available: false,
      }),
      "/v1/facebook/profile/reels": reels,
    });
    const { store, state } = memoryStore({
      accounts: [account],
      owners: owners(),
      lastFull: at(1),
    });
    await runInstagramCollector(store, sc, opts);
    return {
      state,
      listingCalls: calls.filter((c) => c.route === "/v1/facebook/profile/reels").length,
      reel: state.snapshots.find((s) => s.video.externalId === "Reel")!.video,
    };
  };
  /** One Facebook reel a page, each newer than the Instagram reel, with more always to come. */
  const endlessNewerPages = () => {
    let page = 0;
    return () => {
      page += 1;
      return {
        reels: [fbReel(`fb-${page}`, at(0.5 + page * 0.001), 12)],
        next_page_id: "next",
        cursor: `c${page}`,
      };
    };
  };

  it("leaves the reel unsettled when all 250 pages run out before it", async () => {
    const { state, listingCalls, reel } = await run(endlessNewerPages());

    expect(listingCalls).toBe(250);
    // Its cross-post may sit past the last page: never marked "not cross-posted"...
    expect(state.crosspost.has("vid-Reel")).toBe(false);
    // ...and on a combined account Instagram's count alone is not the full count.
    expect(reel).toMatchObject({ views: null, viewsIgOnly: 700 });
  });

  it("settles the reel when the listing stops on a page older than it", async () => {
    const { state, listingCalls, reel } = await run(() => ({
      reels: [fbReel("fb-new", at(0.5), 12), fbReel("fb-old", at(4), 12)],
      next_page_id: "next",
      cursor: "c",
    }));

    expect(listingCalls).toBe(1);
    expect(state.crosspost.get("vid-Reel")).toEqual({ fbId: null, checkedAt: NOW });
    expect(reel).toMatchObject({ views: 700, viewsIgOnly: 700 });
  });

  it("settles the reel when the listing reached the profile's first reel", async () => {
    const { state, reel } = await run(() => ({ reels: [fbReel("fb-new", at(0.5), 12)] }));

    expect(state.crosspost.get("vid-Reel")).toEqual({ fbId: null, checkedAt: NOW });
    expect(reel).toMatchObject({ views: 700, viewsIgOnly: 700 });
  });
});

describe("Facebook listings stop at stored reels", () => {
  const lima: TrackedAccount = { id: "fb-acc", handle: "limacreator", externalId: "615" };
  // 72 reels newest first, 9 a page over 8 pages; the 2 newest are new, 70 are stored.
  const ids = Array.from({ length: 72 }, (_, i) => String(1000 + i));
  const uploaded = (i: number, now = NOW) => new Date(now.getTime() - (i * 0.4 + 0.1) * DAY);
  const views = (id: string) => 100 + Number(id);

  function fixture(
    now = NOW,
    post: (id: string) => Record<string, unknown> = (id) => ({
      ...fbPost(views(id)),
      like_count: Number(id) % 7,
      comment_count: Number(id) % 5,
      share_count: Number(id) % 3,
      description: `caption ${id}`,
      video: { length_in_second: 30, thumbnail: `https://cdn/${id}.jpg` },
    }),
  ) {
    return fakeSc({
      "/v1/facebook/profile": () => ({ id: "615", name: "Lima", followerCount: 7594 }),
      "/v1/facebook/profile/reels": (p) => {
        const page = p.cursor ? Number(p.cursor.slice(1)) : 0;
        const reels = ids
          .slice(page * 9, page * 9 + 9)
          .map((id, k) => fbReel(id, uploaded(page * 9 + k, now), 30, views(id)));
        return page < 7
          ? { reels, cursor: `c${page + 1}`, next_page_id: `p${page + 1}` }
          : { reels };
      },
      "/v1/facebook/post": (p) => post(p.url!.split("/").pop()!),
    });
  }
  const storedReels = (
    now = NOW,
    lastRead: (i: number) => Date | null = () => new Date(now.getTime() - DAY),
  ) =>
    ids.slice(2).map((id, k) => ({
      id: `vid-${id}`,
      accountId: lima.id,
      externalId: id,
      uploadedAt: uploaded(k + 2, now).toISOString(),
      lastSnapshotAt: lastRead(k + 2),
    }));
  const route = (calls: Array<{ route: string }>, r: string) =>
    calls.filter((c) => c.route === r).length;
  const counts = (rows: SnapshotRow[]) =>
    rows.map((r) => [r.videoId, r.video.views, r.video.likes, r.video.comments, r.video.shares]);

  it("a window run over 70 stored reels lists 1 page, not 8, and reads every reel once", async () => {
    const { sc, calls } = fixture();
    const { store, state } = memoryStore({
      accounts: [lima],
      lastFull: at(1),
      fbStored: storedReels(),
    });
    const result = await runFacebookCollector(store, sc, opts);
    expect(result.job).toBe(FB_WINDOW_JOB);
    expect(result.status).toBe("ok");
    expect(route(calls, "/v1/facebook/profile/reels")).toBe(1);
    expect(route(calls, "/v1/facebook/post")).toBe(72);
    const posts = calls.filter((c) => c.route === "/v1/facebook/post").map((c) => c.params.url);
    expect(new Set(posts).size).toBe(72);
    expect(result.counts.videosSeen).toBe(72);
    expect(state.snapshots).toHaveLength(72);
  });

  it("a reel new on page 1 is saved and read; a stored reel on page 2 is read by id", async () => {
    const { sc } = fixture();
    const { store, state } = memoryStore({
      accounts: [lima],
      lastFull: at(1),
      fbStored: storedReels(),
    });
    await runFacebookCollector(store, sc, opts);
    expect(state.videos.get("1000")).toMatchObject({ id: "vid-1000", accountId: lima.id });
    expect(state.snapshots.find((s) => s.videoId === "vid-1000")?.video.views).toBe(1100);
    // 1012 sits on page 2, which was never listed.
    const byId = state.snapshots.find((s) => s.videoId === "vid-1012");
    expect(byId?.video).toMatchObject({ views: 1112, likes: 1012 % 7 });
    // Caption and thumbnail refresh from the post read; the stored upload time stays.
    expect(state.videos.get("1012")?.video).toMatchObject({
      caption: "caption 1012",
      thumbnailUrl: "https://cdn/1012.jpg",
      uploadedAt: uploaded(12).toISOString(),
      durationSeconds: null,
    });
  });

  it("writes the same snapshot rows with and without stopAtKnown", async () => {
    const before = fixture();
    const old = memoryStore({ accounts: [lima], lastFull: at(1) });
    await runFacebookCollector(old.store, before.sc, opts);
    expect(route(before.calls, "/v1/facebook/profile/reels")).toBe(8);

    const after = fixture();
    const now = memoryStore({ accounts: [lima], lastFull: at(1), fbStored: storedReels() });
    await runFacebookCollector(now.store, after.sc, opts);
    expect(route(after.calls, "/v1/facebook/profile/reels")).toBe(1);

    expect(JSON.stringify(counts(now.state.snapshots))).toBe(
      JSON.stringify(counts(old.state.snapshots)),
    );
  });

  it("a window run skips a stored reel outside the window or with no snapshot in 8 days", async () => {
    const { sc, calls } = fixture();
    // 1020 was last read 8.5 days ago (3.5 days before); 900 is 40 days old, outside the 35-day window.
    const stored = [
      ...storedReels(NOW, (i) => (i === 20 ? at(8.5) : at(1))),
      {
        id: "vid-900",
        accountId: lima.id,
        externalId: "900",
        uploadedAt: at(40).toISOString(),
        lastSnapshotAt: at(1),
      },
    ];
    const { store, state } = memoryStore({ accounts: [lima], lastFull: at(1), fbStored: stored });
    await runFacebookCollector(store, sc, opts);
    const read = new Set(state.snapshots.map((s) => s.videoId));
    expect(read.has("vid-1020")).toBe(false);
    expect(read.has("vid-900")).toBe(false);
    expect(read.has("vid-1021")).toBe(true);
    expect(route(calls, "/v1/facebook/post")).toBe(71);
  });

  it("a UTC Sunday full run pages to the end; any other full run stops at the first known page", async () => {
    const sunday = new Date("2026-11-01T22:20:00Z");
    const monday = new Date("2026-11-02T22:20:00Z");
    for (const [day, pages] of [
      [sunday, 8],
      [monday, 1],
    ] as const) {
      const { sc, calls } = fixture(day);
      const { store, state } = memoryStore({
        accounts: [lima],
        lastFull: null,
        fbStored: storedReels(day),
      });
      const result = await runFacebookCollector(store, sc, { now: () => day });
      expect(result.job).toBe(FB_FULL_JOB);
      expect(route(calls, "/v1/facebook/profile/reels")).toBe(pages);
      expect(route(calls, "/v1/facebook/post")).toBe(72);
      expect(state.snapshots).toHaveLength(72);
    }
  });

  it("a 404 on a by-id read leaves the not-found count alone and does not mark the reel removed", async () => {
    const gone = (id: string) => {
      if (id === "1012") throw new ScHttpError("/v1/facebook/post HTTP 404: not found", 404);
      return fbPost(views(id));
    };
    const { store, state } = memoryStore({
      accounts: [lima],
      lastFull: at(1),
      fbStored: storedReels(),
    });
    await runFacebookCollector(store, fixture(NOW, gone).sc, opts);
    await runFacebookCollector(store, fixture(NOW, gone).sc, opts);
    expect(state.notFound.size).toBe(0);
    expect(state.removed.size).toBe(0);
  });

  it("leaves the cross-post listing of an Instagram run as it was", async () => {
    const ig: TrackedAccount = { id: "acc-ig", handle: "creator", externalId: null };
    const listingCalls = async (withStored: boolean) => {
      const { sc, calls } = fakeSc({
        "/v1/instagram/profile": () => igProfile("creator", "Creator"),
        "/v2/instagram/user/posts": () => ({
          items: [igItem("Reel", at(20), 700, 30)],
          more_available: false,
        }),
        "/v1/facebook/profile/reels": (p) => {
          const page = p.cursor ? Number(p.cursor.slice(1)) : 0;
          const reels = ids
            .slice(page * 9, page * 9 + 9)
            .map((id, k) => fbReel(id, uploaded(page * 9 + k), 12, views(id)));
          return page < 7
            ? { reels, cursor: `c${page + 1}`, next_page_id: `p${page + 1}` }
            : { reels };
        },
      });
      const { store } = memoryStore({
        accounts: [ig],
        owners: [
          {
            id: "acc-ig",
            handle: "creator",
            profileId: "fb-1",
            profileUrl: "u",
            checkedAt: NOW,
            viewsBasis: "combined",
          },
        ],
        lastFull: at(1),
        ...(withStored
          ? { fbStored: storedReels().map((r) => ({ ...r, accountId: "acc-ig" })) }
          : {}),
      });
      await runInstagramCollector(store, sc, opts);
      return route(calls, "/v1/facebook/profile/reels");
    };
    const before = await listingCalls(false);
    expect(before).toBe(6);
    expect(await listingCalls(true)).toBe(before);
  });

  it("readProfiles false skips the profile when the external id is known, and reads it when not", async () => {
    const young = { now: () => NOW, readProfiles: false };
    const known = fixture();
    const a = memoryStore({ accounts: [lima], lastFull: at(1), fbStored: storedReels() });
    await runFacebookCollector(a.store, known.sc, young);
    expect(route(known.calls, "/v1/facebook/profile")).toBe(0);
    expect(a.state.profiles).toHaveLength(0);
    expect(a.state.snapshots).toHaveLength(72);

    const unknown = fixture();
    const b = memoryStore({
      accounts: [{ ...lima, externalId: null }],
      lastFull: at(1),
      fbStored: storedReels(),
    });
    await runFacebookCollector(b.store, unknown.sc, young);
    expect(route(unknown.calls, "/v1/facebook/profile")).toBe(1);
    expect(b.state.profiles).toHaveLength(1);
  });
});

describe("Facebook by-id reads survive an outage", () => {
  const lima: TrackedAccount = { id: "fb-acc", handle: "limacreator", externalId: "615" };
  const ids = Array.from({ length: 72 }, (_, i) => String(1000 + i));
  const uploaded = (i: number, now: Date) => new Date(now.getTime() - (i * 0.4 + 0.1) * DAY);
  const MONDAY = new Date("2026-11-02T10:20:00Z");
  const daysBefore = (now: Date, d: number) => new Date(now.getTime() - d * DAY);

  function fixture(now: Date) {
    return fakeSc({
      "/v1/facebook/profile": () => ({ id: "615", name: "Lima", followerCount: 7594 }),
      "/v1/facebook/profile/reels": (p) => {
        const page = p.cursor ? Number(p.cursor.slice(1)) : 0;
        const reels = ids
          .slice(page * 9, page * 9 + 9)
          .map((id, k) => fbReel(id, uploaded(page * 9 + k, now), 30, 100 + Number(id)));
        return page < 7
          ? { reels, cursor: `c${page + 1}`, next_page_id: `p${page + 1}` }
          : { reels };
      },
      "/v1/facebook/post": (p) => fbPost(100 + Number(p.url!.split("/").pop())),
    });
  }
  const stored = (
    now: Date,
    lastRead: (i: number) => Date | null,
    restricted: (i: number) => Date | null = () => null,
  ) =>
    ids.slice(2).map((id, k) => ({
      id: `vid-${id}`,
      accountId: lima.id,
      externalId: id,
      uploadedAt: uploaded(k + 2, now).toISOString(),
      lastSnapshotAt: lastRead(k + 2),
      restrictedAt: restricted(k + 2),
    }));
  const route = (calls: Array<{ route: string }>, r: string) =>
    calls.filter((c) => c.route === r).length;

  it("70 stored reels last read 4 days ago: a Monday window run reads all 72 with 1 listing call", async () => {
    const { sc, calls } = fixture(MONDAY);
    const { store, state } = memoryStore({
      accounts: [lima],
      lastFull: daysBefore(MONDAY, 0.5),
      fbStored: stored(MONDAY, () => daysBefore(MONDAY, 4)),
    });
    const result = await runFacebookCollector(store, sc, { now: () => MONDAY });
    expect(result.job).toBe(FB_WINDOW_JOB);
    expect(route(calls, "/v1/facebook/profile/reels")).toBe(1);
    expect(route(calls, "/v1/facebook/post")).toBe(72);
    expect(new Set(state.snapshots.map((s) => s.videoId)).size).toBe(72);
  });

  it("a reel restricted 5 days ago is read again; one restricted 9 days ago waits for a listing", async () => {
    // Neither has a snapshot: a restricted read writes none.
    const fbStored = stored(
      MONDAY,
      (i) => (i === 20 || i === 30 ? null : daysBefore(MONDAY, 1)),
      (i) => (i === 20 ? daysBefore(MONDAY, 5) : i === 30 ? daysBefore(MONDAY, 9) : null),
    );
    const { sc } = fixture(MONDAY);
    const { store, state } = memoryStore({
      accounts: [lima],
      lastFull: daysBefore(MONDAY, 0.5),
      fbStored,
    });
    await runFacebookCollector(store, sc, { now: () => MONDAY });
    const read = new Set(state.snapshots.map((s) => s.videoId));
    expect(read.has("vid-1020")).toBe(true);
    expect(read.has("vid-1030")).toBe(false);
    expect(read.size).toBe(71);

    // The next complete listing finds it.
    const sunday = new Date("2026-11-08T10:20:00Z");
    const full = memoryStore({ accounts: [lima], lastFull: null, fbStored });
    await runFacebookCollector(full.store, fixture(sunday).sc, { now: () => sunday });
    expect(full.state.snapshots.some((s) => s.videoId === "vid-1030")).toBe(true);
  });

  it("a stored reel with no upload time is not read by id", async () => {
    const fbStored = stored(MONDAY, () => daysBefore(MONDAY, 1)).map((r) =>
      r.externalId === "1020" ? { ...r, uploadedAt: null } : r,
    );
    const { sc } = fixture(MONDAY);
    const { store, state } = memoryStore({
      accounts: [lima],
      lastFull: daysBefore(MONDAY, 0.5),
      fbStored,
    });
    await runFacebookCollector(store, sc, { now: () => MONDAY, readProfiles: false });
    expect(state.snapshots.some((s) => s.videoId === "vid-1020")).toBe(false);
    expect(state.snapshots).toHaveLength(71);
  });

  it("a missed Sunday makes Monday's full run list 8 pages; a Sunday listing 3 days ago makes it list 1", async () => {
    for (const [listedAt, pages] of [
      [daysBefore(MONDAY, 8), 8],
      [daysBefore(MONDAY, 3), 1],
      [null, 8],
    ] as const) {
      const { sc, calls } = fixture(MONDAY);
      const { store, state } = memoryStore({
        accounts: [lima],
        lastFull: null,
        fbListedAt: listedAt,
        fbStored: stored(MONDAY, () => daysBefore(MONDAY, 1)),
      });
      const result = await runFacebookCollector(store, sc, { now: () => MONDAY });
      expect(result.job).toBe(FB_FULL_JOB);
      expect(route(calls, "/v1/facebook/profile/reels")).toBe(pages);
      expect(route(calls, "/v1/facebook/post")).toBe(72);
      expect(state.snapshots).toHaveLength(72);
    }
  });

  it("a window run never lists to the end, even on a Sunday with a stale listing", async () => {
    const sunday = new Date("2026-11-08T22:20:00Z");
    const { sc, calls } = fixture(sunday);
    const { store } = memoryStore({
      accounts: [lima],
      lastFull: daysBefore(sunday, 0.5),
      fbListedAt: daysBefore(sunday, 10),
      fbStored: stored(sunday, () => daysBefore(sunday, 1)),
    });
    await runFacebookCollector(store, sc, { now: () => sunday });
    expect(route(calls, "/v1/facebook/profile/reels")).toBe(1);
  });

  it("an error reading the last listing falls back to the Sunday rule and marks the run partial", async () => {
    const { sc, calls } = fixture(MONDAY);
    const { store } = memoryStore({
      accounts: [lima],
      lastFull: null,
      fbListedAt: new Error("sync_runs: timeout"),
      fbStored: stored(MONDAY, () => daysBefore(MONDAY, 1)),
    });
    const result = await runFacebookCollector(store, sc, { now: () => MONDAY });
    expect(route(calls, "/v1/facebook/profile/reels")).toBe(1);
    expect(result.status).toBe("partial");
    expect(result.counts.errors[0]).toMatch(/^facebook last listing/);
  });

  it("a store error on one account's stored reels fails that account only", async () => {
    const other: TrackedAccount = { id: "fb-2", handle: "other", externalId: "616" };
    const { sc, calls } = fixture(MONDAY);
    const { store, state } = memoryStore({
      accounts: [other, lima],
      lastFull: daysBefore(MONDAY, 0.5),
      fbStored: stored(MONDAY, () => daysBefore(MONDAY, 1)),
      fbStoredFails: [other.id],
    });
    const result = await runFacebookCollector(store, sc, { now: () => MONDAY });
    expect(result.status).toBe("partial");
    expect(result.counts.errors).toEqual(["other stored reels: stored reels: timeout"]);
    expect(result.counts.accountsSeen).toBe(1);
    expect(state.snapshots).toHaveLength(72);
    // The failed account made no listing call.
    expect(route(calls, "/v1/facebook/profile/reels")).toBe(1);
  });
});

describe("lastFacebookListing", () => {
  const d = (s: string) => new Date(`${s}T10:20:00Z`);
  it("replays the listing rule over past full runs", () => {
    // Sunday 10-25 listed; Monday to Saturday did not; 11-01 (Sunday) was missed.
    const runs = ["2026-10-25", "2026-10-26", "2026-10-27", "2026-10-31"].map(d);
    expect(lastFacebookListing(runs)).toEqual(d("2026-10-25"));
    // Monday 11-02 is 8 days on, so it listed; Tuesday 11-03 did not.
    expect(lastFacebookListing([...runs, d("2026-11-02"), d("2026-11-03")])).toEqual(
      d("2026-11-02"),
    );
    expect(lastFacebookListing([])).toBeNull();
  });
  it("facebookListsToEnd: Sunday, never listed, or more than 7 days", () => {
    expect(facebookListsToEnd(d("2026-11-01"), d("2026-10-31"))).toBe(true);
    expect(facebookListsToEnd(d("2026-11-02"), null)).toBe(true);
    expect(facebookListsToEnd(d("2026-11-02"), undefined)).toBe(false);
    expect(facebookListsToEnd(d("2026-11-02"), d("2026-10-26"))).toBe(false);
    expect(facebookListsToEnd(d("2026-11-02"), new Date(d("2026-10-26").getTime() - 1))).toBe(true);
  });
});

describe("a credit cap keeps the reads it paid for", () => {
  const lima: TrackedAccount = { id: "fb-acc", handle: "limacreator", externalId: "615" };
  const creator: TrackedAccount = { id: "acc-1", handle: "creator", externalId: null };

  it("Facebook: the reels read before the cap are saved, and the run never counts as a read", async () => {
    // A credit cap mid-run must not throw away the reels already paid for.
    const { sc } = fakeSc(
      {
        "/v1/facebook/profile": () => ({ id: "615" }),
        "/v1/facebook/profile/reels": () => ({
          reels: [fbReel("r1", at(1), 9), fbReel("r2", at(2), 9), fbReel("r3", at(3), 9)],
        }),
        "/v1/facebook/post": (p) => fbPost(p.url!.endsWith("r1") ? 1335 : 999),
      },
      // The profile, the listing and two of the three post reads.
      4,
    );
    const { store, state } = memoryStore({ accounts: [lima], lastFull: at(1) });
    const result = await runFacebookCollector(store, sc, opts);
    expect(result.status).toBe("partial");
    expect(state.snapshots.map((s) => [s.video.externalId, s.video.views])).toEqual([
      ["r1", 1335],
      ["r2", 999],
    ]);
    expect(result.counts.snapshotsWritten).toBe(2);
    expect(result.counts.errors.at(-1)).toMatch(/^run: credit cap/);
    // PlanTier never takes it as a read of its tier, so the tier runs again.
    expect(stoppedByCredits(["run: ScrapeCreators credit cap 4 reached"])).toBe(true);
    expect(
      pickLastReads([
        {
          job: FB_FULL_JOB,
          started_at: NOW.toISOString(),
          errors: ["run: ScrapeCreators credit cap 4 reached"],
        },
      ]),
    ).toEqual({});
  });

  it("Instagram: a cap in the cross-post reads saves the reads it finished and never a paired reel as Instagram alone", async () => {
    const { sc } = fakeSc(
      {
        "/v1/instagram/profile": () => igProfile("creator", "Creator"),
        "/v2/instagram/user/posts": () => ({
          items: [igItem("P1", at(1), 100), igItem("P2", at(2), 200), igItem("U", at(3), 300)],
          more_available: false,
        }),
        "/v1/facebook/post": () => fbPost(50),
      },
      // The profile, the listing and the first Facebook read.
      3,
    );
    const { store, state } = memoryStore({
      accounts: [creator],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: "fb-1",
          profileUrl: "u",
          checkedAt: NOW,
          viewsBasis: "combined" as const,
        },
      ],
      crosspost: {
        "vid-P1": { fbId: "fb-p1", checkedAt: NOW },
        "vid-P2": { fbId: "fb-p2", checkedAt: NOW },
        // Settled as not cross-posted on a combined account: Instagram is the whole count.
        "vid-U": { fbId: null, checkedAt: NOW },
      },
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(result.status).toBe("partial");
    expect(result.counts.errors.at(-1)).toMatch(/^run: credit cap/);
    // P1 combined with its Facebook read; P2's Facebook part was never read, so it is dropped.
    expect(
      state.snapshots.map((s) => [s.video.externalId, s.video.views, s.video.viewsIgOnly]),
    ).toEqual([
      ["P1", 150, 100],
      ["U", 300, 300],
    ]);
  });

  it("Instagram: a cap part way through a listing saves the pages read, Instagram-only on an unverified account", async () => {
    const pages = [
      { items: [igItem("A", at(1), 100)], more_available: true, next_max_id: "n1" },
      { items: [igItem("B", at(2), 200)], more_available: false },
    ];
    const { sc } = fakeSc(
      {
        "/v1/instagram/profile": () => igProfile("creator", "Creator"),
        "/v2/instagram/user/posts": (p) => pages[p.next_max_id === "n1" ? 1 : 0],
      },
      2,
    );
    const { store, state } = memoryStore({
      accounts: [creator],
      owners: [
        {
          id: "acc-1",
          handle: "creator",
          profileId: null,
          profileUrl: null,
          checkedAt: NOW,
          viewsBasis: "unverified" as const,
        },
      ],
      lastFull: at(1),
    });
    const result = await runInstagramCollector(store, sc, opts);
    expect(result.status).toBe("partial");
    expect(
      state.snapshots.map((s) => [s.video.externalId, s.video.views, s.video.viewsIgOnly]),
    ).toEqual([["A", null, 100]]);
    // The cap is the run's error; no listing error asks the catch-up to re-list it.
    expect(result.counts.errors).toEqual(["run: credit cap reached"]);
  });
});
