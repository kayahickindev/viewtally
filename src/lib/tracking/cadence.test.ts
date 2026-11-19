import { describe, expect, it } from "vitest";
import {
  lastCollectOfUtcDay,
  CADENCE,
  CATCH_UP_SLACK_HOURS,
  COLLECT_HOURS,
  COLLECT_MINUTE,
  describeCadence,
  cadenceHours,
  isStale,
  localHour,
  nextRunAt,
  PAYOUT_READ_MAX_AGE_DAYS,
  planTier,
  platformJobs,
  type CadencePlatform,
} from "./cadence";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PLATFORMS: CadencePlatform[] = ["tiktok", "instagram", "facebook"];
/**
 * The oldest band's promise: 12 h for TikTok, 24 h for Facebook (rather than
 * letting those reels sit 4 to 5 days), and 72 h for Instagram past
 * day 35 (they gain under 0.30% a day at the 90th percentile).
 */
const OLDEST_BAND_HOURS: Record<CadencePlatform, number> = {
  tiktok: 12,
  instagram: 72,
  facebook: 24,
};
/** New York is UTC-4 on these days (EDT). */
const at = (day: number, hour: number, minute = COLLECT_MINUTE) =>
  new Date(Date.UTC(2026, 9, 20 + day, hour + 4, minute));

/** Every collect slot over `days` days, as the scheduler fires them. */
const slots = (days: number) =>
  Array.from({ length: days }, (_, d) => COLLECT_HOURS.map((h) => at(d, h))).flat();

/** Runs planTier over every slot, each run succeeding; returns each platform's runs. */
function simulate(days: number, fails: (p: CadencePlatform, slot: Date) => boolean = () => false) {
  const last: Record<string, Date> = {};
  const runs: Array<{
    platform: CadencePlatform;
    at: Date;
    job: string;
    windowDays: number | null;
  }> = [];
  for (const slot of slots(days)) {
    for (const p of PLATFORMS) {
      const tier = planTier(p, slot, last);
      if (!tier) continue;
      runs.push({ platform: p, at: slot, job: tier.job, windowDays: tier.windowDays });
      if (!fails(p, slot)) last[tier.job] = slot;
    }
  }
  return runs;
}

