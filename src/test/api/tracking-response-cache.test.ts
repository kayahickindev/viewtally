// @vitest-environment node
// the /api/v1 response cache every instance shares (response-cache.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, db, member, OTHER_WS, resetHarness, state, TOKEN, WS } from "@/test/route-harness";
import type { VideoMeta } from "@/lib/tracking/api/types";

const { sourceFor, pending } = vi.hoisted(() => ({
  sourceFor: vi.fn(),
  pending: [] as Promise<unknown>[],
}));

vi.mock("@/integrations/supabase/client.server", async () => ({
  supabaseAdmin: (await import("@/test/route-harness")).admin,
}));
vi.mock("@supabase/supabase-js", async () => ({
  createClient: (await import("@/test/route-harness")).createClient,
}));
vi.mock("@/lib/tracking/api/supabase-source", () => ({ supabaseTrackingSource: sourceFor }));
vi.mock("@vercel/functions", () => ({ waitUntil: (p: Promise<unknown>) => pending.push(p) }));

import { memorySource } from "@/lib/tracking/api/memory-source";
import { clearRevalidation } from "@/lib/tracking/api/revalidate.server";
import {
  collectionViews,
  defaultViews,
  pageGroup,
  PLATFORMS_PART_ID,
  trackedViews,
  warmParts,
} from "@/lib/tracking/api/warm-plan";
import { apiUrl } from "@/lib/tracking/api/client";
import { scopeParams } from "@/lib/tracking/overview-data";
import { DEFAULT_VIDEO_SORT, videosQuery } from "@/lib/tracking/videos-page";
import { PAGE_SIZE } from "@/components/tracking/data-table/use-offset-infinite";
import { responseKey, warmToken } from "@/lib/tracking/api/response-cache";
import { FALLBACK_HEADER } from "@/lib/tracking/api/stale-refresh";
import { overviewDefaultRange, presetRange } from "@/lib/tracking/url-state";
import { paneDefaultRange } from "@/lib/tracking/video-pane";
import { Route as AccountById } from "@/routes/api/v1/accounts.$id";
import { Route as AccountsList } from "@/routes/api/v1/accounts";
import { Route as Summary } from "@/routes/api/v1/overview.summary";
import { Route as Virality } from "@/routes/api/v1/overview.virality";
import { Route as Series } from "@/routes/api/v1/overview.series";
import { Route as Duration } from "@/routes/api/v1/overview.duration";
import { Route as TopVideos } from "@/routes/api/v1/overview.top-videos";
import { Route as Videos } from "@/routes/api/v1/videos";
import { Route as Collections } from "@/routes/api/v1/videos.collections";
import { Route as Warm } from "@/routes/api/v1/warm";
import { Route as WarmDue } from "@/routes/api/cron/tracking-warm";
import { Route as Freshness } from "@/routes/api/v1/freshness";

