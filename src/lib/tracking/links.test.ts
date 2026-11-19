import { describe, expect, it } from "vitest";
import { linksFromCsv, parseLines, parseLink } from "./links";

describe("parseLink", () => {
  it.each([
    [
      "https://www.tiktok.com/@novembercreator/video/7701900000000000002?is_from_webapp=1",
      {
        kind: "video",
        platform: "tiktok",
        externalId: "7701900000000000002",
        handle: "novembercreator",
      },
    ],
    [
      "www.instagram.com/reel/CReel100012/",
      {
        kind: "video",
        platform: "instagram",
        externalId: "CReel100012",
        url: "https://www.instagram.com/reel/CReel100012",
      },
    ],
    [
      "instagram.com/p/CReel100012",
      { kind: "video", platform: "instagram", externalId: "CReel100012" },
    ],
    [
      "https://www.facebook.com/reel/1000900000000001",
      { kind: "video", platform: "facebook", externalId: "1000900000000001" },
    ],
    // The dialog's own placeholder lines are accounts.
    [
      "www.tiktok.com/@sample.creator",
      { kind: "account", platform: "tiktok", handle: "sample.creator" },
    ],
    [
      "www.instagram.com/sample.creator/",
      { kind: "account", platform: "instagram", handle: "sample.creator" },
    ],
  ])("%s", (line, want) => {
    expect(parseLink(line)).toMatchObject({ ok: true, ...want });
  });

  it.each([
    ["not a profile", "Not a link"],
    ["https://vm.tiktok.com/ZMabc/", "Short TikTok link: open it and paste the full link"],
    ["https://x.com/someone/status/1", "Snapchat and X are not tracked yet"],
    ["https://youtu.be/dQw4w9WgXcQ", "YouTube is not tracked yet"],
    ["https://example.com/video/1", "Not a TikTok, Instagram, YouTube or Facebook link"],
    ["https://www.instagram.com/explore/", "Instagram link without a post or account"],
  ])("rejects %s", (line, reason) => {
    expect(parseLink(line)).toEqual({ ok: false, reason });
  });
});

describe("parseLines", () => {
  it("drops blanks and folds the same video written two ways", () => {
    const lines = parseLines(
      "https://www.tiktok.com/@a/video/7701900000000000002\n\n  tiktok.com/@a/video/7701900000000000002?x=1 \nnot a profile\nnot a profile",
    );
    expect(lines.map((l) => l.parsed.ok)).toEqual([true, false]);
  });
});

describe("linksFromCsv", () => {
  it("keeps only the cells that are platform links", () => {
    expect(
      linksFromCsv(
        'name,link\nCreator A,"https://www.tiktok.com/@lima/video/7701900000000000002"\nx,y',
      ),
    ).toBe("https://www.tiktok.com/@lima/video/7701900000000000002");
  });
});

// Account links Track Accounts must not mistake.
describe("account links", () => {
  const account = (line: string) => {
    const p = parseLink(line);
    return p.ok && p.kind === "account" ? `${p.platform}:${p.handle}` : null;
  };

  it("a stray % is not an account and does not throw", () => {
    expect(() => parseLines("tiktok.com/@100%\nwww.instagram.com/a%zz")).not.toThrow();
    expect(account("tiktok.com/@100%")).toBeNull();
  });

  it("Facebook profile ids: profile.php?id= and /people/<name>/<id> name the numeric id", () => {
    expect(account("https://www.facebook.com/profile.php?id=61500000000017")).toBe(
      "facebook:61500000000017",
    );
    expect(account("https://www.facebook.com/people/Foo-Bar/100012345678")).toBe(
      "facebook:100012345678",
    );
  });

  it.each([
    "https://www.facebook.com/search/top?q=lima",
    "https://www.facebook.com/friends",
    "https://m.facebook.com/home.php",
    "https://www.facebook.com/hashtag/fitness",
    "https://www.facebook.com/people",
    "https://www.facebook.com/profile.php",
    "https://www.instagram.com/_n/web",
    "https://www.instagram.com/_n",
    "https://www.instagram.com/_u",
    "https://www.instagram.com/_u/",
  ])("%s is not an account", (line) => {
    expect(account(line)).toBeNull();
  });

  // Only the app paths _u and _n are reserved.
  it("an Instagram handle may start with an underscore", () => {
    expect(account("https://www.instagram.com/_john_")).toBe("instagram:_john_");
    expect(account("instagram.com/__lima__/")).toBe("instagram:__lima__");
    expect(account("https://www.instagram.com/_u/_john_")).toBe("instagram:_john_");
  });

  it("Instagram /_u/<name> is that account", () => {
    expect(account("https://www.instagram.com/_u/lima.creator")).toBe("instagram:lima.creator");
  });
});
