/// <reference types="vitest/globals" />
/* global describe, it, expect */
import {
  listingReachesCutoff,
  parseListing,
  parseProfilePage,
  parseVideoPage,
  type TikTokVideo,
} from "./tiktok";

// Shapes and values as read logged out on 2026-10-28 (novembercreator).
const page = (scope: unknown) =>
  `<html><head></head><body>${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(
    { __DEFAULT_SCOPE__: scope },
  )}</script></body></html>`;

const PROFILE = page({
  "webapp.user-detail": {
    statusCode: 0,
    userInfo: {
      user: { id: "7655900000000000001", uniqueId: "novembercreator", secUid: "MS4w" },
      stats: {
        followerCount: 189,
        followingCount: 18,
        heart: 36400,
        heartCount: 36400,
        videoCount: 139,
      },
      statsV2: {
        followerCount: "189",
        followingCount: "18",
        heart: "36379",
        heartCount: "36379",
        videoCount: "139",
      },
    },
  },
});

const VIDEO = page({
  "webapp.video-detail": {
    statusCode: 0,
    itemInfo: {
      itemStruct: {
        id: "7700900000000000001",
        createTime: "1792892060",
        desc: "Do you think you’re meant for more? #more",
        author: { uniqueId: "novembercreator", id: "7655900000000000001" },
        video: {
          duration: 48,
          cover: "https://p16.tiktokcdn-us.com/cover-a.image?x-expires=1793404800",
        },
        music: { title: "Originalton" },
        stats: {
          diggCount: 34,
          shareCount: 1,
          commentCount: 1,
          playCount: 710,
          collectCount: "10",
        },
        statsV2: {
          diggCount: "34",
          shareCount: "1",
          commentCount: "1",
          playCount: "710",
          collectCount: "10",
        },
      },
    },
  },
});

describe("parseProfilePage", () => {
  it("reads the exact counts from statsV2", () => {
    expect(parseProfilePage(PROFILE)).toEqual({
      ok: true,
      value: {
        userId: "7655900000000000001",
        handle: "novembercreator",
        followers: 189,
        following: 18,
        likesTotal: 36379,
        videoCount: 139,
      },
    });
  });

  it("reports a missing user as not_found", () => {
    expect(parseProfilePage(page({ "webapp.user-detail": { statusCode: 10221 } }))).toEqual({
      ok: false,
      reason: "not_found",
      statusCode: 10221,
    });
  });

  it("reports a short page without the JSON as blocked", () => {
    expect(parseProfilePage("<html>captcha</html>")).toEqual({ ok: false, reason: "blocked" });
  });
});

describe("parseVideoPage", () => {
  it("reads all five counts, upload time and metadata", () => {
    const r = parseVideoPage(VIDEO);
    expect(r).toEqual({
      ok: true,
      value: {
        externalId: "7700900000000000001",
        handle: "novembercreator",
        url: "https://www.tiktok.com/@novembercreator/video/7700900000000000001",
        uploadedAt: "2026-10-25T01:34:20.000Z",
        caption: "Do you think you’re meant for more? #more",
        durationSeconds: 48,
        sound: "Originalton",
        thumbnailUrl: "https://p16.tiktokcdn-us.com/cover-a.image?x-expires=1793404800",
        views: 710,
        likes: 34,
        comments: 1,
        shares: 1,
        saves: 10,
      },
    });
  });

  it("reports a removed video as not_found", () => {
    expect(parseVideoPage(page({ "webapp.video-detail": { statusCode: 10204 } }))).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("parseListing", () => {
  const listing = JSON.stringify({
    id: "MS4w",
    entries: [
      {
        id: "7701900000000000002",
        timestamp: 1793217812,
        view_count: 57,
        like_count: 4,
        comment_count: 1,
        repost_count: 0,
        save_count: 2,
        duration: 33,
        title: "Are you doing this?…",
        description: "Are you doing this? full caption",
        track: "original sound",
        uploader: "novembercreator",
        // Yt-dlp's order; the static cover is the one a row shows.
        thumbnails: [
          { id: "dynamicCover", url: "https://p19.tiktokcdn-us.com/dynamic.image" },
          { id: "cover", url: "https://p16.tiktokcdn-us.com/cover.image" },
          { id: "originCover", url: "https://p19.tiktokcdn-us.com/origin.image" },
        ],
      },
      { id: "7701900000000000002", timestamp: 1793217812, uploader: "novembercreator" },
      { id: "not-a-video" },
    ],
  });

  it("maps yt-dlp fields, shares from repost_count, and drops duplicates", () => {
    const videos = parseListing(listing);
    expect(videos).toHaveLength(1);
    expect(videos[0]).toEqual({
      externalId: "7701900000000000002",
      handle: "novembercreator",
      url: "https://www.tiktok.com/@novembercreator/video/7701900000000000002",
      uploadedAt: "2026-10-28T20:03:32.000Z",
      caption: "Are you doing this? full caption",
      durationSeconds: 33,
      sound: "original sound",
      thumbnailUrl: "https://p16.tiktokcdn-us.com/cover.image",
      views: 57,
      likes: 4,
      comments: 1,
      shares: 0,
      saves: 2,
    });
  });
});

describe("listingReachesCutoff", () => {
  const cutoff = new Date("2026-09-23T00:00:00Z");
  const v = (day: string): TikTokVideo => ({
    externalId: day,
    handle: "h",
    url: "u",
    uploadedAt: `${day}T12:00:00Z`,
    caption: null,
    durationSeconds: null,
    sound: null,
    views: 1,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
  });

  it("is done when the profile ends before the page does", () => {
    expect(listingReachesCutoff([v("2026-10-20")], 60, cutoff)).toBe(true);
  });

  it("is not done while recent videos fill the page", () => {
    const vids = [v("2026-10-27"), v("2026-10-26"), v("2026-10-25"), v("2026-10-24")];
    expect(listingReachesCutoff(vids, 4, cutoff)).toBe(false);
  });

  it("is not fooled by old pinned videos at the top", () => {
    const vids = [v("2025-01-01"), v("2025-02-01"), v("2025-03-01"), v("2026-10-27")];
    expect(listingReachesCutoff(vids, 4, cutoff)).toBe(false);
  });

  it("is done once the last three are older than the cutoff", () => {
    const vids = [v("2026-10-27"), v("2026-09-01"), v("2026-08-01"), v("2026-07-01")];
    expect(listingReachesCutoff(vids, 4, cutoff)).toBe(true);
  });
});
