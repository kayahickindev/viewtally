import { describe, expect, it } from "vitest";
import {
  creatorMonth,
  milestoneCents,
  milestoneFor,
  monthMonday,
  monthOf,
  monthsBetween,
  type PostInput,
  type ProgramTerms,
} from "./rules";

// Example program terms (round, made-up numbers): bonus only, four tiers, the
// single highest tier within 30 days of posting.
const TERMS: ProgramTerms = {
  postedOnOrAfter: null,
  bonusWindowDays: 30,
  milestones: [
    [10_000, 10],
    [50_000, 20],
    [100_000, 50],
    [1_000_000, 500],
  ].map(([views, dollars]) => ({ views, cents: dollars * 100 })),
};

describe("months", () => {
  it("bonuses go by calendar posting month; month X pays on the 1st of X+2", () => {
    expect(monthOf("2026-08-15")).toMatchObject({
      month: "2026-08",
      start: "2026-08-01",
      end: "2026-08-31",
      name: "August 2026",
      range: "Aug 1 - Aug 31",
      paysOn: "2026-10-01",
    });
    expect(monthOf("2026-12-03").paysOn).toBe("2027-02-01");
    expect(monthOf("2026-02-10").end).toBe("2026-02-28");
  });

  it("lists every month from the program's start to today, newest first", () => {
    expect(monthsBetween("2026-08-01", "2026-10-28").map((m) => m.month)).toEqual([
      "2026-10",
      "2026-09",
      "2026-08",
    ]);
  });

  it("a month opens through a Monday inside it", () => {
    for (const m of monthsBetween("2026-01-01", "2026-12-31"))
      expect(monthOf(monthMonday(m))).toEqual(m);
  });
});

describe("milestones", () => {
  it("pays the single highest tier reached, never stacked", () => {
    expect(milestoneFor(9_999, TERMS.milestones)).toBeNull();
    expect(milestoneCents(10_000, TERMS.milestones)).toBe(1000);
    expect(milestoneCents(120_000, TERMS.milestones)).toBe(5000);
    expect(milestoneCents(999_999, TERMS.milestones)).toBe(5000);
    expect(milestoneCents(4_500_000, TERMS.milestones)).toBe(50_000);
    expect(milestoneCents(null, TERMS.milestones)).toBe(0);
  });

  it("only posts on or after the program's start earn, and the window is open until the end of day 30", () => {
    const post = (uploadDay: string): PostInput => ({
      videoId: uploadDay,
      platform: "tiktok",
      handle: "h",
      caption: null,
      url: "",
      uploadDay,
      reading: { views: 60_000, method: "snapshot", source: "public" },
    });
    const p = creatorMonth(
      { ...TERMS, postedOnOrAfter: "2026-08-01" },
      [post("2026-07-31"), post("2026-09-28")],
      "2026-10-28",
    );
    expect(p.lines.map((l) => [l.uploadDay, l.eligible, l.windowOpen, l.milestoneCents])).toEqual([
      ["2026-09-28", true, true, 2000],
      ["2026-07-31", false, false, 0],
    ]);
    expect([p.bonusCents, p.posts, p.earningPosts, p.openWindows]).toEqual([2000, 2, 1, 1]);
  });

  it("a closed window read from a carried, backfilled or missing count is unconfirmed", () => {
    const post = (method: string): PostInput => ({
      videoId: method,
      platform: "instagram",
      handle: "h",
      caption: null,
      url: "",
      uploadDay: "2026-09-01",
      reading: { views: 60_000, method, source: "imported" },
    });
    const p = creatorMonth(
      TERMS,
      ["snapshot", "interpolated", "carried", "backfill", "missing"].map(post),
      "2026-10-28",
    );
    expect(
      p.lines
        .filter((l) => l.unconfirmed)
        .map((l) => l.videoId)
        .sort(),
    ).toEqual(["backfill", "carried", "missing"]);
    expect(p.unconfirmed).toBe(3);
  });
});

describe("a creator's month", () => {
  it("adds each post's single tier into the month's bonus", () => {
    const post = (videoId: string, views: number | null): PostInput => ({
      videoId,
      platform: "tiktok",
      handle: "creator_one",
      caption: null,
      url: "",
      uploadDay: "2026-08-10",
      reading: { views, method: "snapshot", source: "public" },
    });
    const p = creatorMonth(
      TERMS,
      [post("a", 9_000), post("b", 60_000), post("c", 2_000_000), post("d", null)],
      "2026-10-28",
    );
    expect([p.bonusCents, p.posts, p.earningPosts, p.openWindows]).toEqual([52_000, 4, 2, 0]);
  });
});