const video = (id: string, uploadDay: string): VideoMeta => ({
  id,
  platform: "tiktok",
  accountId: "acc",
  username: "creator",
  url: `https://www.tiktok.com/@creator/video/${id}`,
  caption: null,
  uploadDay,
  firstSeenAt: `${uploadDay}T12:00:00Z`,
  lastRefreshedAt: "2026-10-10T06:00:00Z",
  lengthSec: 22,
  sound: { name: "original sound", link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
});

const source = (views = 500) =>
  memorySource({
    today: "2026-10-10",
    now: "2026-10-10T12:00:00Z",
    videos: [video("v1", "2026-10-01")],
    accounts: [
      {
        id: "acc",
        platform: "tiktok",
        username: "creator",
        url: "https://www.tiktok.com/@creator",
        trackingWindow: "all",
        videosOnPlatform: 1,
        followers: 100,
        following: 1,
        followersInRange: null,
        lastRefreshedAt: null,
        flags: { removed: false, private: false },
      },
    ],
    readings: { v1: [["2026-10-10", views, 50, 5, 1, 1]] },
  });

/** tracking_cache.responses and tracking.data_version(), as the migration defines them. */
const store = new Map<string, string>();
let version = 7;
let cap = 5000;
const calls: string[] = [];

beforeEach(() => {
  resetHarness();
  clearRevalidation();
  process.env.TRACKING_WARM_SECRET = "warm-secret";
  store.clear();
  pending.length = 0;
  calls.length = 0;
  version = 7;
  cap = 5000;
  process.env.API_CACHE_BUILD = "build-1";
  sourceFor.mockReset();
  sourceFor.mockImplementation(() => source());
  state.rpc = (name, args) => {
    calls.push(name);
    const a = args as Record<string, string>;
    if (name === "api_cache_get")
      return {
        data: [{ version, body: store.get(`${a.p_workspace_id}|${version}|${a.p_key}`) ?? null }],
        error: null,
      };
    if (name === "api_cache_lookup") {
      // The previous version's own body when the current one has none.
      const body = store.get(`${a.p_workspace_id}|${version}|${a.p_key}`) ?? null;
      const stale =
        body == null && !a.p_key.includes("|~page|")
          ? (store.get(`${a.p_workspace_id}|${version - 1}|${a.p_key}`) ?? null)
          : null;
      return {
        data: [
          { version, body, stale_version: stale == null ? null : version - 1, stale_body: stale },
        ],
        error: null,
      };
    }
    if (name === "api_cache_put") {
      if (Number(a.p_version) !== version) return { data: false, error: null };
      // The 5,000 cap counts every key not starting "~", claims included.
      const held = [...store.keys()].filter(
        (k) =>
          k.startsWith(`${a.p_workspace_id}|${a.p_version}|`) && !k.split("|")[2].startsWith("~"),
      );
      if (held.length >= cap) return { data: false, error: null };
      // Insert ... on conflict do nothing
      const k = `${a.p_workspace_id}|${a.p_version}|${a.p_key}`;
      if (!store.has(k)) store.set(k, a.p_body);
      return { data: true, error: null };
    }
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  };
});
afterEach(() => {
  delete process.env.API_CACHE_BUILD;
});

/** Stored response bodies, without page-group claims (keys starting "~"). */
const bodies = () => [...store.keys()].filter((k) => k.split("|")[4] !== "~page");
const claims = () => [...store.keys()].filter((k) => k.split("|")[4] === "~page");

const path = `/api/v1/overview/summary?from=2026-10-01&to=2026-10-10&workspaceId=${WS}`;
const get = async (p = path, token: string | null = TOKEN) => {
  const res = await call(Summary, "GET", { path: p, token });
  await Promise.all(pending.splice(0));
  return res;
};

describe("shared response cache", () => {
  it("stores a computed answer and serves it to the next request without reading data", async () => {
    member();
    const first = await get();
    expect(first.status).toBe(200);
    expect(bodies().some((k) => k.includes("|overview/summary|"))).toBe(true);
    expect(sourceFor).toHaveBeenCalled();

    sourceFor.mockClear();
    const second = await get();
    expect(second.text).toBe(first.text);
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("answers exactly the bytes Response.json({ data }) would", async () => {
    member();
    const miss = await get();
    const hit = await get();
    const direct = await (await import("@/lib/tracking/api/engine"))
      .createTrackingApi(source())
      .summary({ from: "2026-10-01", to: "2026-10-10" } as never);
    const expected = await Response.json({ data: direct }).text();
    expect(miss.text).toBe(expected);
    expect(hit.text).toBe(expected);
  });

  it("reads the version before any data, and stores under that version", async () => {
    member();
    sourceFor.mockImplementation(() => {
      calls.push("data");
      return source();
    });
    await get();
    expect(calls.indexOf("api_cache_get")).toBeLessThan(calls.indexOf("data"));
    expect([...store.keys()][0]).toMatch(new RegExp(`^${WS}\\|7\\|`));
  });

  it("a new data version is answered the previous one's body, marked stale, while its own is computed once", async () => {
    member();
    const before = await get();
    version = 8;
    sourceFor.mockClear();
    sourceFor.mockImplementation(() => source(900));
    const stale = await get();
    expect(stale.text).toBe(before.text);
    expect(stale.headers.get("x-tracking-stale")).toBe("7");
    expect(stale.headers.get("server-timing")).toContain("cache;desc=stale");
    // The background revalidation stored version 8's body: the next read is it.
    expect(sourceFor).toHaveBeenCalled();
    sourceFor.mockClear();
    const after = await get();
    expect(after.text).toContain("900");
    expect(after.headers.get("x-tracking-stale")).toBeNull();
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("never answers a body older than the previous data version", async () => {
    member();
    await get();
    version = 9;
    sourceFor.mockImplementation(() => source(900));
    const res = await get();
    expect(res.headers.get("x-tracking-stale")).toBeNull();
    expect(res.text).toContain("900");
  });

  it("stale reads of one page group revalidate it once, on one instance", async () => {
    member();
    // Version 7's Overview, stored.
    const q = `from=2026-10-01&to=2026-10-10&workspaceId=${WS}`;
    const routes = [Summary, Series, Virality, Duration] as const;
    for (const r of routes) await call(r, "GET", { path: `/api/v1/x?${q}`, token: TOKEN });
    await Promise.all(pending.splice(0));
    version = 8;
    let loads = 0;
    sourceFor.mockImplementation(() => {
      loads++;
      return source(900);
    });
    const answers = await Promise.all(
      routes.map((r) => call(r, "GET", { path: `/api/v1/x?${q}`, token: TOKEN })),
    );
    for (const a of answers) expect(a.headers.get("x-tracking-stale")).toBe("7");
    await Promise.all(pending.splice(0));
    // One holder computed each of the group's reads once, and marked it done.
    const group = pageGroup("overview/summary", new URLSearchParams(q))!;
    expect(loads).toBe(group.views.length);
    expect(claims().filter((k) => k.startsWith(`${WS}|8|`) && k.endsWith("|done"))).toHaveLength(1);
    for (const v of group.views) {
      const today = new Date().toISOString().slice(0, 10);
      const key = responseKey("build-1", today, v.route, {}, new URLSearchParams(v.query));
      expect(store.has(`${WS}|8|${key}`), v.route).toBe(true);
    }
  });

  it("never stores a body whose version moved while it was computed", async () => {
    member();
    sourceFor.mockImplementation(() => {
      version = 8; // a write commits after the lookup
      return source(900);
    });
    await get();
    expect(bodies()).toHaveLength(0);
  });

  it("checks membership before answering a stored body", async () => {
    member();
    await get();
    const anonymous = await get(path, null);
    expect(anonymous.status).toBe(401);
    expect(anonymous.text).not.toContain("views");
  });

  it("an unverified caller never reaches the cache", async () => {
    await get(path, null);
    await get(path, "not-a-token");
    expect(calls).not.toContain("api_cache_get");
  });

  it("never stores a search, typed letter by letter", async () => {
    member();
    await call(Videos, "GET", { path: `/api/v1/videos?search=cr&workspaceId=${WS}`, token: TOKEN });
    await Promise.all(pending.splice(0));
    expect(store.size).toBe(0);
  });

  it("code off Vercel never shares against the hosted database", async () => {
    process.env.SUPABASE_URL = "https://example-project.supabase.co";
    member();
    await get();
    expect(calls).not.toContain("api_cache_get");
  });

  it("keeps each workspace's entries apart", async () => {
    member();
    member(OTHER_WS);
    await get();
    sourceFor.mockClear();
    const before = bodies().filter((k) => k.startsWith(WS));
    await get(path.replace(WS, OTHER_WS));
    // Computed again for the other workspace: its whole page group, under its own id.
    expect(sourceFor).toHaveBeenCalled();
    expect(bodies().filter((k) => k.startsWith(OTHER_WS))).toHaveLength(before.length);
    expect(bodies().filter((k) => k.startsWith(WS))).toEqual(before);
  });

  it("a non-member's request for another workspace reads nothing from it", async () => {
    member();
    await get();
    const res = await get(path.replace(WS, OTHER_WS));
    expect(res.status).toBe(403);
  });

  it("keys every route param and query value, in any order", async () => {
    member();
    await call(AccountById, "GET", {
      path: `/api/v1/accounts/acc?workspaceId=${WS}`,
      token: TOKEN,
      params: { id: "acc" },
    });
    await call(Videos, "GET", {
      path: `/api/v1/videos?sort=views:desc&limit=1&workspaceId=${WS}`,
      token: TOKEN,
    });
    await Promise.all(pending.splice(0));
    sourceFor.mockClear();
    await call(Videos, "GET", {
      path: `/api/v1/videos?workspaceId=${WS}&limit=1&sort=views:desc`,
      token: TOKEN,
    });
    expect(sourceFor).not.toHaveBeenCalled();
    await call(Videos, "GET", {
      path: `/api/v1/videos?sort=views:desc&limit=2&workspaceId=${WS}`,
      token: TOKEN,
    });
    expect(sourceFor).toHaveBeenCalledTimes(1);
  });

  it("separates deployments, days, routes and params", () => {
    const q = new URLSearchParams({ workspaceId: WS, b: "2", a: "1|x" });
    const k = responseKey("d1", "2026-10-10", "videos", {}, q);
    expect(k).toBe("d1|2026-10-10|videos||a=1%7Cx&b=2");
    expect(responseKey("d2", "2026-10-10", "videos", {}, q)).not.toBe(k);
    expect(responseKey("d1", "2026-10-11", "videos", {}, q)).not.toBe(k);
    expect(responseKey("d1", "2026-10-10", "accounts/$id", { id: "a" }, q)).not.toBe(
      responseKey("d1", "2026-10-10", "accounts/$id", { id: "b" }, q),
    );
  });

  it("shares nothing without a deployment id", async () => {
    delete process.env.API_CACHE_BUILD;
    member();
    const res = await get();
    expect(res.status).toBe(200);
    expect(calls).not.toContain("api_cache_get");
    expect(store.size).toBe(0);
  });

  it("still answers when the cache cannot be read (migration not applied)", async () => {
    member();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.rpc = (name) => ({ data: null, error: { message: `missing ${name}`, code: "PGRST202" } });
    const res = await get();
    expect(res.status).toBe(200);
    warn.mockRestore();
  });

  it("never stores an answer the database fell back to under load", async () => {
    member();
    sourceFor.mockImplementation((...args: unknown[]) => {
      (args[4] as (() => void) | undefined)?.(); // supabase-source's onFallback
      return source();
    });
    const res = await get();
    expect(res.status).toBe(200);
    expect(bodies().filter((k) => k.includes("|overview/summary|"))).toEqual([]);
  });

  it("a fallback answer says so, cached or not; a lens answer does not", async () => {
    member();
    expect((await get()).headers.get(FALLBACK_HEADER)).toBeNull();
    store.clear();
    sourceFor.mockImplementation((...args: unknown[]) => {
      (args[4] as (() => void) | undefined)?.(); // supabase-source's onFallback
      return source();
    });
    // The memo'd path: a deployment id, so the answer would be stored.
    const memo = await get();
    expect(memo.headers.get(FALLBACK_HEADER)).toBe("1");
    expect(memo.headers.get("server-timing")).toContain("cache;desc=miss");
    // The plain path: no deployment id, nothing shared.
    delete process.env.API_CACHE_BUILD;
    const plain = await get();
    expect(plain.headers.get(FALLBACK_HEADER)).toBe("1");
    expect(plain.headers.get("server-timing")).toContain("cache;desc=off");
    expect(plain.json).toEqual(memo.json);
  });

  it("never stores an error", async () => {
    member();
    await get(`/api/v1/overview/summary?from=2026-10-05&workspaceId=${WS}`);
    expect(store.size).toBe(0);
  });
});

describe("page groups", () => {
  const today = () => new Date().toISOString().slice(0, 10);
  const scope = "from=2026-10-01&to=2026-10-10";
  const claimKey = () => `${WS}|7|build-1|${today()}|~page|overview|${scope}`;
  const bodyKey = (route: string, query: string) =>
    `${WS}|7|${responseKey("build-1", today(), route as never, {}, new URLSearchParams(query))}`;

  it("groups the Overview's reads at one scope, and only those", () => {
    const g = (route: string, q: string) =>
      pageGroup(route as never, new URLSearchParams(`workspaceId=${WS}&${q}`));
    expect(g("overview/summary", scope)?.id).toBe(`overview|${scope}`);
    expect(g("overview/top-videos", `${scope}&mode=total&limit=102`)?.id).toBe(`overview|${scope}`);
    expect(g("overview/summary", scope)?.views.map((v) => v.route)).toEqual([
      "overview/series",
      "overview/summary",
      "overview/virality",
      "overview/duration",
      "overview/top-videos",
      "overview/top-videos",
    ]);
    // All Time: no series or summary, as the page fires none.
    expect(g("overview/virality", "")?.views.map((v) => v.route)).not.toContain("overview/series");
    expect(g("accounts", "")?.id).toBe("accounts");
    expect(g("overview/accounts", "")?.id).toBe("accounts");
    expect(g("accounts", "sort=views:desc")).toBeNull();
    expect(g("videos", "")).toBeNull();
    // An invalid scope answers its own 400 and claims nothing.
    expect(g("overview/summary", "from=nope&to=2026-10-10")).toBeNull();
  });

  it("the first cold read computes its whole group on one instance; the others are then hits", async () => {
    member();
    await get();
    expect(store.get(claimKey())).toBeTruthy();
    for (const q of [`${scope}`, `${scope}&mode=total&limit=3`, `${scope}&mode=total&limit=102`])
      expect(bodies()).toContain(
        bodyKey(q.includes("mode") ? "overview/top-videos" : "overview/virality", q),
      );
    sourceFor.mockClear();
    const v = await call(Virality, "GET", {
      path: `/api/v1/overview/virality?${scope}&workspaceId=${WS}`,
      token: TOKEN,
    });
    const t = await call(TopVideos, "GET", {
      path: `/api/v1/overview/top-videos?${scope}&mode=total&limit=102&workspaceId=${WS}`,
      token: TOKEN,
    });
    expect([v.status, t.status]).toEqual([200, 200]);
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("a group's bodies are exactly the ones each read computes alone", async () => {
    member();
    await get();
    const grouped = new Map(bodies().map((k) => [k, store.get(k)]));
    expect(grouped.size).toBe(6);
    const routes = {
      "overview/series": Series,
      "overview/summary": Summary,
      "overview/virality": Virality,
      "overview/duration": Duration,
      "overview/top-videos": TopVideos,
    } as Record<string, unknown>;
    for (const [k, body] of grouped) {
      const [, , , , route, , q] = k.split("|");
      store.clear();
      process.env.API_CACHE_BUILD = "alone"; // a different build: nothing grouped or cached is reused
      const res = await call(routes[route], "GET", {
        path: `/api/v1/${route}?${q}&workspaceId=${WS}`,
        token: TOKEN,
      });
      process.env.API_CACHE_BUILD = "build-1";
      expect(res.text).toBe(`{"data":${body}}`);
    }
  });

  it("a filtered scope, a bad scope or an extra parameter claims nothing", async () => {
    member();
    await get(`/api/v1/overview/summary?${scope}&accountIds=acc&workspaceId=${WS}`);
    await get(`/api/v1/overview/summary?from=nope&to=2026-10-10&workspaceId=${WS}`);
    await get(`/api/v1/overview/summary?${scope}&x=1&workspaceId=${WS}`);
    expect(claims()).toEqual([]);
  });

  it("when the version's bodies are full, nobody claims or waits", async () => {
    member();
    cap = 0;
    const started = Date.now();
    const res = await get();
    expect(res.status).toBe(200);
    expect(claims()).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("a local build id never starts like a shared read's key", async () => {
    const { cacheBuild } = await import("@/lib/tracking/api/response-cache");
    process.env.API_CACHE_BUILD = "~catalog";
    expect(cacheBuild()).toBeNull();
  });

  it("a claim from another build or day is not this group's", async () => {
    member();
    store.set(`${WS}|7|build-0|${today()}|~page|overview|${scope}`, `${Date.now()}|old-build`);
    store.set(`${WS}|7|build-1|2026-01-01|~page|overview|${scope}`, `${Date.now()}|old-day`);
    const started = Date.now();
    expect((await get()).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(store.get(claimKey())).toMatch(/^\d+\|[0-9a-f-]{36}$/);
  });

  it("a read whose group another instance holds waits for its body and computes nothing", async () => {
    member();
    store.set(claimKey(), `${Date.now()}|someone-else`);
    const key = bodyKey("overview/summary", scope);
    setTimeout(() => store.set(key, '{"from":"the holder"}'), 250);
    const res = await get();
    expect(res.text).toBe('{"data":{"from":"the holder"}}');
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("stops waiting when the holder is done without its body (a fallback or failed read)", async () => {
    member();
    store.set(claimKey(), `${Date.now()}|someone-else`);
    setTimeout(() => store.set(`${claimKey()}|done`, "done"), 200);
    const started = Date.now();
    const res = await get();
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(sourceFor).toHaveBeenCalled();
  });

  it("the holder marks itself done once its own read and the rest of the group settle", async () => {
    member();
    await get();
    expect(store.get(`${claimKey()}|done`)).toBe("done");
    expect(bodies().filter((k) => !k.endsWith("|done"))).toHaveLength(6);
  });

  it("computes on its own when the holder's claim is past its wait", async () => {
    member();
    store.set(claimKey(), `${Date.now() - 15_000}|someone-else`);
    const started = Date.now();
    const res = await get();
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(sourceFor).toHaveBeenCalled();
  });

  it("stops waiting when the holder's time runs out, then computes", async () => {
    member();
    store.set(claimKey(), `${Date.now() - 14_400}|someone-else`);
    const res = await get();
    expect(res.status).toBe(200);
    expect(sourceFor).toHaveBeenCalled();
    expect(bodies()).toContain(bodyKey("overview/summary", scope));
  });

  it("a version that moves while it waits is computed at the new version, never answered from the old", async () => {
    member();
    store.set(claimKey(), `${Date.now()}|someone-else`);
    setTimeout(() => {
      version = 8;
    }, 150);
    sourceFor.mockImplementation(() => source(900));
    const res = await get();
    expect(res.text).toContain("900");
    expect(bodies().every((k) => k.split("|")[1] === "8")).toBe(true);
  });
});

describe("GET /api/v1/freshness", () => {
  const fresh = (ws = WS) =>
    call(Freshness, "GET", { path: `/api/v1/freshness?workspaceId=${ws}`, token: TOKEN });

  it("answers exactly what the engine answers, at this request's clock", async () => {
    member();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
    try {
      const res = await fresh();
      const direct = await (
        await import("@/lib/tracking/api/engine")
      )
        .createTrackingApi({ ...source(), now: "2026-10-10T12:00:00.000Z" }) // as supabase-source spells it
        .freshness();
      expect(res.text).toBe(await Response.json({ data: direct }).text());
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores its clock-free input once per version and computes the answer from it each time", async () => {
    member();
    vi.useFakeTimers({ toFake: ["Date"] });
    // The start of a 10-minute warm slot, so 3 minutes later is the same slot.
    vi.setSystemTime(Math.floor(Date.now() / 600_000) * 600_000 + 1_000);
    try {
      vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
      const first = await fresh();
      await Promise.all(pending.splice(0));
      expect(bodies().filter((k) => k.endsWith("|~freshness"))).toHaveLength(1);
      sourceFor.mockClear();
      vi.setSystemTime(new Date("2026-10-10T12:00:07Z"));
      const second = await fresh();
      expect(sourceFor).not.toHaveBeenCalled();
      expect(second.json.data.now).toBe("2026-10-10T12:00:07.000Z");
      expect(second.text).not.toBe(first.text);
      // The same input at the first clock answers the first bytes.
      vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
      expect((await fresh()).text).toBe(first.text);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new version reads the data again", async () => {
    member();
    await fresh();
    await Promise.all(pending.splice(0));
    version = 8;
    sourceFor.mockClear();
    // Answered from version 7's input, marked stale, and version 8's computed behind it.
    expect((await fresh()).headers.get("x-tracking-stale")).toBe("7");
    await Promise.all(pending.splice(0));
    expect(sourceFor).toHaveBeenCalled();
  });

  it("checks membership before reading the stored input", async () => {
    member();
    await fresh();
    await Promise.all(pending.splice(0));
    calls.length = 0;
    expect((await fresh(OTHER_WS)).status).toBe(403);
    expect(calls).not.toContain("api_cache_get");
  });
});

describe("a member's write", () => {
  it("warms the default views again in the background", async () => {
    member();
    db.tables["tracking.creator_accounts"] = () => ({ data: [], error: null });
    await call(Collections, "POST", {
      path: `/api/v1/videos/collections?workspaceId=${WS}`,
      token: TOKEN,
      body: { videoIds: ["v1"], collectionIds: [] },
    });
    await Promise.all(pending.splice(0));
    // Every default view, /freshness's input, the warm's claim and done
    // marker, and each part's claim and done marker.
    expect(calls.filter((c) => c === "api_cache_put").length).toBe(
      defaultViews("2026-10-10").length + 3 + 2 * warmParts("2026-10-10").length,
    );
  });
});

describe("defaultViews", () => {
  // The warm must build the ranges the presets ask for, or every load of them is cold.
  it("warms the Overview default and the Last 30 days preset exactly", () => {
    const today = "2026-10-30";
    const ranges = new Set(
      defaultViews(today)
        .filter((v) => v.query.from)
        .map((v) => `${v.query.from}..${v.query.to}`),
    );
    for (const r of [overviewDefaultRange(today), presetRange("last30", today)])
      expect(ranges).toContain(`${r.from}..${r.to}`);
  });
});

describe("POST /api/v1/warm", () => {
  const warm = (token: string | null, ws = WS) =>
    call(Warm, "POST", { path: `/api/v1/warm?workspaceId=${ws}`, token });

  it("only a holder of the warm secret may warm, and the secret itself never travels", async () => {
    expect((await warm(null)).status).toBe(401);
    expect((await warm(TOKEN)).status).toBe(401);
    expect((await warm("warm-secret")).status).toBe(401);
    expect((await warm(warmToken("another-key"))).status).toBe(401);
    // The service role key is not the warm secret.
    expect((await warm(warmToken("service-role"))).status).toBe(401);
    expect(store.size).toBe(0);
  });

  it("without a warm secret in the env, nobody may warm", async () => {
    delete process.env.TRACKING_WARM_SECRET;
    expect((await warm(warmToken(""))).status).toBe(401);
    expect((await warm(warmToken("undefined"))).status).toBe(401);
    expect(store.size).toBe(0);
  });

  it("computes every default view once, then finds them cached", async () => {
    const first = await warm(warmToken("warm-secret"));
    expect(first.status).toBe(200);
    const n = defaultViews("2026-10-10").length;
    expect(first.json).toEqual({
      data: { warmed: n, cached: 0, collections: 0, collectionViewsWarmed: 0 },
    });
    // And /freshness's input; the warm's claim and done marker are not
    // bodies, nor are each part's
    expect(bodies().length).toBe(n + 1);
    // And the marker that this warm computes collections
    expect(claims().length).toBe(3 + 2 * warmParts("2026-10-10").length);
    const again = await warm(warmToken("warm-secret"));
    expect(again.json).toEqual({
      data: { warmed: 0, cached: n, collections: 0, collectionViewsWarmed: 0 },
    });
  });

  it("never runs beside another warm of the same version", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    sourceFor.mockImplementation(() => {
      const s = source();
      return { ...s, catalog: () => gate.then(() => s.catalog()) };
    });
    const first = warm(warmToken("warm-secret"));
    await new Promise((r) => setTimeout(r, 20));
    const second = await warm(warmToken("warm-secret"));
    expect(second.json).toEqual({ data: { warmed: 0, cached: 0, busy: true } });
    release();
    const n = defaultViews("2026-10-10").length;
    const none = { collections: 0, collectionViewsWarmed: 0 };
    expect((await first).json).toEqual({ data: { warmed: n, cached: 0, ...none } });
    // A new version is warmed again.
    version = 8;
    expect((await warm(warmToken("warm-secret"))).json).toEqual({
      data: { warmed: n, cached: 0, ...none },
    });
  });

  it("warms each live collection's first visit with the keys the page asks for", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const ids = ["c-1", "c-2"];
    db.tables["tracking.collections"] = () => ({ data: ids.map((id) => ({ id })), error: null });
    const res = await warm(warmToken("warm-secret"));
    const per = collectionViews("c-1", today).length;
    expect(res.json.data).toMatchObject({ collections: 2, collectionViewsWarmed: 2 * per });
    // Each request the collection page sends, built by the page's own client
    // code, is a stored body.
    const filters = {
      collectionIds: ["c-2"],
      accountIds: [],
      platforms: [],
      range: overviewDefaultRange(today),
    };
    const params = scopeParams(filters)!;
    const videosTab = videosQuery({
      search: "",
      platforms: [],
      lens: null,
      day30: false,
      collectionIds: ["c-2"],
      sort: [{ id: "uploadDay", desc: true }],
      metrics: [],
      individualOnly: false,
      issues: [],
    });
    const urls = [
      apiUrl("overview/series", WS, params),
      apiUrl("overview/summary", WS, params),
      apiUrl("overview/virality", WS, params),
      apiUrl("overview/duration", WS, params),
      apiUrl("overview/top-videos", WS, { ...params, mode: "total", limit: "3" }),
      apiUrl("overview/top-videos", WS, { ...params, mode: "total", limit: "102" }),
      apiUrl("accounts", WS, { platforms: [], collectionIds: ["c-2"] }),
      apiUrl("videos", WS, { collectionIds: ["c-2"], offset: 0, limit: 1 }),
      apiUrl("videos", WS, { ...videosTab, offset: 0, limit: 100 }),
    ];
    expect(urls.length).toBe(per);
    for (const u of urls) {
      const url = new URL(u, "http://app.test");
      const route = url.pathname.replace("/api/v1/", "");
      const key = responseKey("build-1", today, route, {}, url.searchParams);
      expect(store.has(`${WS}|7|${key}`), u).toBe(true);
    }
  });

  it("a recovering run's warm before it writes covers the default views only", async () => {
    db.tables["tracking.collections"] = () => ({ data: [{ id: "c-1" }], error: null });
    const res = await call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}&views=default`,
      token: warmToken("warm-secret"),
    });
    expect(res.json.data).toMatchObject({ collections: 0, collectionViewsWarmed: 0 });
  });

  it("warms All Videos' first page and each tracked video's pane first, with the keys the page asks for", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const id = "0b5f7a3e-2c1d-4e8f-9a6b-1c2d3e4f5a6b";
    const res = await call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}&videoIds=${id}`,
      token: warmToken("warm-secret"),
    });
    expect(res.status).toBe(200);
    expect(res.json.data.firstWarmed).toBe(trackedViews([id], today).length);
    // Each request All Videos and the video pane send, built by their own client code.
    const page1 = videosQuery({
      search: "",
      platforms: [],
      lens: null,
      day30: false,
      collectionIds: [],
      sort: [{ id: "uploadDay", desc: true }],
      metrics: [],
      individualOnly: false,
      issues: [],
    });
    const pane = { videoIds: [id], ...paneDefaultRange(today) };
    const urls = [
      apiUrl("videos", WS, { ...page1, offset: 0, limit: 100 }),
      apiUrl("videos", WS, { videoIds: [id], offset: 0, limit: 1 }),
      apiUrl("overview/series", WS, pane),
      apiUrl("overview/summary", WS, pane),
    ];
    expect(urls.length).toBe(trackedViews([id], today).length);
    for (const u of urls) {
      const url = new URL(u, "http://app.test");
      const route = url.pathname.replace("/api/v1/", "");
      const key = responseKey("build-1", today, route, {}, url.searchParams);
      expect(store.has(`${WS}|7|${key}`), u).toBe(true);
    }
  });

  it("warms a tracked video's pane even while another warm holds the version", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    sourceFor.mockImplementation(() => {
      const s = source();
      return { ...s, catalog: () => gate.then(() => s.catalog()) };
    });
    const first = call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}`,
      token: warmToken("warm-secret"),
    });
    await new Promise((r) => setTimeout(r, 20));
    sourceFor.mockImplementation(() => source());
    const id = "0b5f7a3e-2c1d-4e8f-9a6b-1c2d3e4f5a6b";
    const tracked = await call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}&videoIds=${id}`,
      token: warmToken("warm-secret"),
    });
    expect(tracked.json.data).toMatchObject({ busy: true });
    expect(tracked.json.data.firstWarmed).toBeGreaterThanOrEqual(3);
    release();
    await first;
  });

  it("refuses video ids that are not ids", async () => {
    const res = await call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}&videoIds=x,y`,
      token: warmToken("warm-secret"),
    });
    expect(res.status).toBe(400);
    expect(store.size).toBe(0);
  });

  it("a warmed body is the one a member's request is answered with", async () => {
    await warm(warmToken("warm-secret"));
    member();
    sourceFor.mockClear();
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.parse(today) - 6 * 864e5).toISOString().slice(0, 10);
    const res = await get(`/api/v1/overview/summary?workspaceId=${WS}&from=${from}&to=${today}`);
    expect(res.status).toBe(200);
    expect(sourceFor).not.toHaveBeenCalled();
  });
});

describe("GET /api/cron/tracking-warm", () => {
  // The harness sends `Authorization: Bearer <token>`.
  const cron = (token: string | null) =>
    call(WarmDue, "GET", { path: `/api/cron/tracking-warm`, token });
  const SECRET = "cron-secret-of-at-least-32-characters"; // gitleaks:allow (test value)
  let runWriting = false;
  beforeEach(() => {
    process.env.CRON_SECRET = "cron-secret-of-at-least-32-characters"; // gitleaks:allow (test value)
    runWriting = false;
    const cacheRpc = state.rpc;
    state.rpc = (name, args) => {
      if (name === "tracked_workspaces") {
        calls.push(name);
        return { data: [WS], error: null };
      }
      if (name === "run_marks_pending") {
        calls.push(name);
        return { data: runWriting, error: null };
      }
      return cacheRpc(name, args);
    };
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("only Vercel cron, with CRON_SECRET, may call it", async () => {
    expect((await cron(null)).status).toBe(401);
    expect((await cron("wrong")).status).toBe(401);
    expect((await cron(warmToken("warm-secret"))).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await cron("undefined")).status).toBe(503);
    expect(store.size).toBe(0);
  });

  it("warms a version nobody warmed (a dead run's marks swept), then only looks", async () => {
    const auth = SECRET;
    const n = defaultViews(new Date().toISOString().slice(0, 10)).length;
    const first = await cron(auth);
    expect(first.status).toBe(200);
    expect(first.json).toEqual({
      data: { [WS]: { warmed: n, cached: 0, collections: 0, collectionViewsWarmed: 0 } },
    });
    calls.length = 0;
    sourceFor.mockClear();
    expect((await cron(auth)).json).toEqual({ data: { [WS]: "warm" } });
    expect(calls).toEqual(["run_marks_pending", "tracked_workspaces", "api_cache_get"]);
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("a warm whose instance stopped holds its version for 3 minutes, not 10", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // The start of a 10-minute warm slot, so 3 minutes later is the same slot.
    vi.setSystemTime(Math.floor(Date.now() / 600_000) * 600_000 + 1_000);
    try {
      // A claim stored, and its holder gone without a done marker.
      const today = new Date().toISOString().slice(0, 10);
      const slot = Math.floor(Date.now() / 600_000);
      store.set(`${WS}|7|build-1|${today}|~page|warm|${slot}`, `${Date.now()}|gone`);
      const auth = SECRET;
      expect((await cron(auth)).json.data[WS]).toEqual({ warmed: 0, cached: 0, busy: true });
      vi.setSystemTime(Date.now() + 181_000);
      expect((await cron(auth)).json.data[WS]).toMatchObject({ cached: 0 });
      // The warm that took over marks the version done, so no third warm runs beside it.
      expect(store.has(`${WS}|7|build-1|${today}|~page|warm|${slot}|done`)).toBe(true);
      expect((await cron(auth)).json.data[WS]).toBe("warm");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a version to the collector while its run writes", async () => {
    runWriting = true;
    const res = await cron(SECRET);
    expect(res.json).toEqual({ data: { skipped: "a collector run is writing" } });
    expect(store.size).toBe(0);
  });
});

describe("no cold page after a run", () => {
  const today = () => new Date().toISOString().slice(0, 10);
  const warmCall = (q: string) =>
    call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}${q}`,
      token: warmToken("warm-secret"),
    });

  it("before the migration, the cache reads exactly as before", async () => {
    member();
    const cacheRpc = state.rpc;
    state.rpc = (name, args) =>
      name === "api_cache_lookup"
        ? { data: null, error: { code: "PGRST202", message: "missing" } }
        : cacheRpc(name, args);
    const first = await get();
    sourceFor.mockClear();
    const second = await get();
    expect(second.text).toBe(first.text);
    expect(sourceFor).not.toHaveBeenCalled();
    version = 8;
    const third = await get();
    expect(third.headers.get("x-tracking-stale")).toBeNull();
    expect(sourceFor).toHaveBeenCalled();
  });

  it("/freshness answers the previous version's input, marked stale, and stores this one's once", async () => {
    member();
    const fresh = () =>
      call(Freshness, "GET", { path: `/api/v1/freshness?workspaceId=${WS}`, token: TOKEN });
    await fresh();
    await Promise.all(pending.splice(0));
    version = 8;
    sourceFor.mockClear();
    const [a, b] = await Promise.all([fresh(), fresh()]);
    expect(a.headers.get("x-tracking-stale")).toBe("7");
    expect(b.headers.get("x-tracking-stale")).toBe("7");
    await Promise.all(pending.splice(0));
    expect(store.has(`${WS}|8|build-1|${today()}|~freshness`)).toBe(true);
    const c = await fresh();
    expect(c.headers.get("x-tracking-stale")).toBeNull();
  });

  it("a stale read leaves its group to the warm that holds it", async () => {
    member();
    await get();
    await Promise.all(pending.splice(0));
    version = 8;
    const group = pageGroup("overview/summary", new URLSearchParams(path.split("?")[1]))!;
    store.set(`${WS}|8|build-1|${today()}|~page|${group.id}`, `${Date.now()}|the-warm`);
    sourceFor.mockClear();
    const res = await get();
    expect(res.headers.get("x-tracking-stale")).toBe("7");
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("the warm's parts come in priority order: Overview 7 d, All Videos page 1, ..., collections last", () => {
    const parts = warmParts("2026-10-31", ["c-1", "c-2"]);
    const week = pageGroup(
      "overview/series",
      new URLSearchParams({ from: "2026-10-25", to: "2026-10-31" }),
    )!;
    expect(parts[0].id).toBe(week.id);
    expect(parts[1].views).toEqual([
      { route: "videos", query: { sort: "uploadDay:desc", offset: "0", limit: "100" } },
    ]);
    expect(parts.slice(-2).map((p) => p.id)).toEqual(["collection|c-1", "collection|c-2"]);
    // Together they are exactly the default views and each collection's first visit.
    const all = parts.flatMap((p) => p.views);
    expect(all).toHaveLength(
      defaultViews("2026-10-31").length + 2 * collectionViews("c-1", "2026-10-31").length,
    );
    expect(Math.max(...parts.map((p) => p.views.length))).toBeLessThanOrEqual(9);
  });

  it("the warm answers each platform's summary over a range", async () => {
    member();
    const parts = warmParts(today());
    const part = parts.find((p) => p.id === PLATFORMS_PART_ID)!;
    expect(part.views).toHaveLength(6);
    // Its own part, no bigger than the largest it joins.
    expect(part.views.length).toBeLessThanOrEqual(
      Math.max(...parts.filter((p) => p !== part).map((p) => p.views.length)),
    );
    const range = overviewDefaultRange(today());
    await warmCall(`&part=${encodeURIComponent(PLATFORMS_PART_ID)}`);
    await Promise.all(pending.splice(0));
    const res = await get(
      `/api/v1/overview/summary?from=${range.from}&to=${range.to}&platforms=tiktok&workspaceId=${WS}`,
    );
    expect(res.headers.get("server-timing")).toContain("cache;desc=hit");
  });

  it("the split warm: a plan of part ids, then one small request per part", async () => {
    db.tables["tracking.collections"] = () => ({ data: [{ id: "c-1" }], error: null });
    const plan = await warmCall("&plan=1");
    expect(plan.status).toBe(200);
    const ids = plan.json.data.parts as string[];
    expect(ids).toEqual(warmParts(today(), ["c-1"]).map((p) => p.id));
    // The plan computes nothing; it holds the version's warm claim until &finish=1.
    expect(bodies()).toHaveLength(0);
    // The claim, and the marker that this warm computes collections.
    expect(claims()).toHaveLength(2);
    const first = await warmCall(`&part=${encodeURIComponent(ids[0])}`);
    expect(first.json.data).toEqual({ part: ids[0], warmed: 6, cached: 0 });
    // Only that part's views are stored, under its claim and done marker.
    expect(bodies().filter((k) => !k.endsWith("|done"))).toHaveLength(6);
    const coll = await warmCall(`&part=${encodeURIComponent("collection|c-1")}`);
    expect(coll.json.data).toMatchObject({ warmed: collectionViews("c-1", today()).length });
    expect((await warmCall(`&part=${encodeURIComponent(ids[0])}`)).json.data).toEqual({
      part: ids[0],
      warmed: 0,
      cached: 6,
    });
    expect((await warmCall("&part=collection%7Cnot-live")).status).toBe(400);
    expect((await warmCall("&part=whatever")).status).toBe(400);
    // Finish marks done only the claim this plan holds.
    const { claim } = plan.json.data as { claim: { key: string; version: string; nonce: string } };
    const finish = (c: typeof claim) =>
      warmCall(
        `&finish=1&claim=${encodeURIComponent(c.key)}&version=${c.version}&nonce=${encodeURIComponent(c.nonce)}`,
      );
    expect((await finish({ ...claim, nonce: "1|someone-else" })).json.data).toEqual({
      finished: false,
    });
    expect((await finish({ ...claim, key: "build-1|x|~page|overview|a" })).json.data).toEqual({
      finished: false,
    });
    expect(claims().some((k) => k.endsWith("|done") && k.includes("|~page|warm|"))).toBe(false);
    expect((await finish(claim)).json.data).toEqual({ finished: true });
    expect(claims().some((k) => k.endsWith("|done") && k.includes("|~page|warm|"))).toBe(true);
  });

  it("a stale read the warm never computes (a custom range) revalidates even while a warm runs", async () => {
    member();
    const custom = `/api/v1/overview/summary?from=2026-09-01&to=2026-09-20&workspaceId=${WS}`;
    await get(custom);
    await Promise.all(pending.splice(0));
    version = 8;
    await warmCall("&plan=1");
    sourceFor.mockClear();
    const res = await get(custom);
    expect(res.headers.get("x-tracking-stale")).toBe("7");
    expect(sourceFor).toHaveBeenCalled();
  });

  it("while a warm runs at the version, a stale read leaves its part to it; once done, revalidates", async () => {
    member();
    // Today's Overview 7 days: a part the warm computes.
    const week = new URLSearchParams(warmParts(today())[0].views[0].query);
    const p7 = `/api/v1/overview/summary?${week}&workspaceId=${WS}`;
    await get(p7);
    await Promise.all(pending.splice(0));
    version = 8;
    const { claim } = (await warmCall("&plan=1")).json.data as {
      claim: { key: string; version: string; nonce: string };
    };
    sourceFor.mockClear();
    const res = await get(p7);
    expect(res.headers.get("x-tracking-stale")).toBe("7");
    expect(sourceFor).not.toHaveBeenCalled();
    await warmCall(
      `&finish=1&claim=${encodeURIComponent(claim.key)}&version=${claim.version}&nonce=${encodeURIComponent(claim.nonce)}`,
    );
    // This instance trusts what it saw for 5 s.
    await get(p7);
    expect(sourceFor).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 5_001);
      await get(p7);
      expect(sourceFor).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a part another instance holds is left to it", async () => {
    const [week] = warmParts(today());
    store.set(`${WS}|7|build-1|${today()}|~page|${week.id}`, `${Date.now()}|a-reader`);
    const res = await warmCall(`&part=${encodeURIComponent(week.id)}`);
    expect(res.json.data).toEqual({ part: week.id, warmed: 0, cached: 0, held: true });
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("a part that fails never loses the others, and is tried once more", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const parts = warmParts(today());
    const viewsStored = () => {
      const stored = new Set(bodies());
      return parts.map((p) =>
        p.views.every((v) =>
          stored.has(
            `${WS}|7|${responseKey("build-1", today(), v.route, {}, new URLSearchParams(v.query))}`,
          ),
        ),
      );
    };
    // The first part's lookups fail once (statement timeouts on a busy database).
    const week = new URLSearchParams(parts[0].views[0].query).toString();
    const weekKeys = parts[0].views.filter((v) =>
      responseKey("build-1", today(), v.route, {}, new URLSearchParams(v.query)).includes(week),
    );
    let failures = weekKeys.length;
    const cacheRpc = state.rpc;
    state.rpc = (name, args) =>
      name === "api_cache_get" && (args as { p_key: string }).p_key.includes(week) && failures-- > 0
        ? { data: null, error: { message: "canceling statement due to statement timeout" } }
        : cacheRpc(name, args);
    const res = await warmCall("");
    expect(res.status).toBe(200);
    expect(res.json.data.failed).toBeUndefined();
    expect(viewsStored().every(Boolean)).toBe(true);

    // It keeps failing: only that part is missing, and the warm still answers.
    version = 8;
    failures = Infinity;
    const again = await warmCall("");
    expect(again.status).toBe(200);
    expect(again.json.data.failed).toEqual([parts[0].id]);
    version = 8;
    const stored = new Set(bodies());
    const at8 = (v: (typeof parts)[number]["views"][number]) =>
      stored.has(
        `${WS}|8|${responseKey("build-1", today(), v.route, {}, new URLSearchParams(v.query))}`,
      );
    expect(parts[0].views.some(at8)).toBe(false);
    expect(parts.slice(1).every((p) => p.views.every(at8))).toBe(true);
    warn.mockRestore();
  });
});

describe("cache edge cases", () => {
  const today = () => new Date().toISOString().slice(0, 10);
  const warmCall = (q: string) =>
    call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}${q}`,
      token: warmToken("warm-secret"),
    });

  it("a stale collection read waits only for a warm that computes collections", async () => {
    member();
    const [c] = ["c-1"];
    db.tables["tracking.collections"] = () => ({ data: [{ id: c }], error: null });
    const v = collectionViews(c, today())[0];
    const p = `/api/v1/${v.route}?${new URLSearchParams(v.query)}&workspaceId=${WS}`;
    await get(p);
    await Promise.all(pending.splice(0));
    version = 8;
    // The run start's warm (default views only) holds the version.
    await warmCall("&views=default&plan=1");
    sourceFor.mockClear();
    expect((await get(p)).headers.get("x-tracking-stale")).toBe("7");
    expect(sourceFor).toHaveBeenCalled();
  });
});

describe("the Last 30 days lists", () => {
  const today = () => new Date().toISOString().slice(0, 10);
  /**
   * What All Accounts (?from&to, no uploadedOnly: AllAccounts.tsx's
   * fetchAccountRows) and All Videos (?from&to: videosQuery with the default
   * sort, page 1) send on the Last 30 days preset, built by their own client code.
   */
  const pageUrls = (day: string) => {
    const range = presetRange("last30", day);
    const accounts = apiUrl("accounts", WS, {
      ...range,
      platforms: [],
      collectionIds: [],
      onlyUploadedInRange: undefined,
    });
    const videos = apiUrl("videos", WS, {
      ...videosQuery({
        search: "",
        platforms: [],
        lens: range,
        day30: false,
        collectionIds: [],
        sort: DEFAULT_VIDEO_SORT,
        metrics: [],
        individualOnly: false,
        issues: [],
      }),
      offset: 0,
      limit: PAGE_SIZE,
    });
    return { accounts, videos };
  };
  const keyOf = (u: string, day: string) => {
    const url = new URL(u, "http://app.test");
    return responseKey("build-1", day, url.pathname.replace("/api/v1/", ""), {}, url.searchParams);
  };
  const viewKeyOf = (v: { route: string; query: Record<string, string> }, day: string) =>
    responseKey("build-1", day, v.route, {}, new URLSearchParams(v.query));

  it("the warm's parts hold exactly the keys both pages ask for, right after the month", () => {
    for (const day of ["2026-10-31", "2026-03-01", "2027-01-15"]) {
      const parts = warmParts(day);
      const i = parts.findIndex((p) => p.id === "lists|last30");
      const month = pageGroup("overview/series", new URLSearchParams(presetRange("last30", day)))!;
      expect(parts[i - 1].id).toBe(month.id);
      const { accounts, videos } = pageUrls(day);
      expect(parts[i].views.map((v) => viewKeyOf(v, day)).sort()).toEqual(
        [keyOf(accounts, day), keyOf(videos, day)].sort(),
      );
      // The unscoped views keep their place for collectionViews and trackedViews.
      expect(trackedViews([], day)[0]).toEqual(parts[1].views[0]);
    }
  });

  it("a warm stores both pages' first answers", async () => {
    const res = await call(Warm, "POST", {
      path: `/api/v1/warm?workspaceId=${WS}`,
      token: warmToken("warm-secret"),
    });
    expect(res.status).toBe(200);
    const { accounts, videos } = pageUrls(today());
    for (const u of [accounts, videos])
      expect(store.has(`${WS}|7|${keyOf(u, today())}`), u).toBe(true);
  });

  it("a stale Accounts read revalidates both lists as one group", async () => {
    member();
    const { accounts, videos } = pageUrls(today());
    const open = () => call(AccountsList, "GET", { path: accounts, token: TOKEN });
    await open();
    await Promise.all(pending.splice(0));
    expect(store.has(`${WS}|7|${keyOf(videos, today())}`)).toBe(false);
    version = 8;
    const res = await open();
    expect(res.headers.get("x-tracking-stale")).toBe("7");
    await Promise.all(pending.splice(0));
    // The Videos page's answer came with it, under the part's claim.
    expect(store.has(`${WS}|8|${keyOf(accounts, today())}`)).toBe(true);
    expect(store.has(`${WS}|8|${keyOf(videos, today())}`)).toBe(true);
    expect(store.has(`${WS}|8|build-1|${today()}|~page|lists|last30|done`)).toBe(true);
  });
});
