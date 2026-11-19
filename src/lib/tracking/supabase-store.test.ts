/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { ALERT, recordsAlert } from "./alerts";
import {
  countsAsRead,
  missedIgListing,
  MAX_CATCH_UPS,
  pickCatchUp,
  pickInstagramCatchUp,
  pickLastReads,
  stoppedByCredits,
} from "./run-planning";
import { keepKnown } from "./supabase-collector-store";

describe("keepKnown", () => {
  it("stores a read '' caption over the stored one, and keeps it on a null read", () => {
    expect(keepKnown({ caption: "" }, { caption: "TikTok video #1" })).toEqual({ caption: "" });
    expect(keepKnown({ caption: null }, { caption: "" })).toEqual({ caption: "" });
  });

  it("never replaces a stored value with null (a single reel's read has no sound)", () => {
    expect(
      keepKnown(
        {
          external_id: "A",
          caption: "new",
          sound: null,
          duration_seconds: null,
          uploaded_at: "2026-10-01T00:00:00Z",
        },
        {
          caption: "old",
          sound: "Original audio",
          duration_seconds: 30,
          uploaded_at: "2026-10-01",
        },
      ),
    ).toEqual({
      external_id: "A",
      caption: "new",
      sound: "Original audio",
      duration_seconds: 30,
      uploaded_at: "2026-10-01T00:00:00Z",
    });
  });

  it("leaves a new video as read", () => {
    expect(keepKnown({ external_id: "B", sound: null }, undefined)).toEqual({
      external_id: "B",
      sound: null,
    });
  });
});

describe("stoppedByCredits", () => {
  it("names a run a credit cap or the balance floor stopped, so it never counts as a read", () => {
    expect(stoppedByCredits(["run: ScrapeCreators credit cap 350 reached"])).toBe(true);
    expect(
      stoppedByCredits(["run: LOW CREDITS: ScrapeCreators balance 4000 is below the 5000 floor"]),
    ).toBe(true);
    expect(stoppedByCredits(["reel X: no play count", "@a listing: HTTP 500"])).toBe(false);
    expect(stoppedByCredits([])).toBe(false);
    expect(stoppedByCredits(null)).toBe(false);
  });
});

describe("countsAsRead", () => {
  it("a TikTok run whose listing came back short of the profile count is not a read", () => {
    // Counting it would leave the account's missed TikToks unread until the next full run.
    expect(countsAsRead("tiktok-full", ["@lima.creator listing incomplete: 179 of 671"])).toBe(
      false,
    );
    expect(countsAsRead("tiktok-young", ["@a listing incomplete: 0 of 497"])).toBe(false);
  });

  it("an unproven short (profile failed) or a thrown listing still counts, so no rerun all day", () => {
    expect(countsAsRead("tiktok-full", ["@hotelcreator listing incomplete: 52 of unknown"])).toBe(
      true,
    );
    expect(countsAsRead("tiktok-full", ["@gone listing: HTTP 404"])).toBe(true);
    expect(countsAsRead("tiktok-full", ["@hotelcreator profile: no_json"])).toBe(true);
    expect(countsAsRead("tiktok-full", [])).toBe(true);
  });

  it("Instagram and Facebook listing errors still count (a rerun is about 480 credits)", () => {
    expect(countsAsRead("instagram-full", ["@a listing incomplete: 1 of 600"])).toBe(true);
    expect(countsAsRead("facebook-full", ["limacreator listing: HTTP 500"])).toBe(true);
  });

  it("a run the credits stopped is never a read", () => {
    expect(countsAsRead("instagram-full", ["run: ScrapeCreators credit cap 350 reached"])).toBe(
      false,
    );
  });
});

