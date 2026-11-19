/// <reference types="vitest/globals" />
/* global describe, it, expect */
import {
  addReads,
  captionKey,
  igPageEmptyCaption,
  planCaptionFills,
  type CaptionRead,
} from "./captions";

// The link-preview description of two real reels, 2026-10-30.
const meta = (content: string) => `<head><meta name="description" content="${content}" /></head>`;
const EMPTY = meta("239 likes, 5 comments - mike.creator on October 29, 2026");
const CAPTIONED = meta(
  "87 likes, 3 comments - lima.creator on October 28, 2026: &quot;Understanding sleep&quot;. ",
);

describe("igPageEmptyCaption", () => {
  it("reads a reel with no caption as ''", () => {
    expect(igPageEmptyCaption(EMPTY, "mike.creator")).toBe("");
    expect(igPageEmptyCaption(meta("1,204 likes, 0 comments - x.y on May 1, 2026"), "X.Y")).toBe(
      "",
    );
  });

  it("leaves a captioned reel, another account's reel or a page without the tag unread", () => {
    expect(igPageEmptyCaption(CAPTIONED, "lima.creator")).toBeNull();
    expect(igPageEmptyCaption(EMPTY, "lima.creator")).toBeNull();
    expect(igPageEmptyCaption("<html>Log in</html>", "mike.creator")).toBeNull();
  });
});

describe("planCaptionFills", () => {
  it("fills NULL rows from the first source that read them and lists the rest", () => {
    const reads = new Map<string, CaptionRead>();
    expect(
      addReads(
        reads,
        [
          { platform: "tiktok", externalId: "1", caption: "" },
          { platform: "tiktok", externalId: "3", caption: null },
        ],
        "tiktok-listing",
      ),
    ).toBe(1);
    addReads(
      reads,
      [
        { platform: "tiktok", externalId: "1", caption: "older" },
        { platform: "instagram", externalId: "A", caption: "hi" },
      ],
      "imported",
    );
    expect(reads.get(captionKey("tiktok", "1"))).toEqual({ caption: "", source: "tiktok-listing" });
    const { fills, unread } = planCaptionFills(
      [
        { id: "a", platform: "tiktok", externalId: "1", handle: "h" },
        { id: "b", platform: "instagram", externalId: "A", handle: "h" },
        { id: "c", platform: "tiktok", externalId: "3", handle: "h" },
      ],
      reads,
    );
    expect(fills).toEqual([
      { id: "a", caption: "", source: "tiktok-listing" },
      { id: "b", caption: "hi", source: "imported" },
    ]);
    expect(unread.map((r) => r.id)).toEqual(["c"]);
  });
});