describe("cadence plan", () => {
  it("reads New York hours, summer and winter", () => {
    expect(localHour(new Date("2026-10-20T09:20:00Z"))).toBe(5);
    expect(localHour(new Date("2026-12-20T10:20:00Z"))).toBe(5);
  });

  it("runs each platform's tiers at their hours of the day", () => {
    const runs = simulate(3).filter((r) => r.at >= at(1, 0));
    const day = (p: CadencePlatform) =>
      runs
        .filter((r) => r.platform === p && r.at < at(2, 0))
        .map((r) => `${localHour(r.at)}:${r.job.split("-")[1]}`);
    expect(day("tiktok")).toEqual([
      "2:young",
      "5:full",
      "8:young",
      "11:young",
      "14:young",
      "17:full",
      "20:young",
      "23:young",
    ]);
    expect(day("instagram")).toEqual(["2:window", "8:young", "14:window", "20:young"]);
    expect(day("facebook")).toEqual(["5:full", "11:young", "17:window", "23:young"]);
  });

  it("reads Instagram's every reel every third day, at 02:20", () => {
    const full = simulate(10)
      .filter((r) => r.job === "instagram-full")
      .map((r) => `${r.at.getUTCDate()}:${localHour(r.at)}`);
    expect(full).toEqual(["20:2", "23:2", "26:2", "29:2"]);
  });

  it("keeps 17:20 light: Instagram's young band only, TikTok's full read", () => {
    const at17 = simulate(3).filter((r) => localHour(r.at) === 17);
    expect(at17.some((r) => r.platform === "instagram" && r.windowDays !== 7)).toBe(false);
    expect(at17.filter((r) => r.platform === "tiktok").every((r) => r.job === "tiktok-full")).toBe(
      true,
    );
  });

  it("reads every band at least as often as it promises, and every 12 h or sooner but the oldest Instagram (72 h) and Facebook (24 h) bands", () => {
    const runs = simulate(8).filter((r) => r.at >= at(1, 0));
    for (const p of PLATFORMS) {
      for (const tier of CADENCE[p]) {
        // A run reads this band when its window reaches as far.
        const reads = runs
          .filter(
            (r) =>
              r.platform === p &&
              (r.windowDays === null ||
                (tier.windowDays !== null && r.windowDays >= tier.windowDays)),
          )
          .map((r) => r.at.getTime());
        const gaps = reads.slice(1).map((t, i) => (t - reads[i]) / HOUR);
        expect(Math.max(...gaps), `${tier.job}`).toBeLessThanOrEqual(tier.everyHours);
        expect(tier.everyHours, `${tier.job} vs its ceiling`).toBeLessThanOrEqual(
          tier.windowDays === null ? OLDEST_BAND_HOURS[p] : 12,
        );
      }
    }
  });

  it("reads young videos more often than every 12 hours", () => {
    for (const p of PLATFORMS) expect(CADENCE[p][0].everyHours).toBeLessThanOrEqual(6);
    expect(CADENCE.tiktok[0].everyHours).toBe(3);
  });

  it("catches up a failed slot at the next collect, then returns to its hours", () => {
    const failOnce = (p: CadencePlatform, slot: Date) =>
      p === "instagram" && slot.getTime() === at(1, 14).getTime();
    const ig = simulate(3, failOnce)
      .filter((r) => r.platform === "instagram" && r.at >= at(1, 14) && r.at < at(2, 9))
      .map((r) => `${localHour(r.at)}:${r.job.split("-")[1]}`);
    // 14:20 failed: overdue at 17:20 (15 h since 02:20), but the 35 days never
    // run at 17:20 (kept light): the cheap young band catches up
    // there, and the 35 days at 20:20. 02:20 still runs: skipping it would
    // leave the 35 days 18 h unread and move them off their hours.
    expect(ig).toEqual(["14:window", "17:young", "20:window", "2:window", "8:young"]);
  });

  it("reads everything on a first run with no history", () => {
    for (const p of PLATFORMS) expect(planTier(p, at(0, 8), {})?.windowDays).toBeNull();
  });

  it("counts a wider run as a read of the narrower bands", () => {
    const last = { "instagram-full": at(0, 2), "instagram-young": at(0, 2) };
    // 05:20: 3 h since the full, the 6 h young band is not due.
    expect(planTier("instagram", at(0, 5), last)).toBeNull();
    expect(CATCH_UP_SLACK_HOURS).toBeLessThan(3);
  });

  it("skips a scheduled slot right after a catch-up of the same tier", () => {
    // Facebook-full ran at 07:26Z and again at its 09:20Z slot on 10-30.
    const last = { "facebook-full": new Date("2026-10-30T07:26:00Z") };
    expect(planTier("facebook", new Date("2026-10-30T09:20:00Z"), last)).toBeNull();
    // The next day's slot keeps the promise: 26 h, inside the catch-up's 24 + 1.5 h, a slot late.
    expect(planTier("facebook", new Date("2026-10-31T09:20:00Z"), last)?.job).toBe("facebook-full");
  });

  it("counts a wider run, but runs when its own next slot would be too late", () => {
    const last = { "facebook-full": at(0, 14) };
    // 17:20: 3 h after a full read, but the window's next slot is 24 h on, past its promise.
    expect(planTier("facebook", at(0, 17), last)?.job).toBe("facebook-window");
    const ig = { "instagram-full": at(0, 11) };
    // 14:20: 3 h after a full catch-up, and the window's next slot (02:20) keeps its 12 h promise.
    expect(planTier("instagram", at(0, 14), ig)).toBeNull();
    expect(planTier("instagram", at(1, 2), ig)?.job).toBe("instagram-window");
    // The full sweep's 72 h: 02:20 on day 3 is 63 h on, and 14:20 (75 h) keeps it.
    expect(planTier("instagram", at(3, 2), ig)?.job).toBe("instagram-window");
    expect(planTier("instagram", at(3, 14), ig)?.job).toBe("instagram-full");
  });

  it("never skips TikTok at the UTC day's last collect, where the day-30 pass runs", () => {
    // A late full run at 16:05 (after failed slots): 17:20 would be a repeat, but it reads day 30.
    const last = { "tiktok-full": at(0, 16, 5), "tiktok-young": at(0, 16, 5) };
    expect(lastCollectOfUtcDay(at(0, 17))).toBe(true);
    expect(planTier("tiktok", at(0, 17), last)).not.toBeNull();
    // Any other slot still skips such a repeat.
    expect(planTier("tiktok", at(0, 14), { "tiktok-full": at(0, 13, 5) })).toBeNull();
  });

  it("still runs a slot a run started a few minutes into the last one", () => {
    const last = { "facebook-full": at(0, 5, COLLECT_MINUTE + 4) };
    expect(planTier("facebook", at(1, 5), last)?.job).toBe("facebook-full");
  });

  it("returns a tier to its hours after a late catch-up, never drifting", () => {
    const failOnce = (p: CadencePlatform, slot: Date) =>
      p === "facebook" && slot.getTime() === at(1, 5).getTime();
    const full = simulate(4, failOnce)
      .filter((r) => r.job === "facebook-full" && r.at >= at(1, 0))
      .map((r) => `${r.at.getUTCDate()}:${localHour(r.at)}`);
    // 05:20 failed; caught up at 08:20 (27 h); 21 h later its 05:20 slot runs, not skipped.
    expect(full).toEqual(["21:5", "21:8", "22:5", "23:5"]);
  });

  it("never lets a band go unread past its promise plus a slot when a run fails", () => {
    // One failed run a day, at a different hour each day: the skip rule must
    // not starve a band, which the overdue catch-up reads within a slot (two
    // where the hour after is one it never catches up in).
    const failing = (p: CadencePlatform, slot: Date) =>
      localHour(slot) ===
      COLLECT_HOURS[Math.floor((slot.getTime() - at(0, 0).getTime()) / DAY) % 8];
    const days = 16;
    const runs = simulate(days, failing).filter((r) => !failing(r.platform, r.at));
    for (const p of PLATFORMS)
      for (const tier of CADENCE[p]) {
        const reads = runs
          .filter(
            (r) =>
              r.platform === p &&
              (r.windowDays === null ||
                (tier.windowDays !== null && r.windowDays >= tier.windowDays)),
          )
          .map((r) => r.at.getTime());
        const gaps = reads.slice(1).map((t, i) => (t - reads[i]) / HOUR);
        expect(Math.max(...gaps), tier.job).toBeLessThanOrEqual(
          tier.everyHours + CATCH_UP_SLACK_HOURS + 6,
        );
      }
  });

  it("keeps payouts' day 30 on a 12 h read on every platform", () => {
    for (const p of PLATFORMS) {
      const band = CADENCE[p].find(
        (t) => t.windowDays === null || t.windowDays >= PAYOUT_READ_MAX_AGE_DAYS,
      )!;
      expect(band.everyHours, p).toBeLessThanOrEqual(12);
    }
    // A reel through its day 29 to 31 (and the imported upload day up to 2 days
    // later): every read it gets in that span is at most 12 h from the last.
    // Uploaded 27 days before the first slot (the simulation stays in summer time).
    const runs = simulate(8);
    const upload = at(0, 0).getTime() - 27 * DAY - 7 * HOUR;
    for (const p of PLATFORMS) {
      const reads = runs
        .filter((r) => r.platform === p)
        .filter((r) => {
          const age = (r.at.getTime() - upload) / DAY;
          return age >= 28 && age <= PAYOUT_READ_MAX_AGE_DAYS && (r.windowDays ?? Infinity) >= age;
        })
        .map((r) => r.at.getTime());
      const gaps = reads.slice(1).map((t, i) => (t - reads[i]) / HOUR);
      expect(reads.length, p).toBeGreaterThan(8);
      expect(Math.max(...gaps), p).toBeLessThanOrEqual(12);
    }
  });

  it("names every job a platform's runs use", () => {
    expect(platformJobs("facebook")).toEqual([
      "facebook-young",
      "facebook-window",
      "facebook-full",
    ]);
  });
});

