// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, member, OTHER_WS, resetHarness, TOKEN, WS } from "@/test/route-harness";
import type { VideoMeta } from "@/lib/tracking/api/types";

const { sourceFor } = vi.hoisted(() => ({ sourceFor: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", async () => ({
  supabaseAdmin: (await import("@/test/route-harness")).admin,
}));
vi.mock("@supabase/supabase-js", async () => ({
  createClient: (await import("@/test/route-harness")).createClient,
}));
vi.mock("@/lib/tracking/api/supabase-source", () => ({ supabaseTrackingSource: sourceFor }));

import { memorySource } from "@/lib/tracking/api/memory-source";
import { Route as Accounts } from "@/routes/api/v1/accounts";
import { Route as AccountById } from "@/routes/api/v1/accounts.$id";
import { Route as Freshness } from "@/routes/api/v1/freshness";
import { Route as OverviewAccounts } from "@/routes/api/v1/overview.accounts";
import { Route as Duration } from "@/routes/api/v1/overview.duration";
import { Route as Series } from "@/routes/api/v1/overview.series";
import { Route as Summary } from "@/routes/api/v1/overview.summary";
import { Route as TopVideos } from "@/routes/api/v1/overview.top-videos";
import { Route as Virality } from "@/routes/api/v1/overview.virality";
import { Route as Sounds } from "@/routes/api/v1/sounds";
import { Route as Videos } from "@/routes/api/v1/videos";
import { Route as VideoDaily } from "@/routes/api/v1/videos.$id.daily";
import { Route as Day30 } from "@/routes/api/v1/videos.day30";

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

const source = () =>
  memorySource({
    today: "2026-10-10",
    now: "2026-10-10T12:00:00Z",
    videos: [video("v1", "2026-10-01"), video("v2", "2026-10-05")],
    accounts: [
      {
        id: "acc",
        platform: "tiktok",
        username: "creator",
        url: "https://www.tiktok.com/@creator",
        trackingWindow: "all",
        videosOnPlatform: 2,
        followers: 100,
        following: 1,
        followersInRange: null,
        lastRefreshedAt: null,
        flags: { removed: false, private: false },
      },
    ],
    readings: {
      v1: [
        ["2026-10-02", 100, 10, 1, 0, 0],
        ["2026-10-10", 500, 50, 5, 1, 1],
      ],
      v2: [["2026-10-06", 40, 4, 0, 0, 0]],
    },
  });

beforeEach(() => {
  resetHarness();
  sourceFor.mockReset();
  sourceFor.mockImplementation(() => source());
});

const q = (path: string, ws = WS) => `${path}${path.includes("?") ? "&" : "?"}workspaceId=${ws}`;

const routes: Array<[string, unknown, string, Record<string, string>?]> = [
  ["overview/series", Series, "/api/v1/overview/series?from=2026-10-01&to=2026-10-10"],
  ["overview/summary", Summary, "/api/v1/overview/summary?from=2026-10-01&to=2026-10-10"],
  ["overview/duration", Duration, "/api/v1/overview/duration"],
  ["overview/virality", Virality, "/api/v1/overview/virality"],
  ["overview/top-videos", TopVideos, "/api/v1/overview/top-videos?mode=total"],
  ["overview/accounts", OverviewAccounts, "/api/v1/overview/accounts"],
  ["videos", Videos, "/api/v1/videos?sort=views:desc"],
  ["videos/:id/daily", VideoDaily, "/api/v1/videos/v1/daily", { id: "v1" }],
  ["videos/day30", Day30, "/api/v1/videos/day30?uploadedFrom=2026-09-01&uploadedTo=2026-10-10"],
  ["accounts", Accounts, "/api/v1/accounts"],
  ["accounts/:id", AccountById, "/api/v1/accounts/acc", { id: "acc" }],
  ["sounds", Sounds, "/api/v1/sounds"],
  ["freshness", Freshness, "/api/v1/freshness"],
];

