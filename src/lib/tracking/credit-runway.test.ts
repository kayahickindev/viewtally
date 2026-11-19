// The collector names its cause and warns before ScrapeCreators
// credits run out. The balance fell under the floor on 2026-11-03 07:22Z with
// no warning ahead, and the day's alert said only that collectors were late.
import { describe, expect, it } from "vitest";
import {
  accountHealth,
  balanceIn,
  creditAlert,
  creditLines,
  creditRunway,
  healthReport,
  type CreditRun,
  type HealthAccount,
} from "./cadence";
import { BRAND } from "../brand";

/** The product name as a literal regular expression. */
const brandPattern = BRAND.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-11-07 12:20 New York (EST, UTC-5): daytime, alerts allowed.
const NOW = new Date("2026-11-07T17:20:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * HOUR).toISOString();
const run = (h: number, credits: number, errors: string[] = [], job = "instagram-full") =>
  ({ job, startedAt: ago(h), credits, errors }) satisfies CreditRun;
const low = (balance: number) =>
  `run: LOW CREDITS: ScrapeCreators balance ${balance} is below the 5000 floor; paid reads stopped until it is topped up`;
/** One run every 3 hours over `days` days, each spending `perRun`. */
const steady = (days: number, perRun: number, fromHours = 0) =>
  Array.from({ length: days * 8 }, (_, i) => run(fromHours + i * 3 + 1, perRun));

describe("creditRunway", () => {
  it("no burn: no days left to count, and the balance is still recorded", () => {
    const c = creditRunway({ runs: steady(3, 0), read: 20_000, now: NOW });
    expect(c).toMatchObject({ balance: 20_000, perDay: 0, daysLeft: null, stoppedSince: null });
    expect(creditLines(c)).toEqual(["note: ScrapeCreators credits 20,000, 0 a day"]);
    expect(creditAlert(c)).toBeNull();
  });

  it("a steady burn: days to the floor from the 3-day average", () => {
    // 8 runs a day of 200: 1,600 a day; 21,000 is 10 days above the floor.
    const c = creditRunway({ runs: steady(4, 200), read: 21_000, now: NOW });
    expect(c.perDay).toBe(1_600);
    expect(c.daysLeft).toBe(10);
    expect(creditLines(c)).toEqual([
      "note: ScrapeCreators credits 21,000, 1,600 a day, 10.0 days to the 5,000 floor",
    ]);
  });

  it("a rising burn counts the last day, not the average", () => {
    // 800, 1,600 then 3,200 a day: the average is 1,867, the last day 3,200.
    const rising = [...steady(1, 100, 48), ...steady(1, 200, 24), ...steady(1, 400, 0)];
    const c = creditRunway({ runs: rising, read: 21_000, now: NOW });
    expect(c.perDay).toBe(3_200);
    expect(c.daysLeft).toBe(5);
    expect(creditLines(c)).toEqual([
      "WARN ScrapeCreators credits 21,000: 5.0 days to the 5,000 floor at 3,200 a day, then Instagram and Facebook reads stop; top up at app.scrapecreators.com/billing",
    ]);
    // 5 days is a WARN on the row, not a text.
    expect(creditAlert(c)).toBeNull();
  });

  it("three days or fewer is the day's alert", () => {
    const c = creditRunway({ runs: steady(3, 200), read: 9_800, now: NOW });
    expect(c.daysLeft).toBe(3);
    expect(creditAlert(c)).toBe(
      "ScrapeCreators credits 9,800: 3.0 days to the 5,000 floor at 1,600 a day, then Instagram and Facebook reads stop; top up at app.scrapecreators.com/billing",
    );
    expect(creditLines(c)[0]).toMatch(/^WARN ScrapeCreators credits 9,800: 3\.0 days/);
  });

  it("already under the floor: an ERROR since the first reading under it, and the alert", () => {
    const runs = [
      // An earlier stop, ended by a top-up the health row recorded.
      run(120, 1, [low(4100)]),
      run(101, 0, ["note: ScrapeCreators credits 6,500, 1,600 a day"], "collector-health"),
      run(100, 1_500),
      run(98, 33, [low(4999)]),
      run(97, 1, ["video 1 exact: " + low(4994).slice(5)], "tiktok-full"),
      run(50, 0, [], "tiktok-young"),
      // A fresh client's first call, before it learns the balance: no LOW CREDITS.
      run(30, 1, ["video 2 paid read: /v2/tiktok/video HTTP 404: Video not found"], "tiktok-young"),
      run(4, 1, [low(4848)]),
      run(
        4,
        0,
        ["note: instagram-full run 9 partial: 1 errors; first: " + low(4848)],
        "collector-health",
      ),
      run(1, 1, [low(4821)], "facebook-full"),
    ];
    const c = creditRunway({ runs, read: null, now: NOW });
    expect(c).toMatchObject({ balance: 4_821, daysLeft: 0, stoppedSince: ago(98) });
    const cause = `ScrapeCreators credits 4,821 under the 5,000 floor since ${ago(98)
      .slice(0, 16)
      .replace(
        "T",
        " ",
      )}Z: Instagram and Facebook reads stopped; top up at app.scrapecreators.com/billing`;
    expect(creditLines(c)).toEqual([`ERROR ${cause}`]);
    expect(creditAlert(c)).toBe(cause);
  });

  it("this collect's own read wins over the rows", () => {
    const c = creditRunway({ runs: [run(1, 1, [low(4821)])], read: 4_800, now: NOW });
    expect(c.balance).toBe(4_800);
  });

  it("a top-up mid-window after a stop: the burn waits for a day of runs past the stop", () => {
    const stopped = [run(23, 1, [low(4900)]), run(21, 1, [low(4899)])];
    // Topped up 20 hours ago: under a day of runs past the stop, so no burn yet.
    const early = creditRunway({
      runs: [...stopped, ...steady(1, 250).slice(0, 7)],
      read: 60_000,
      now: NOW,
    });
    expect(early).toMatchObject({
      balance: 60_000,
      perDay: null,
      daysLeft: null,
      stoppedSince: null,
    });
    expect(creditLines(early)).toEqual([
      "note: ScrapeCreators credits 60,000, the burn is measured after a day of runs since the last stop",
    ]);
    // A day and a half past the stop: the stopped runs never dilute the burn.
    const later = creditRunway({
      runs: [
        run(40, 1, [low(4900)]),
        run(37, 1, [low(4899)]),
        ...steady(1, 250, 0),
        ...steady(1, 250, 24).slice(0, 4),
      ],
      read: 60_000,
      now: NOW,
    });
    expect(later.perDay).toBe(2_000);
    expect(later.daysLeft).toBe(27.5);
  });

  it("a top-up mid-window with no stop: the burn is the credits spent, the balance the newest", () => {
    const runs = [
      ...steady(3, 200),
      run(
        30,
        0,
        ["note: ScrapeCreators credits 9,000, 1,600 a day, 2.5 days to the 5,000 floor"],
        "collector-health",
      ),
      run(
        3,
        0,
        ["note: ScrapeCreators credits 58,400, 1,600 a day, 33.5 days to the 5,000 floor"],
        "collector-health",
      ),
    ];
    const c = creditRunway({ runs, read: null, now: NOW });
    expect(c).toMatchObject({ balance: 58_400, perDay: 1_600 });
    expect(c.daysLeft).toBeCloseTo(33.375);
  });

  it("no balance on record: no line and no alert", () => {
    const c = creditRunway({ runs: steady(3, 200), read: null, now: NOW });
    expect(c.balance).toBeNull();
    expect(creditLines(c)).toEqual([]);
    expect(creditAlert(c)).toBeNull();
  });
});

describe("balanceIn", () => {
  it("reads LOW CREDITS errors and the runway's own lines, lowest first", () => {
    expect(balanceIn([low(4848), "note: x", low(4847)])).toBe(4_847);
    expect(balanceIn(["WARN ScrapeCreators credits 12,345: 4.0 days to the 5,000 floor"])).toBe(
      12_345,
    );
    expect(balanceIn(["reel A: no play count"])).toBeNull();
  });
});

describe("healthReport with the credit runway", () => {
  const accounts: HealthAccount[] = [{ id: "lima", handle: "lima.creator", platform: "instagram" }];
  const late = (now: Date) =>
    accountHealth(
      accounts,
      [
        {
          platform: "instagram",
          accountId: "lima",
          uploadedAt: new Date(now.getTime() - 2 * DAY).toISOString(),
          firstSeenAt: new Date(now.getTime() - 10 * DAY).toISOString(),
          lastReadAt: new Date(now.getTime() - 111 * HOUR).toISOString(),
        },
      ],
      now,
    );
  const under = creditRunway({
    runs: [run(98, 33, [low(4999)]), run(1, 1, [low(4821)])],
    read: null,
    now: NOW,
  });

  it("the cause leads the alert, and its ERROR line comes first on the row", () => {
    const r = healthReport([], late(NOW), NOW, under);
    expect(r.alert).toMatch(
      new RegExp(
        String.raw`^ScrapeCreators credits 4,821 under the 5,000 floor since 2026-11-03 \d\d:20Z: Instagram and Facebook reads stopped; top up at app\.scrapecreators\.com\/billing\. ` +
          brandPattern +
          String.raw` collectors are more than a day behind: instagram @lima\.creator \(1 videos, \d+ h late\)`,
      ),
    );
    expect(r.errors[0]).toMatch(/^ERROR ScrapeCreators credits 4,821 under the 5,000 floor/);
  });

  it("the runway alerts on its own, with no account late yet", () => {
    expect(healthReport([], [], NOW, under).alert).toMatch(/^ScrapeCreators credits 4,821 under/);
  });

  it("quiet hours hold every alert, the credit one too", () => {
    const night = new Date("2026-11-07T07:20:00Z"); // 02:20 New York
    const r = healthReport([], late(night), night, under);
    expect(r.alert).toBeNull();
    expect(r.errors[0]).toMatch(/^ERROR ScrapeCreators credits 4,821/);
  });

  it("no runway: the alert is the collectors' own, as before", () => {
    expect(healthReport([], late(NOW), NOW).alert).toMatch(
      new RegExp(`^${brandPattern} collectors are more than a day behind`),
    );
  });
});