describe("pickLastReads: one catch-up per short listing", () => {
  const short = ["@lima listing incomplete: 179 of 671"];
  const run = (job: string, at: string, errors: string[] = []) => ({
    job,
    started_at: `2026-10-30T${at}:00Z`,
    errors,
  });

  it("skips a short run, so the tier catches up from the last complete read", () => {
    const last = pickLastReads([run("tiktok-full", "09:20", short), run("tiktok-full", "06:20")]);
    expect(last["tiktok-full"]?.toISOString()).toBe("2026-10-30T06:20:00.000Z");
  });

  it("a second short run in a row counts, so a throttled account costs one extra sweep", () => {
    const last = pickLastReads([
      run("tiktok-full", "12:20", short),
      run("tiktok-full", "09:20", short),
      run("tiktok-full", "06:20"),
    ]);
    expect(last["tiktok-full"]?.toISOString()).toBe("2026-10-30T12:20:00.000Z");
  });

  it("a third short run in a row catches up again: short runs alternate", () => {
    const last = pickLastReads([
      run("tiktok-full", "15:20", short),
      run("tiktok-full", "12:20", short),
      run("tiktok-full", "09:20", short),
      run("tiktok-full", "06:20"),
    ]);
    expect(last["tiktok-full"]?.toISOString()).toBe("2026-10-30T12:20:00.000Z");
  });

  it("other jobs' runs do not pair with it", () => {
    const last = pickLastReads([
      run("tiktok-full", "12:20", short),
      run("tiktok-young", "09:20", short),
    ]);
    expect(last["tiktok-full"]).toBeUndefined();
    expect(last["tiktok-young"]).toBeUndefined();
  });
});

describe("recordsAlert (one alert a day)", () => {
  it("a texted or a held alert both count; ERRORs alone do not", () => {
    expect(recordsAlert([`${ALERT}: tiktok @x (1 videos, 25 h late)`])).toBe(true);
    expect(
      recordsAlert(["ERROR tiktok @x: late", `${ALERT}: tiktok @x (1 videos, 25 h late)`]),
    ).toBe(true);
    expect(recordsAlert(["ERROR tiktok @x: late"])).toBe(false);
    expect(recordsAlert(null)).toBe(false);
  });
});

describe("pickInstagramCatchUp: the 35-day run's misses too, now that it reads day 30", () => {
  const jobs = { full: "instagram-full", window: "instagram-window", catchUp: "instagram-catchup" };
  const full = (at: string, errors: string[] = []) => ({
    job: jobs.full,
    status: "partial",
    started_at: at,
    errors,
  });
  const win = (at: string, errors: string[] = []) => ({
    job: jobs.window,
    status: "partial",
    started_at: at,
    errors,
  });
  const cu = (at: string, errors: string[] = []) => ({
    job: jobs.catchUp,
    status: "ok",
    started_at: at,
    errors,
  });

  it("catches up a window run's missed listing over the window alone", () => {
    const rows = [
      win("2026-11-08T07:20:00Z", ["@lima listing: HTTP 503"]),
      full("2026-11-06T07:20:00Z"),
    ];
    expect(pickInstagramCatchUp(rows, jobs)).toEqual({ handles: ["lima"], full: false });
    // A later catch-up that read it clears it.
    expect(pickInstagramCatchUp([cu("2026-11-08T10:20:00Z"), ...rows], jobs)).toEqual({
      handles: [],
      full: false,
    });
  });

  it("keeps a full sweep's miss through the window runs after it, listing whole accounts", () => {
    const rows = [
      win("2026-11-07T07:20:00Z", ["@lima listing: HTTP 503"]),
      win("2026-11-06T19:20:00Z"),
      full("2026-11-06T07:20:00Z", ["@mike listing: HTTP 503"]),
    ];
    // The window run read mike's 35 days, but not his older reels: still due, every video.
    expect(pickInstagramCatchUp(rows, jobs)).toEqual({ handles: ["lima", "mike"], full: true });
  });

  it("passes over a sweep a credit cap stopped: it never reached the accounts after the cap", () => {
    const capped = {
      ...full("2026-11-09T07:20:00Z"),
      errors: ["run: ScrapeCreators credit cap 1500 reached"],
    };
    const rows = [capped, win("2026-11-08T19:20:00Z", ["@lima listing: HTTP 503"])];
    expect(pickInstagramCatchUp(rows, jobs)).toEqual({ handles: ["lima"], full: false });
  });

  it("ignores a window run older than the last full sweep, which listed everything since", () => {
    const rows = [
      full("2026-11-08T07:20:00Z"),
      win("2026-11-07T19:20:00Z", ["@lima listing: HTTP 503"]),
    ];
    expect(pickInstagramCatchUp(rows, jobs)).toEqual({ handles: [], full: false });
  });
});

