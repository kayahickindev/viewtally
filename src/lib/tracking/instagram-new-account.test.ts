// @vitest-environment node
/// <reference types="vitest/globals" />
/* global describe, it, expect */
// A newly tracked Instagram account on a fresh database starts unverified
// (the column default, and what the insert guard forces for a member). Its
// first collector run, against a local ScrapeCreators fixture server, settles
// the basis and stores reads whose views count.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll } from "vitest";
import { runInstagramCollector } from "./meta-collector";
import { scrapeCreatorsClient } from "./scrapecreators";
import { DEFAULT_VIEWS_BASIS, isUnverified } from "./views-basis";
import { memoryStore } from "./__fixtures__/collector-fakes";

const NOW = new Date("2026-10-28T12:00:00Z");
const secs = (daysAgo: number) => Math.floor((NOW.getTime() - daysAgo * 86_400_000) / 1000);

/** What the fixture answers; `adLibrary` switches the cross-post search between "no page" and a server error. */
let adLibrary: "empty" | "error" = "empty";
const calls: string[] = [];

function answer(path: string): { status: number; body: object } {
  const paid = { credits_charged: 1, credits_remaining: 20_000 };
  if (path === "/v1/instagram/profile")
    return {
      status: 200,
      body: {
        ...paid,
        data: {
          user: {
            id: "1",
            username: "new_creator",
            full_name: "New Creator",
            edge_followed_by: { count: 100 },
            edge_follow: { count: 1 },
            edge_owner_to_timeline_media: { count: 2 },
          },
        },
      },
    };
  if (path === "/v2/instagram/user/posts")
    return {
      status: 200,
      body: {
        ...paid,
        more_available: false,
        items: [
          ["R1", 1, 1_000],
          ["R2", 3, 2_500],
        ].map(([code, daysAgo, plays]) => ({
          code,
          product_type: "clips",
          taken_at: secs(daysAgo as number),
          play_count: plays,
          ig_play_count: plays,
          like_count: 50,
          comment_count: 5,
          video_duration: 20,
          user: { username: "new_creator" },
        })),
      },
    };
  if (path === "/v1/facebook/adLibrary/search/companies")
    return adLibrary === "empty"
      ? { status: 200, body: { ...paid, searchResults: [] } }
      : { status: 500, body: { error: "fixture: search down" } };
  return { status: 404, body: { error: `no fixture for ${path}` } };
}

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    calls.push(url.pathname);
    const { status, body } = answer(url.pathname);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** The real client, its requests sent to the fixture server instead of the API. */
const client = () =>
  scrapeCreatorsClient({
    key: "fixture",
    maxCredits: 100,
    sleep: async () => {},
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return fetch(new URL(url.pathname + url.search, base), init);
    },
  });

/** A freshly tracked account as the store reads it: no profile, never checked, the default basis. */
const freshStore = () =>
  memoryStore({
    accounts: [{ id: "acc-new", handle: "new_creator", externalId: null }],
    owners: [
      {
        id: "acc-new",
        handle: "new_creator",
        profileId: null,
        profileUrl: null,
        checkedAt: null,
        viewsBasis: DEFAULT_VIEWS_BASIS,
      },
    ],
    lastFull: null,
  });

describe("a newly tracked Instagram account", () => {
  it("starts unverified", () => {
    expect(DEFAULT_VIEWS_BASIS).toBe("unverified");
    expect(isUnverified(null)).toBe(true);
  });

  it("with no Facebook page found, becomes Instagram-only on its first run and its reads carry views", async () => {
    adLibrary = "empty";
    calls.length = 0;
    const { store, state } = freshStore();
    const result = await runInstagramCollector(store, client(), { now: () => NOW });

    expect(result.status).toBe("ok");
    expect(result.counts.errors).toEqual([]);
    expect(calls).toContain("/v1/facebook/adLibrary/search/companies");
    expect(state.owners[0]).toMatchObject({ viewsBasis: "instagram_only", checkedAt: NOW });
    // Every stored read has views: the figure video_daily, the API and the
    // overview sum (the rollup counts an instagram_only account's reads).
    const views = state.snapshots.map((s) => [s.video.externalId, s.video.views]);
    expect(views).toEqual([
      ["R1", 1_000],
      ["R2", 2_500],
    ]);
    expect(state.snapshots.every((s) => s.video.views === s.video.viewsIgOnly)).toBe(true);
  });

  it("stays unverified, views left null, while the cross-post search cannot answer", async () => {
    adLibrary = "error";
    calls.length = 0;
    const { store, state } = freshStore();
    const result = await runInstagramCollector(store, client(), { now: () => NOW });

    expect(result.counts.errors.some((e) => e.includes("crosspost search"))).toBe(true);
    expect(state.owners[0]).toMatchObject({ viewsBasis: "unverified", checkedAt: null });
    expect(state.snapshots.map((s) => s.video.views)).toEqual([null, null]);
    expect(state.snapshots.map((s) => s.video.viewsIgOnly)).toEqual([1_000, 2_500]);

    // The next run searches again and, answered, settles it.
    adLibrary = "empty";
    await runInstagramCollector(store, client(), { now: () => NOW });
    expect(state.owners[0].viewsBasis).toBe("instagram_only");
    expect(state.snapshots.slice(-2).map((s) => s.video.views)).toEqual([1_000, 2_500]);
  });
});
