/// <reference types="vitest/globals" />
/* global describe, it, expect */
import fx from "./__fixtures__/scrapecreators-2026-10-28.json";
import {
  CREDIT_CAPS,
  CreditCapError,
  combine,
  findCrosspost,
  parseAdLibraryMatches,
  parseFbPost,
  parseFbProfile,
  parseFbReelsPage,
  parseIgPost,
  parseIgPostsPage,
  parseIgProfile,
  parseTikTokVideo,
  restrictionOf,
  ScHttpError,
  scrapeCreatorsClient,
  type FbReel,
} from "./scrapecreators";

describe("Instagram parsers", () => {
  it("reads a posts page: reels only, Instagram-only counts, next cursor", () => {
    const page = parseIgPostsPage(fx.igPosts, "charlie_creator");
    expect(page.reels.length).toBeGreaterThan(0);
    const r = page.reels[0];
    expect(r.externalId).toBe("CReel000002");
    expect(r.url).toBe("https://www.instagram.com/reel/CReel000002");
    expect(r.uploadedAt).toBe("2026-06-11T14:15:12.000Z");
    expect(r.views).toBe(85000);
    expect(r.viewsIgOnly).toBe(85000);
    expect(r.likes).toBe(2800);
    expect(r.comments).toBe(2100);
    expect(r.durationSeconds).toBeCloseTo(94.3147, 3);
    expect(r.sound).toBe("Original audio");
    expect(r.thumbnailUrl).toBe("https://scontent.cdninstagram.com/ig-cover.jpg");
    expect(page.nextMaxId).toBeTruthy();
    expect(page.uploadedAt.length).toBe(fx.igPosts.items.length);
  });

  it("skips photos and stops paging when nothing more is available", () => {
    const page = parseIgPostsPage(
      {
        more_available: false,
        next_max_id: "x",
        items: [{ code: "P", product_type: "feed", taken_at: 1790000000 }],
      },
      "h",
    );
    expect(page.reels).toEqual([]);
    expect(page.uploadedAt).toEqual([new Date(1790000000 * 1000).toISOString()]);
    expect(page.nextMaxId).toBeNull();
  });

  it("reads a single reel", () => {
    const r = parseIgPost(fx.igPost)!;
    expect(r.externalId).toBe("CReel000007");
    expect(r.handle).toBe("charlie_creator");
    expect(r.views).toBe(28000);
    expect(r.viewsIgOnly).toBe(28000);
    expect(r.durationSeconds).toBe(146.47);
    expect(r.uploadedAt).toBe("2026-10-21T00:15:07.000Z");
    expect(r.thumbnailUrl).toBe("https://scontent.cdninstagram.com/ig-post.jpg");
  });

  it("reads a profile", () => {
    expect(parseIgProfile(fx.igProfile)).toMatchObject({
      userId: "1000000001",
      handle: "lima.creator",
      name: "Lima",
      followers: 28000,
      following: 49,
      videoCount: 600,
    });
  });
});

describe("Facebook parsers", () => {
  it("reads a reels page with the rounded badge and the next cursor", () => {
    const page = parseFbReelsPage(fx.fbReels);
    expect(page.reels).toHaveLength(10);
    const r = page.reels.find((x) => x.externalId === "1083900000000001")!;
    expect(r.url).toBe("https://www.facebook.com/reel/1083900000000001");
    expect(r.durationSeconds).toBe(146.47);
    expect(r.uploadedAt).toBe("2026-10-21T00:15:09.000Z");
    expect(r.thumbnailUrl).toBe("https://scontent.xx.fbcdn.net/fb-reel.jpg");
    expect(page.next).toEqual({ next_page_id: "p2", cursor: "c1" });
    expect(parseFbReelsPage({ reels: [] }).next).toBeNull();
  });

  it("reads exact counts from the detail call", () => {
    expect(parseFbPost(fx.fbPost, "1083900000000001")).toMatchObject({
      views: 32000,
      likes: 1000,
      comments: 42,
      shares: 140,
      durationSeconds: 146.47,
      thumbnailUrl: "https://scontent.xx.fbcdn.net/fb-post.jpg",
    });
    // Comment_count is null on a reel with no comments.
    expect(
      parseFbPost({ view_count: 900, like_count: 3, comment_count: null }, "1")!.comments,
    ).toBe(0);
    expect(parseFbPost({}, "1")).toBeNull();
  });

  it("reads a profile and the Ad Library matches for an Instagram handle", () => {
    expect(parseFbProfile(fx.fbProfile)).toMatchObject({
      userId: "61500000000001",
      followers: 490000,
    });
    // Only the page whose linked Instagram is exactly the handle, not look-alikes.
    expect(parseAdLibraryMatches(fx.adLibrary, "Julietcreator")).toEqual(["1044900000000001"]);
    expect(parseAdLibraryMatches(fx.adLibrary, "mike.creator")).toEqual([]);
  });
});

