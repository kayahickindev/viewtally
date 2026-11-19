/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { thumbnailFor } from "./engine";

describe("thumbnailFor", () => {
  it("prefers our stored copy", () => {
    expect(thumbnailFor("https://cdn.ours/x.jpg", "https://p16.tiktokcdn.com/a.jpg")).toBe(
      "https://cdn.ours/x.jpg",
    );
  });

  it("serves the source link only from an allowed image host", () => {
    expect(thumbnailFor(null, "https://p16-sign.tiktokcdn-us.com/a.jpg")).toBe(
      "https://p16-sign.tiktokcdn-us.com/a.jpg",
    );
    // Thumbnail_source_url is member-editable: never pass an arbitrary link to browsers.
    expect(thumbnailFor(null, "javascript:alert(1)")).toBeNull();
    expect(thumbnailFor(null, "https://evil.example/track.gif")).toBeNull();
    expect(thumbnailFor(undefined, null)).toBeNull();
  });
});