describe("cadence on the freshness tile", () => {
  const now = new Date("2026-10-29T22:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * HOUR).toISOString();

  it("promises each video its band's hours", () => {
    expect(cadenceHours("tiktok", ago(2 * 24), now)).toBe(3);
    expect(cadenceHours("tiktok", ago(40 * 24), now)).toBe(12);
    expect(cadenceHours("instagram", ago(6 * 24), now)).toBe(6);
    expect(cadenceHours("instagram", ago(20 * 24), now)).toBe(12);
    expect(cadenceHours("instagram", ago(40 * 24), now)).toBe(72);
    expect(cadenceHours("facebook", ago(20 * 24), now)).toBe(12);
    expect(cadenceHours("facebook", ago(90 * 24), now)).toBe(24);
    expect(cadenceHours("facebook", null, now)).toBe(24);
    expect(cadenceHours("youtube", ago(1), now)).toBe(12);
  });

  it("calls a video stale past its band plus an hour", () => {
    expect(isStale("tiktok", ago(24), ago(3.9), now)).toBe(false);
    expect(isStale("tiktok", ago(24), ago(4.1), now)).toBe(true);
    expect(isStale("facebook", ago(90 * 24), ago(24.5), now)).toBe(false);
    expect(isStale("instagram", ago(20 * 24), ago(13.5), now)).toBe(true);
    expect(isStale("instagram", ago(90 * 24), ago(72.5), now)).toBe(false);
    expect(isStale("instagram", ago(90 * 24), ago(73.5), now)).toBe(true);
    expect(isStale("instagram", ago(90 * 24), null, now)).toBe(true);
  });

  it("gives each job's next run at its hour", () => {
    // 18:00 New York on Oct 29: Instagram's next full is 02:20 on Oct 30.
    expect(nextRunAt("instagram-full", now)?.toISOString()).toBe("2026-10-30T06:20:00.000Z");
    expect(nextRunAt("tiktok-young", now)?.toISOString()).toBe("2026-10-30T00:20:00.000Z");
    expect(nextRunAt("tiktok-window", now)).toBeNull();
  });

  it("describes the cadence in words", () => {
    expect(describeCadence()).toBe(
      "TikTok: every 3 h to day 7, then every 12 h; Instagram: every 6 h to day 7, every 12 h to day 35, then every 72 h; " +
        "Facebook: every 6 h to day 7, every 12 h to day 35, then every 24 h",
    );
  });

  it("promises no read more often than every 3 hours, not hourly", () => {
    for (const p of PLATFORMS)
      for (const t of CADENCE[p]) {
        expect(t.everyHours, t.job).toBeGreaterThanOrEqual(3);
        expect(t.everyHours, t.job).toBeLessThanOrEqual(
          t.windowDays === null ? OLDEST_BAND_HOURS[p] : 12,
        );
      }
    expect(describeCadence()).not.toMatch(/every 1 h|as credits allow/);
  });

  it("keeps all slots inside one day", () => {
    expect(COLLECT_HOURS).toHaveLength(8);
    expect(DAY / COLLECT_HOURS.length).toBe(3 * HOUR);
  });
});

describe("the UTC day's last collect", () => {
  it("is 17:20 New York in summer and winter time, and no other slot", () => {
    // EDT: 17:20 is 21:20Z, and 20:20 is already the next UTC day.
    expect(lastCollectOfUtcDay(new Date("2026-10-30T21:20:04Z"))).toBe(true);
    expect(lastCollectOfUtcDay(new Date("2026-10-30T18:20:04Z"))).toBe(false);
    expect(lastCollectOfUtcDay(new Date("2026-10-31T00:20:04Z"))).toBe(false);
    // EST: 17:20 is 22:20Z; 20:20 is 01:20Z the next day.
    expect(lastCollectOfUtcDay(new Date("2026-11-05T22:20:04Z"))).toBe(true);
    expect(lastCollectOfUtcDay(new Date("2026-11-05T19:20:04Z"))).toBe(false);
    expect(lastCollectOfUtcDay(new Date("2026-11-06T01:20:04Z"))).toBe(false);
  });
});