describe("cross-post pairing", () => {
  const reels = parseFbReelsPage(fx.fbReels).reels;
  const ig = parseIgPost(fx.igPost)!;

  it("pairs the Facebook reel Meta created 2 seconds after the Instagram reel", () => {
    expect(findCrosspost(ig, reels)?.externalId).toBe("1083900000000001");
  });

  it("never pairs a Facebook reel made before the Instagram one (a separate upload)", () => {
    const earlier: FbReel = { ...reels[3], uploadedAt: "2026-10-21T00:13:00.000Z" };
    expect(findCrosspost(ig, [earlier])).toBeNull();
  });

  it("needs the same length within 0.1 s and at most 120 seconds", () => {
    expect(findCrosspost(ig, [{ ...reels[3], durationSeconds: 146.6 }])).toBeNull();
    // A real cross-post can differ by a few hundredths of a second.
    expect(findCrosspost(ig, [{ ...reels[3], durationSeconds: 146.526 }])).not.toBeNull();
    expect(findCrosspost(ig, [{ ...reels[3], uploadedAt: "2026-10-21T00:17:30.000Z" }])).toBeNull();
    expect(
      findCrosspost(ig, [{ ...reels[3], uploadedAt: "2026-10-21T00:17:00.000Z" }]),
    ).not.toBeNull();
  });

  it("takes the earliest when the creator also re-uploaded within two minutes", () => {
    const later = { ...reels[3], externalId: "manual", uploadedAt: "2026-10-21T00:16:55.000Z" };
    expect(findCrosspost(ig, [later, reels[3]])?.externalId).toBe("1083900000000001");
  });

  it("adds Facebook to views, likes and comments and keeps the Instagram-only split", () => {
    // 28,000 on Instagram plus 32,000 on Facebook.
    const fb = parseFbPost(fx.fbPost, "1083900000000001")!;
    const both = combine(ig, fb);
    expect(both.views).toBe(60000);
    expect(both.viewsIgOnly).toBe(28000);
    expect(both.likes).toBe(ig.likesIgOnly! + 1000);
    expect(both.comments).toBe(ig.commentsIgOnly! + 42);
    expect(combine(ig, null)).toBe(ig);
  });
});

describe("TikTok paid read", () => {
  it("reads exact counts and finds no hiding flag on an ordinary video", () => {
    const read = parseTikTokVideo(fx.tiktokVideo)!;
    expect(read.video).toMatchObject({
      externalId: "7700900000000000001",
      views: 700,
      likes: 34,
      comments: 1,
      shares: 1,
      saves: 10,
    });
    expect(read.flags).toEqual([]);
  });

  it("names what can hide a video from the public reads", () => {
    const body = {
      aweme_detail: {
        aweme_id: "1",
        is_top: 1,
        image_post_info: { images: [] },
        status: { private_status: 1, in_reviewing: true },
        geofencing_regions: ["US"],
        statistics: { play_count: 5 },
      },
    };
    expect(parseTikTokVideo(body)!.flags).toEqual([
      "pinned",
      "slideshow",
      "private",
      "under review",
      "region-limited",
    ]);
    expect(parseTikTokVideo({})).toBeNull();
  });
});