describe.each(routes)("GET /api/v1/%s", (_name, route, path, params) => {
  it("rejects anonymous callers before reading any data", async () => {
    const res = await call(route, "GET", { path: q(path), params });
    expect(res.status).toBe(401);
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("rejects users who are not members of the workspace", async () => {
    member(OTHER_WS);
    const res = await call(route, "GET", { path: q(path), token: TOKEN, params });
    expect(res.status).toBe(403);
    expect(sourceFor).not.toHaveBeenCalled();
  });

  it("answers members from their own workspace only", async () => {
    member();
    const res = await call(route, "GET", { path: q(path), token: TOKEN, params });
    expect(res.status).toBe(200);
    // The fifth argument, when present, is the fallback callback.
    expect(sourceFor.mock.calls[0].slice(0, 4)).toEqual([
      expect.anything(),
      WS,
      expect.any(Date),
      expect.any(Function),
    ]);
    expect(res.json).toHaveProperty("data");
  });
});

describe("request validation", () => {
  beforeEach(() => member());

  it.each([
    ["/api/v1/overview/series?from=2026-10-05", "from and to go together"],
    ["/api/v1/overview/series?from=2026-10-05&to=2026-10-01", "from is after to"],
    ["/api/v1/overview/series?from=10/01/2026&to=2026-10-05", "from must be a UTC day, YYYY-MM-DD"],
    ["/api/v1/videos?platforms=myspace", "unknown platform myspace"],
    ["/api/v1/videos?sort=password:desc", "cannot sort by password"],
    ["/api/v1/videos?limit=0", "limit must be a positive integer"],
    ["/api/v1/overview/top-videos?mode=best", "mode is gains or total"],
    ["/api/v1/videos/day30?uploadedFrom=2026-10-01", "uploadedFrom and uploadedTo are required"],
  ])("%s is a 400", async (path, message) => {
    const route = path.includes("top-videos")
      ? TopVideos
      : path.includes("day30")
        ? Day30
        : path.startsWith("/api/v1/videos")
          ? Videos
          : Series;
    const res = await call(route, "GET", { path: q(path), token: TOKEN });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: { message } });
  });

  it("an unknown video or account is a 404", async () => {
    const a = await call(VideoDaily, "GET", {
      path: q("/api/v1/videos/x/daily"),
      token: TOKEN,
      params: { id: "x" },
    });
    const b = await call(AccountById, "GET", {
      path: q("/api/v1/accounts/x"),
      token: TOKEN,
      params: { id: "x" },
    });
    expect([a.status, b.status]).toEqual([404, 404]);
  });
});

describe("responses", () => {
  beforeEach(() => member());

  it("series includes the day before the range and fills like the rollup", async () => {
    const res = await call(Series, "GET", {
      path: q("/api/v1/overview/series?from=2026-10-01&to=2026-10-06"),
      token: TOKEN,
    });
    const rows = (
      res.json as { data: Array<{ day: string; views: number; uploads: number; tracked: number }> }
    ).data;
    expect(rows.map((r) => [r.day, r.views, r.uploads, r.tracked])).toEqual([
      ["2026-09-30", 0, 0, 0],
      ["2026-10-01", 100, 1, 1], // backfilled to the upload day
      ["2026-10-02", 100, 0, 1],
      ["2026-10-03", 150, 0, 1], // 100 + 400 / 8, rounded down
      ["2026-10-04", 200, 0, 1],
      ["2026-10-05", 290, 1, 2], // v2 backfilled to its upload day: 250 + 40
      ["2026-10-06", 340, 0, 2],
    ]);
  });

  it("videos sorts with id as the last key and pages", async () => {
    const res = await call(Videos, "GET", {
      path: q("/api/v1/videos?sort=views:desc&limit=1"),
      token: TOKEN,
    });
    const body = res.json as {
      data: { rows: Array<{ id: string; views: number }>; total: number };
    };
    expect(body.data.total).toBe(2);
    expect(body.data.rows.map((r) => [r.id, r.views])).toEqual([["v1", 500]]);
  });

  it("video daily marks each row's method", async () => {
    const res = await call(VideoDaily, "GET", {
      path: q("/api/v1/videos/v1/daily?from=2026-10-01&to=2026-10-03"),
      token: TOKEN,
      params: { id: "v1" },
    });
    expect(
      (res.json as { data: Array<{ day: string; method: string }> }).data.map((r) => [
        r.day,
        r.method,
      ]),
    ).toEqual([
      ["2026-10-01", "backfill"],
      ["2026-10-02", "snapshot"],
      ["2026-10-03", "interpolated"],
    ]);
  });
});