describe("pickCatchUp: the Instagram accounts a full run missed", () => {
  const FULL = "instagram-full";
  const CU = "instagram-catchup";
  const missedRun = {
    job: FULL,
    status: "partial",
    started_at: "2026-10-30T06:35:03Z",
    errors: [
      "@mike.creator listing: /v2/instagram/user/posts HTTP 503: Instagram did not return complete post dates. Please retry; you have not been charged.",
      "@echocreator profile: /v1/instagram/profile HTTP 500: Shoot, IG is blocking us. Try again and it should work.",
      "@echocreator listing: /v2/instagram/user/posts HTTP 500: This operation was aborted",
      "@kilocreator listing: /v2/instagram/user/posts HTTP 503: Instagram did not return complete post dates. Please retry; you have not been charged.",
      "@novembercreator listing: /v2/instagram/user/posts HTTP 500: This operation was aborted",
      "@indiacreator listing recovered later in the run (stopped after 2 pages, 20 reels kept: x)",
      "crosspost listing: /v1/facebook/profile/reels HTTP 500: x",
    ],
  };

  it("takes the four missed listings of a run, not a profile, a recovered listing or a cross-post", () => {
    expect(pickCatchUp([missedRun], FULL, CU)).toEqual([
      "echocreator",
      "kilocreator",
      "mike.creator",
      "novembercreator",
    ]);
  });

  it("drops an account a later catch-up read, and keeps one it missed again", () => {
    const cu = {
      job: CU,
      status: "partial",
      started_at: "2026-10-30T09:40:00Z",
      errors: ["@mike.creator listing: stopped after 11 pages, 120 reels kept: HTTP 503"],
    };
    expect(pickCatchUp([cu, missedRun], FULL, CU)).toEqual(["mike.creator"]);
  });

  it("a catch-up that failed or that the credit cap stopped ends catch-ups until the next full run", () => {
    const failed = { job: CU, status: "failed", started_at: "2026-10-30T09:40:00Z", errors: ["x"] };
    const capped = {
      job: CU,
      status: "partial",
      started_at: "2026-10-30T12:40:00Z",
      errors: ["run: ScrapeCreators credit cap 200 reached"],
    };
    expect(pickCatchUp([capped, missedRun], FULL, CU)).toEqual([]);
    expect(pickCatchUp([failed, missedRun], FULL, CU)).toEqual([]);
  });

  it("the next full run starts over; a full run with nothing missed needs no catch-up", () => {
    const next = { job: FULL, status: "ok", started_at: "2026-10-30T18:20:00Z", errors: [] };
    expect(pickCatchUp([next, missedRun], FULL, CU)).toEqual([]);
    const failedFull = {
      job: FULL,
      status: "failed",
      started_at: "2026-10-30T18:20:00Z",
      errors: ["run: x"],
    };
    // A failed full run is caught up by planTier, not here; the last good one counts.
    expect(pickCatchUp([failedFull, missedRun], FULL, CU)).toHaveLength(4);
  });

  it("stops after MAX_CATCH_UPS catch-ups of one sweep, so a 72 h sweep's miss is not re-listed all 3 days", () => {
    const missedAgain = (h: number) => ({
      job: CU,
      status: "partial",
      started_at: `2026-10-30T${String(9 + 3 * h).padStart(2, "0")}:40:00Z`,
      errors: ["@mike.creator listing: HTTP 503"],
    });
    const rows = (n: number) => [
      ...Array.from({ length: n }, (_, i) => missedAgain(n - 1 - i)),
      missedRun,
    ];
    expect(pickCatchUp(rows(MAX_CATCH_UPS - 1), FULL, CU)).toEqual(["mike.creator"]);
    expect(pickCatchUp(rows(MAX_CATCH_UPS), FULL, CU)).toEqual([]);
  });

  it("missedIgListing reads the handle of a missed listing only", () => {
    expect(missedIgListing("@Mike listing: x")).toBe("mike");
    expect(missedIgListing("@mike listing retry: x")).toBeNull();
    expect(missedIgListing("@mike listing recovered later in the run (x)")).toBeNull();
    expect(missedIgListing(42)).toBeNull();
  });
});