describe("client", () => {
  const ok = (charged: number) =>
    new Response(JSON.stringify({ success: true, credits_charged: charged }), { status: 200 });

  it("counts credits and stops at the cap", async () => {
    let calls = 0;
    const sc = scrapeCreatorsClient({
      key: "k",
      maxCredits: 2,
      fetch: (async () => {
        calls++;
        return ok(1);
      }) as typeof fetch,
    });
    await sc.get("/a", {});
    await sc.get("/a", { x: "1", y: null });
    await expect(sc.get("/a", {})).rejects.toBeInstanceOf(CreditCapError);
    expect(calls).toBe(2);
    expect(sc.creditsUsed()).toBe(2);
    // The run log names where the credits went.
    expect(sc.creditsByRoute?.()).toEqual({ "/a": 2 });
  });

  // About 59 tracked TikToks are above 1M views and 17 more of
  // Juliet's are close; each needs one exact read a run. At 100 a weekly sweep
  // ran out and fell back to rounded counts and no missed-video reads.
  it("lets one TikTok run make 200 paid reads", async () => {
    let calls = 0;
    const sc = scrapeCreatorsClient({
      key: "k",
      maxCredits: CREDIT_CAPS.tiktok,
      fetch: (async () => {
        calls++;
        return ok(1);
      }) as typeof fetch,
    });
    for (let i = 0; i < 200; i++) await sc.get("/v2/tiktok/video", { url: String(i) });
    expect(calls).toBe(200);
    await expect(sc.get("/v2/tiktok/video", {})).rejects.toBeInstanceOf(CreditCapError);
  });

  it("stops paid reads once the balance falls below the floor, loudly", async () => {
    let calls = 0;
    const sc = scrapeCreatorsClient({
      key: "k",
      maxCredits: 100,
      fetch: (async () => {
        calls++;
        return new Response(
          JSON.stringify({ success: true, credits_charged: 1, credits_remaining: 4_999 }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(sc.creditsRemaining?.()).toBeNull();
    await sc.get("/a", {});
    // The balance the health step's credit runway reads.
    expect(sc.creditsRemaining?.()).toBe(4_999);
    const err = await sc.get("/a", {}).catch((e: Error) => e);
    expect(err).toBeInstanceOf(CreditCapError);
    expect(String(err)).toContain(
      "LOW CREDITS: ScrapeCreators balance 4999 is below the 5000 floor",
    );
    expect(calls).toBe(1);
  });

  it("retries once on a server error and reports a failure without the key", async () => {
    const urls: string[] = [];
    const sc = scrapeCreatorsClient({
      key: "secret-key",
      maxCredits: 10,
      sleep: async () => {},
      fetch: (async (u: URL) => {
        urls.push(String(u));
        return new Response(JSON.stringify({ success: false, message: "upstream" }), {
          status: 502,
        });
      }) as unknown as typeof fetch,
    });
    const err = await sc.get("/v1/x", { handle: "h" }).catch((e: Error) => e);
    expect(String(err)).toContain("HTTP 502: upstream");
    expect(String(err)).not.toContain("secret-key");
    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe("https://api.scrapecreators.com/v1/x?handle=h");
  });
});

describe("restrictionOf", () => {
  const e403 = (m: string) => new ScHttpError(`/v1/instagram/post HTTP 403: ${m}`, 403);
  it("names the restriction ScrapeCreators gives with its 403", () => {
    expect(
      restrictionOf(
        e403(
          "Shoot it looks like the post is age restricted :( We only scrape public data, so we sadly can't scrape this :( You will not be charged any credits for this.",
        ),
      ),
    ).toBe("age restricted");
    expect(restrictionOf(e403("This content is not available in your country"))).toBe(
      "region restricted",
    );
    expect(restrictionOf(e403("You must log in to see this post"))).toBe("login required");
  });
  it("is null for anything else", () => {
    expect(restrictionOf(e403("forbidden"))).toBeNull();
    // An account-level 403, or a private post, is not the reel's restriction.
    expect(
      restrictionOf(e403("Your plan does not include this route, log in to upgrade")),
    ).toBeNull();
    expect(restrictionOf(e403("This account is private"))).toBeNull();
    expect(restrictionOf(e403("Invalid country code"))).toBeNull();
    expect(restrictionOf(new ScHttpError("HTTP 404: age restricted", 404))).toBeNull();
    expect(restrictionOf(new Error("age restricted"))).toBeNull();
  });
});
