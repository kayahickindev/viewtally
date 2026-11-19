// Input hardening: link parsing, thumbnail hosts, signed links and CSV export.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { handleFromUrl, supabaseTrackingSource } from "./api/supabase-source";
import { parseLink } from "./links";
import { allowedThumbnailUrl, cacheThumbnails, type ThumbnailStore } from "./thumbnails";
import { videosCsv } from "./videos-page";
import type { VideoRow } from "./api/types";

describe("1. a malformed TikTok handle cannot break the catalog", () => {
  it("parseLink drops a handle that fails the handle rule from the handle and the stored link", () => {
    expect(parseLink("https://www.tiktok.com/@%ZZ/video/12345678")).toMatchObject({
      ok: true,
      kind: "video",
      handle: null,
      url: "https://www.tiktok.com/video/12345678",
    });
  });
  it("handleFromUrl never throws on a bad escape", () => {
    expect(() => handleFromUrl("https://www.tiktok.com/@%ZZ/video/12345678")).not.toThrow();
    expect(handleFromUrl("https://www.tiktok.com/@%ZZ/video/12345678")).toBeNull();
    expect(handleFromUrl("https://www.tiktok.com/@lima/video/1")).toBe("lima");
  });
});

describe("2. thumbnails are fetched only from platform CDNs over https", () => {
  it.each([
    ["https://p16-common-sign.tiktokcdn-us.com/tos/x~tplv.image?x-expires=1", true],
    ["https://p19-sign.tiktokcdn.com/obj/x.jpeg", true],
    ["https://scontent-iad3-1.cdninstagram.com/v/t51/x.jpg?oe=1", true],
    ["https://scontent.xx.fbcdn.net/v/t15/x.jpg", true],
    ["http://p16.tiktokcdn-us.com/x.jpg", false],
    ["file:///home/user/.ssh/id_rsa", false],
    ["https://192.168.12.1/admin.png", false],
    ["https://localhost:8136/x.png", false],
    ["https://evil.com/tiktokcdn.com.png", false],
    ["https://tiktokcdn.com.evil.com/x.png", false],
    ["https://user:pw@p16.tiktokcdn.com/x.png", false],
  ])("%s -> %s", (url, ok) => {
    expect(allowedThumbnailUrl(url)).toBe(ok);
  });

  const store = (sourceUrl: string): ThumbnailStore => ({
    pending: async () => [{ videoId: "v1", sourceUrl }],
    upload: vi.fn(async () => {}),
    markCached: vi.fn(async () => {}),
  });

  it("never fetches a link outside the allow-list", async () => {
    const fetchImage = vi.fn();
    const r = await cacheThumbnails("ws", store("file:///etc/hosts"), fetchImage);
    expect(fetchImage).not.toHaveBeenCalled();
    expect(r.failed).toEqual([{ videoId: "v1", reason: "link not allowed" }]);
  });

  it("stores only jpeg, png, webp, heic and avif, never svg", async () => {
    const svg = async () => ({
      ok: true,
      status: 200,
      contentType: "image/svg+xml",
      body: new ArrayBuffer(10),
    });
    const r = await cacheThumbnails("ws", store("https://p16.tiktokcdn.com/x"), svg);
    expect(r.failed).toEqual([{ videoId: "v1", reason: "not an allowed image (image/svg+xml)" }]);
  });
});

describe("3. signed thumbnail links stay inside the workspace", () => {
  it("signs only paths under {workspaceId}/", async () => {
    const createSignedUrls = vi.fn(async (paths: string[]) => ({
      data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}`, error: null })),
      error: null,
    }));
    const client = {
      schema: () => ({}),
      storage: { from: () => ({ createSignedUrls }) },
    } as unknown as SupabaseClient;
    const src = supabaseTrackingSource(client, "ws-a");
    const links = await src.thumbnailLinks!([
      "ws-a/v1.jpg",
      "ws-b/v2.jpg",
      "../ws-b/v3.jpg",
      "ws-a/../ws-b/v4.jpg",
    ]);
    expect(createSignedUrls).toHaveBeenCalledWith(["ws-a/v1.jpg"], 48 * 3600);
    expect([...links.keys()]).toEqual(["ws-a/v1.jpg"]);
  });
});

describe("4. the CSV never carries a live formula", () => {
  it("prefixes ' on text cells that start with = + - @, never on numbers", () => {
    const row = {
      id: "v",
      platform: "tiktok",
      url: "https://www.tiktok.com/video/1",
      caption: '=HYPERLINK("https://evil","x")',
      account: { id: null, username: "@evil" },
      uploadDay: null,
      firstSeenAt: "2026-10-01T00:00:00Z",
      lastRefreshedAt: null,
      lengthSec: null,
      sound: { name: "+cmd", link: null },
      trackingMode: "single",
      flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
      views: 10,
      viewsIgOnly: null,
      likes: null,
      comments: 0,
      shares: null,
      saves: null,
      engagement: 0,
      engagementRate: 0,
      metricsFrom: null,
      metricsTo: null,
      outlierMultiplier: 1,
      viralLabel: "",
      increase: { "1d": -2, "7d": 0, "14d": 0, "30d": 0 },
      day30: null,
      thumbnailUrl: null,
      collectionIds: [],
    } as VideoRow;
    const cells = videosCsv([row]).split("\r\n")[1];
    expect(cells.startsWith("'@evil,")).toBe(true);
    expect(cells).toContain(`"'=HYPERLINK(""https://evil"",""x"")"`);
    expect(cells).toContain(",'+cmd,");
    expect(cells).toContain(",-2.00,");
  });
});

describe("5. YouTube is not tracked yet", () => {
  it("reports YouTube links as not tracked instead of adding them", () => {
    expect(parseLink("https://youtube.com/shorts/dQw4w9WgXcQ")).toEqual({
      ok: false,
      reason: "YouTube is not tracked yet",
    });
    expect(parseLink("www.youtube.com/@SampleChannel")).toEqual({
      ok: false,
      reason: "YouTube is not tracked yet",
    });
  });
});
