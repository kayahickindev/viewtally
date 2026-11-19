/// <reference types="vitest/globals" />
/* global describe, it, expect */
// The read golden: every paid ScrapeCreators read
// `runInstagramCollector` makes, in order, with every store call, snapshot row,
// log line and the run's result, per scripted scenario. Answers come from the
// 2026-10-28 capture. A change that adds, drops or reorders a paid read shows
// up as a diff of `__golden__/instagram-reads.json`, which is written with
// GOLDEN_UPDATE=1 and reviewed in the PR's diff.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import fx from "./__fixtures__/scrapecreators-2026-10-28.json";
import { fakeSc, memoryStore, type Handler } from "./__fixtures__/collector-fakes";
import {
  IG_CATCHUP_JOB,
  runInstagramCollector,
  type CrosspostAccount,
  type MetaStore,
} from "./meta-collector";
import { CreditCapError, ScHttpError, type ScClient } from "./scrapecreators";
import type { CollectorStore, SingleVideo, TrackedAccount, TrackedVideo } from "./tiktok-collector";

const GOLDEN = path.join(__dirname, "__golden__", "instagram-reads.json");
const NOW = new Date("2026-10-28T12:00:00Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY);
const secs = (daysAgo: number) => Math.floor(at(daysAgo).getTime() / 1000);
const clone = <T>(x: T): T => structuredClone(x);

// Answers, from the capture with the code, time and counts each scenario needs.
const listItem = (code: string, daysAgo: number, views: number | null) => ({
  ...clone(fx.igPosts.items[0]),
  code,
  taken_at: secs(daysAgo),
  created_at: at(daysAgo).toISOString(),
  play_count: views,
  ig_play_count: views,
});
const page = (items: unknown[], next: string | null = null) => ({
  ...clone(fx.igPosts),
  items,
  more_available: next !== null,
  next_max_id: next,
});
const post = (code: string, daysAgo: number, views: number | null) => {
  const body = clone(fx.igPost);
  Object.assign(body.data.xdt_shortcode_media, {
    shortcode: code,
    taken_at_timestamp: secs(daysAgo),
    video_play_count: views,
  });
  return body;
};
const profile = (handle: string, name: string) => {
  const body = clone(fx.igProfile);
  Object.assign(body.data.user, { id: `ig-${handle}`, username: handle, full_name: name });
  return body;
};
const adLibrary = (igUsername: string | null) => ({
  ...clone(fx.adLibrary),
  searchResults: igUsername
    ? [{ ...clone(fx.adLibrary.searchResults[0]), ig_username: igUsername }]
    : [],
});

const alpha: TrackedAccount = { id: "acc-a", handle: "alpha", externalId: null };
const bravo: TrackedAccount = { id: "acc-b", handle: "bravo", externalId: null };
const owner = (
  a: { id: string; handle: string },
  extra: Partial<CrosspostAccount> = {},
): CrosspostAccount => ({
  id: a.id,
  handle: a.handle,
  profileId: null,
  profileUrl: null,
  checkedAt: at(2),
  viewsBasis: "instagram_only",
  ...extra,
});
const trackedVideo = (
  id: string,
  externalId: string,
  daysAgo: number | null,
  extra: Partial<TrackedVideo> = {},
): TrackedVideo => ({
  id,
  externalId,
  url: `https://www.instagram.com/reel/${externalId}`,
  uploadedAt: daysAgo === null ? null : at(daysAgo).toISOString(),
  accountId: alpha.id,
  publicMissAt: null,
  trackingMode: "account",
  ...extra,
});
const single = (
  id: string,
  externalId: string,
  daysAgo: number,
  accountId: string | null,
): SingleVideo => ({
  id,
  externalId,
  url: `https://www.instagram.com/p/${externalId}`,
  uploadedAt: at(daysAgo).toISOString(),
  accountId,
});

/** Post reads answered by reel code; a code in `fail` throws its error. */
const posts =
  (answers: Record<string, ReturnType<typeof post>>, fail: Record<string, Error> = {}): Handler =>
  (p) => {
    const code = String(p.url).split("/reel/")[1];
    if (fail[code]) throw fail[code];
    if (!answers[code]) throw new ScHttpError(`/v1/instagram/post HTTP 404: ${code}`, 404);
    return answers[code];
  };

/** Listing pages per handle, keyed by cursor ("" for the top). */
const listings =
  (byHandle: Record<string, Record<string, unknown>>): Handler =>
  (p) => {
    const pages = byHandle[String(p.handle)];
    const body = pages?.[p.next_max_id ?? ""];
    if (body instanceof Error) throw body;
    if (typeof body === "function") return (body as () => Record<string, unknown>)();
    if (!body) throw new Error(`no page ${p.handle} ${p.next_max_id}`);
    return body as Record<string, unknown>;
  };

interface Scenario {
  routes: Record<string, Handler>;
  store: Parameters<typeof memoryStore>[0];
  opts?: Partial<Parameters<typeof runInstagramCollector>[2]>;
  maxCredits?: number;
}

/** Runs one scenario, recording every paid read, store call, sleep and log line in order. */
async function record(s: Scenario) {
  const events: unknown[] = [];
  const inner = fakeSc(s.routes, s.maxCredits).sc;
  const sc: ScClient = {
    creditsUsed: () => inner.creditsUsed(),
    async get(route, params) {
      try {
        const body = await inner.get(route, params);
        events.push({ sc: route, params });
        return body;
      } catch (e) {
        events.push({
          sc: route,
          params,
          threw: e instanceof CreditCapError ? "credit cap" : String(e),
        });
        throw e;
      }
    },
  };
  const { store: base } = memoryStore(s.store);
  const store = Object.fromEntries(
    Object.entries(base).map(([name, fn]) => [
      name,
      async (...args: unknown[]) => {
        events.push({ store: name, args: clone(args) });
        return (fn as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as CollectorStore & MetaStore;
  const result = await runInstagramCollector(store, sc, {
    now: () => NOW,
    log: (line) => events.push({ log: line }),
    sleep: async (ms) => {
      events.push({ sleep: ms });
    },
    pageRetryWaitsMs: [5],
    ...s.opts,
  });
  return { events, result };
}

const SCENARIOS: Record<string, () => Scenario> = {
  "window run over two accounts": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({
        alpha: {
          "": page([listItem("A1", 1, 100), listItem("A2", 20, 200)], "a-n1"),
          "a-n1": page([listItem("A3", 34, 300), listItem("A4", 40, 400)], "a-n2"),
        },
        bravo: { "": page([listItem("B1", 2, 50)]) },
      }),
    },
    store: {
      accounts: [alpha, bravo],
      owners: [owner(alpha), owner(bravo, { viewsBasis: "combined" })],
      lastFull: at(1),
      tracked: [],
    },
  }),

  "full run over two accounts": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({
        alpha: {
          "": page([listItem("A1", 1, 100)], "a-n1"),
          "a-n1": page([listItem("AOld", 300, 9)]),
        },
        bravo: { "": page([listItem("B1", 2, 50), listItem("B2", 50, 70)]) },
      }),
    },
    store: {
      accounts: [alpha, bravo],
      owners: [owner(alpha), owner(bravo, { viewsBasis: "unverified" })],
      lastFull: at(8),
      tracked: [trackedVideo("t-old", "TOld", 200)],
    },
  }),

  "catch-up of one account (onlyHandles)": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({
        alpha: { "": page([listItem("A1", 1, 100)]) },
        bravo: { "": page([listItem("B1", 2, 50)]) },
      }),
      "/v1/instagram/post": posts({ TB: post("TB", 3, 10), SB: post("SB", 3, 11) }),
    },
    store: {
      accounts: [alpha, bravo],
      owners: [owner(alpha), owner(bravo)],
      singles: [single("s-b", "SB", 3, bravo.id)],
      tracked: [trackedVideo("t-b", "TB", 3, { accountId: bravo.id })],
    },
    opts: {
      onlyHandles: ["BRAVO"],
      plan: { job: IG_CATCHUP_JOB, windowDays: 35 },
    },
  }),

  "a listing that fails, then resumes after the other accounts": () => {
    let tries = 0;
    return {
      routes: {
        "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
        "/v2/instagram/user/posts": listings({
          alpha: {
            "": page([listItem("A1", 1, 100)], "a-n1"),
            "a-n1": () => {
              tries += 1;
              if (tries <= 2)
                throw new ScHttpError(
                  "/v2/instagram/user/posts HTTP 503: did not return complete post dates",
                  503,
                );
              return page([listItem("A2", 5, 200)]);
            },
          },
          bravo: { "": page([listItem("B1", 2, 50)]) },
        }),
        "/v1/instagram/post": posts({ TA: post("TA", 3, 10) }),
      },
      store: {
        accounts: [alpha, bravo],
        owners: [owner(alpha), owner(bravo)],
        lastFull: at(1),
        tracked: [trackedVideo("t-a", "TA", 3)],
      },
    };
  },

  "a listing that fails at its first page, and fails again on resume": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({
        alpha: { "": new ScHttpError("/v2/instagram/user/posts HTTP 500: upstream", 500) },
        bravo: { "": page([listItem("B1", 2, 50)]) },
      }),
    },
    store: {
      accounts: [alpha, bravo],
      owners: [owner(alpha), owner(bravo)],
      lastFull: at(1),
      tracked: [trackedVideo("t-a", "TA", 3)],
    },
  }),

  "listed reels with no play count are re-read": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({
        alpha: {
          "": page([listItem("A1", 1, null), listItem("A2", 2, null), listItem("A3", 3, 30)]),
        },
      }),
      "/v1/instagram/post": posts({ A1: post("A1", 1, 111), A2: post("A2", 2, null) }),
    },
    store: { accounts: [alpha], owners: [owner(alpha)], lastFull: at(1) },
  }),

  "unlisted tracked reels: one answers, one 404s, one is restricted": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({ alpha: { "": page([listItem("A1", 1, 100)]) } }),
      "/v1/instagram/post": posts(
        { TOk: post("TOk", 3, 42) },
        {
          TRes: new ScHttpError("/v1/instagram/post HTTP 403: this video is age restricted", 403),
        },
      ),
    },
    store: {
      accounts: [alpha],
      owners: [owner(alpha)],
      lastFull: at(1),
      tracked: [
        trackedVideo("t-ok", "TOk", 3),
        trackedVideo("t-404", "T404", 4),
        trackedVideo("t-res", "TRes", 5, { restrictedAt: at(9) }),
        // Never read by post: listed, a single, out of the window, no upload
        // time, not a reel code, another account's.
        trackedVideo("vid-A1", "A1", 1),
        trackedVideo("t-single", "TSingle", 3, { trackingMode: "single" }),
        trackedVideo("t-out", "TOut", 40),
        trackedVideo("t-notime", "TNoTime", null),
        trackedVideo("t-badcode", "bad/code", 3),
        trackedVideo("t-other", "TOther", 3, { accountId: bravo.id }),
      ],
    },
  }),

  "singles of an account owner, of a paused account's owner and of no account": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({ alpha: { "": page([listItem("A1", 1, 100)]) } }),
      "/v1/instagram/post": posts({
        SA: post("SA", 3, 5),
        SP: post("SP", 4, 6),
        SN: post("SN", 5, 7),
      }),
    },
    store: {
      accounts: [alpha],
      owners: [
        owner(alpha),
        owner({ id: "acc-p", handle: "paused" }, { viewsBasis: "unverified" }),
      ],
      lastFull: at(1),
      singles: [
        single("s-a", "SA", 3, alpha.id),
        single("s-p", "SP", 4, "acc-p"),
        single("s-n", "SN", 5, null),
        // Not read: listed already, out of the window. Read and refused: not a reel code.
        single("vid-A1", "A1", 1, alpha.id),
        single("s-out", "SOut", 60, alpha.id),
        single("s-bad", "bad/code", 2, "acc-p"),
        single("s-missing", "SMiss", 2, null),
      ],
    },
  }),

  "cross-post search due (never checked) and not due (checked last week)": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} display`),
      "/v2/instagram/user/posts": listings({
        alpha: { "": page([listItem("A1", 1, 100)]) },
        bravo: { "": page([listItem("B1", 2, 50)]) },
      }),
      "/v1/facebook/adLibrary/search/companies": (p) =>
        adLibrary(p.query === "alpha display" ? "alpha" : null),
      "/v1/facebook/profile": () => clone(fx.fbProfile),
      "/v1/facebook/profile/reels": () => ({ ...clone(fx.fbReels), reels: [], next_page_id: null }),
    },
    store: {
      accounts: [alpha, bravo],
      owners: [
        owner(alpha, { checkedAt: null, viewsBasis: "unverified" }),
        owner(bravo, { checkedAt: at(7), viewsBasis: "unverified" }),
      ],
      lastFull: at(1),
    },
  }),

  "cross-post search due on a run without profiles reads the name, recheck elapsed": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} display`),
      "/v2/instagram/user/posts": listings({ alpha: { "": page([listItem("A1", 1, 100)]) } }),
      "/v1/facebook/adLibrary/search/companies": () => adLibrary(null),
    },
    store: {
      accounts: [alpha],
      owners: [owner(alpha, { checkedAt: at(31), viewsBasis: "unverified" })],
      lastFull: null,
    },
    opts: { plan: { job: "instagram-young", windowDays: 7 }, readProfiles: false },
  }),

  "no search for a known profile, a Graph-verified account or an empty listing; due at 30 days":
    () => {
      const charlie = { id: "acc-c", handle: "charlie", externalId: null };
      const delta = { id: "acc-d", handle: "delta", externalId: null };
      return {
        routes: {
          "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} display`),
          "/v2/instagram/user/posts": listings({
            alpha: { "": page([listItem("A1", 1, 100)]) },
            bravo: { "": page([listItem("B1", 2, 50)]) },
            charlie: { "": page([]) },
            delta: { "": page([listItem("D1", 3, 70)]) },
          }),
          "/v1/facebook/adLibrary/search/companies": () => adLibrary(null),
          "/v1/facebook/profile/reels": () => ({
            ...clone(fx.fbReels),
            reels: [],
            next_page_id: null,
          }),
        },
        store: {
          accounts: [alpha, bravo, charlie, delta],
          owners: [
            owner(alpha, {
              checkedAt: null,
              viewsBasis: "unverified",
              profileId: "fb-a",
              profileUrl: "https://www.facebook.com/profile.php?id=fb-a",
            }),
            owner(bravo, { checkedAt: null, viewsBasis: "combined" }),
            owner(charlie, { checkedAt: null, viewsBasis: "unverified" }),
            owner(delta, { checkedAt: at(30), viewsBasis: "unverified" }),
          ],
          lastFull: at(1),
        },
      };
    },

  "one owner: listing, unlisted reel, its single, then a due cross-post search": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} display`),
      "/v2/instagram/user/posts": listings({
        alpha: { "": page([listItem("A1", 1, 100), listItem("A2", 2, null)]) },
      }),
      "/v1/instagram/post": posts({
        A2: post("A2", 2, 22),
        TU: post("TU", 3, 33),
        TBoth: post("TBoth", 4, 44),
        SA: post("SA", 5, 55),
        SB: post("SB", 6, 66),
      }),
      "/v1/facebook/adLibrary/search/companies": () => adLibrary(null),
    },
    store: {
      accounts: [alpha],
      owners: [owner(alpha, { checkedAt: null, viewsBasis: "unverified" })],
      lastFull: at(1),
      tracked: [trackedVideo("t-u", "TU", 3), trackedVideo("t-both", "TBoth", 4)],
      // In store order; t-both is also a tracked account reel, which a
      // consistent store never returns, read once all the same.
      singles: [
        single("s-b", "SB", 6, alpha.id),
        single("t-both", "TBoth", 4, alpha.id),
        single("s-a", "SA", 5, alpha.id),
      ],
    },
  }),

  "the credit cap reached mid-owner": () => ({
    routes: {
      "/v1/instagram/profile": (p) => profile(String(p.handle), `${p.handle} name`),
      "/v2/instagram/user/posts": listings({
        alpha: { "": page([listItem("A1", 1, 100)]) },
        bravo: { "": page([listItem("B1", 2, 50)]) },
      }),
      "/v1/instagram/post": posts({ TA: post("TA", 3, 10), TB: post("TB", 4, 20) }),
    },
    store: {
      accounts: [bravo, alpha],
      owners: [owner(alpha), owner(bravo)],
      lastFull: at(1),
      tracked: [trackedVideo("t-a", "TA", 3), trackedVideo("t-b", "TB", 4)],
    },
    // Bravo's profile and listing, alpha's profile, listing and first unlisted read.
    maxCredits: 5,
  }),
};

describe("instagram read golden: every paid read runInstagramCollector makes, per scenario", () => {
  it("matches __golden__/instagram-reads.json byte for byte", async () => {
    const out: Record<string, unknown> = {};
    for (const [name, scenario] of Object.entries(SCENARIOS)) out[name] = await record(scenario());
    const got = `${JSON.stringify(out, null, 2)}\n`;
    if (process.env.GOLDEN_UPDATE === "1") {
      mkdirSync(path.dirname(GOLDEN), { recursive: true });
      writeFileSync(GOLDEN, got);
    }
    expect(existsSync(GOLDEN), "missing src/lib/tracking/__golden__/instagram-reads.json").toBe(
      true,
    );
    const want = readFileSync(GOLDEN);
    // Per scenario first, so a mismatch names it and prints its diff; then the bytes.
    const wanted = JSON.parse(want.toString("utf8")) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(Object.keys(wanted));
    for (const name of Object.keys(out))
      expect(JSON.parse(JSON.stringify(out[name])), name).toEqual(wanted[name]);
    expect(got).toBe(want.toString("utf8"));
  });
});
