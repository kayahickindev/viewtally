import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-headers", () => ({ authHeader: async () => ({ Authorization: "Bearer t" }) }));

import { apiGet, apiUrl, ApiError, freshnessTotals, toApiSort, type Freshness } from "./client";
import { queryClient } from "@/lib/query-client";

describe("tracking API client", () => {
  it("builds workspace-scoped URLs and skips empty params", () => {
    expect(
      apiUrl("videos", "w1", {
        platforms: ["instagram", "tiktok"],
        sort: "views:desc",
        search: "",
        from: undefined,
        offset: 0,
      }),
    ).toBe("/api/v1/videos?workspaceId=w1&platforms=instagram%2Ctiktok&sort=views%3Adesc&offset=0");
  });

  it("maps table sort levels to the API's fields and skips unsortable ones", () => {
    expect(
      toApiSort([
        { id: "viralPerformance", desc: true },
        { id: "caption", desc: false },
        { id: "account", desc: false },
      ]),
    ).toBe("outlierMultiplier:desc,caption:asc,username:asc");
    expect(toApiSort([{ id: "thumbnail", desc: true }])).toBeUndefined();
  });

  it("sends the session and surfaces the API's error message", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "cannot sort by caption" } }), {
          status: 400,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const err = (await apiGet("videos", "w1", { sort: "caption" }).catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("cannot sort by caption");
    expect(err.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/videos?workspaceId=w1&sort=caption", {
      headers: { Authorization: "Bearer t" },
    });
    vi.unstubAllGlobals();
  });

  it("unwraps the handler's { data } envelope", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ data: { rows: [], total: 3817 } }));
    expect(await apiGet("videos", "w1")).toEqual({ rows: [], total: 3817 });
    vi.unstubAllGlobals();
  });

  it("sums freshness over platforms and keeps the latest refresh", () => {
    const f = {
      platforms: [
        {
          platform: "tiktok",
          accounts: 1,
          videos: 10,
          staleVideos: 1,
          lastRefreshedAt: "2026-10-28T20:00:00Z",
        },
        {
          platform: "instagram",
          accounts: 1,
          videos: 5,
          staleVideos: 2,
          lastRefreshedAt: "2026-10-28T22:00:00Z",
        },
        { platform: "facebook", accounts: 1, videos: 2, staleVideos: 2, lastRefreshedAt: null },
      ],
    } as unknown as Freshness;
    expect(freshnessTotals(f)).toEqual({
      videos: 17,
      staleVideos: 5,
      lastRefreshedAt: "2026-10-28T22:00:00Z",
    });
  });

  it("asks the page's tracking queries again after a stale answer, until the new numbers land", async () => {
    vi.useFakeTimers();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const answer = (stale: boolean) =>
      new Response(JSON.stringify({ data: { n: stale ? 1 : 2 } }), {
        headers: stale ? { "x-tracking-stale": "41" } : {},
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(false)),
    );
    await apiGet("overview/summary", "w1");
    vi.advanceTimersByTime(30_000);
    expect(invalidate).not.toHaveBeenCalled();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(true)),
    );
    expect(await apiGet("overview/summary", "w1")).toEqual({ n: 1 });
    vi.advanceTimersByTime(2_000);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["tracking-api"], refetchType: "active" });
    invalidate.mockRestore();
    vi.useRealTimers();
  });
});
