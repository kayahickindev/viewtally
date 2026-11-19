// The collectors never fall behind silently: a stale account and run state
// must raise ERRORs, and the day's alert is raised only when data is more than
// a day late in the daytime.
import { describe, expect, it } from "vitest";
import { accountHealth, healthReport, type HealthAccount, type HealthVideo } from "./cadence";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-10-29 23:00 New York (EDT, UTC-4).
const NOW = new Date("2026-10-30T03:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * HOUR).toISOString();
const uploaded = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const accounts: HealthAccount[] = [
  { id: "hotel", handle: "hotelcreator", platform: "tiktok" },
  { id: "lima", handle: "lima.creator", platform: "tiktok" },
];
const video = (over: Partial<HealthVideo>): HealthVideo => ({
  platform: "tiktok",
  accountId: "lima",
  uploadedAt: uploaded(2),
  firstSeenAt: ago(100),
  lastReadAt: ago(1),
  ...over,
});

describe("accountHealth", () => {
  it("an account is as fresh as its least recently read video", () => {
    const [lima] = accountHealth(
      accounts,
      [video({ lastReadAt: ago(1) }), video({ uploadedAt: uploaded(60), lastReadAt: ago(10) })],
      NOW,
    );
    expect(lima).toMatchObject({
      name: "@lima.creator",
      videos: 2,
      readAt: ago(10),
      overdue: 0,
    });
  });

  it("counts videos past their band's promise plus slack (Hotel: 52 old TikToks unread 25.9 h)", () => {
    const hotel = Array.from({ length: 52 }, () =>
      video({ accountId: "hotel", uploadedAt: uploaded(90), lastReadAt: ago(25.9) }),
    );
    const [first] = accountHealth(accounts, hotel, NOW);
    expect(first).toMatchObject({ name: "@hotelcreator", overdue: 52 });
    expect(first.lateHours).toBeCloseTo(13.9, 5);
  });

  it("a young TikTok is late after 3 h plus slack; a 12 h band is not", () => {
    const [h] = accountHealth(
      accounts,
      [
        video({ uploadedAt: uploaded(2), lastReadAt: ago(5) }),
        video({ uploadedAt: uploaded(20), lastReadAt: ago(12) }),
      ],
      NOW,
    );
    expect(h.overdue).toBe(1);
  });

  it("keeps never-read videos apart, and singles in their own group", () => {
    const h = accountHealth(
      accounts,
      [video({ lastReadAt: null }), video({ accountId: null, lastReadAt: ago(1) })],
      NOW,
    );
    expect(h.map((a) => [a.name, a.neverRead, a.overdue])).toEqual([
      ["@lima.creator", 1, 0],
      ["singles", 0, 0],
    ]);
  });

  it("skips paused accounts' videos (not in the account list) and platforms without a collector", () => {
    const h = accountHealth(
      accounts,
      [video({ accountId: "papa", lastReadAt: ago(26) }), video({ platform: "youtube" })],
      NOW,
    );
    expect(h).toEqual([]);
  });
});

describe("healthReport", () => {
  it("raises an ERROR for every failed or partial run and every late account", () => {
    const health = accountHealth(
      accounts,
      [video({ accountId: "hotel", uploadedAt: uploaded(90), lastReadAt: ago(25.9) })],
      NOW,
    );
    const { errors } = healthReport(
      [
        {
          job: "tiktok-full",
          runId: 15,
          status: "failed",
          errors: ["stopped by hand: TikTok returned truncated listings"],
        },
        { job: "instagram-full", runId: 11, status: "partial", errors: ["reel A: no play count"] },
        { job: "facebook-full", runId: 9, status: "ok", errors: [] },
      ],
      health,
      NOW,
    );
    expect(errors).toEqual([
      "ERROR tiktok-full run 15 failed: 1 errors; first: stopped by hand: TikTok returned truncated listings",
      "note: instagram-full run 11 partial: 1 errors; first: reel A: no play count",
      "ERROR tiktok @hotelcreator: 1 of 1 videos past their read promise, the latest 14 h late",
    ]);
  });

  it("all fresh: no ERROR and no text", () => {
    const r = healthReport([], accountHealth(accounts, [video({})], NOW), new Date(NOW));
    expect(r).toEqual({ errors: [], alert: null });
  });

  it("alerts the operator only when a video is more than 24 h late and it is daytime in New York", () => {
    const late = (lateHours: number, now: Date) =>
      accountHealth(
        accounts,
        [
          video({
            uploadedAt: uploaded(2),
            lastReadAt: new Date(now.getTime() - (lateHours + 3) * HOUR).toISOString(),
          }),
        ],
        now,
      );
    const noon = new Date("2026-10-30T16:20:00Z"); // 12:20 New York
    const night = new Date("2026-10-30T06:20:00Z"); // 02:20 New York
    const evening = new Date("2026-10-31T02:20:00Z"); // 22:20 New York
    const morning = new Date("2026-10-30T12:20:00Z"); // 08:20 New York
    expect(healthReport([], late(25, noon), noon).alert).toContain(
      "tiktok @lima.creator (1 videos, 25 h late)",
    );
    expect(healthReport([], late(25, morning), morning).alert).not.toBeNull();
    expect(healthReport([], late(25, night), night).alert).toBeNull();
    expect(healthReport([], late(25, evening), evening).alert).toBeNull();
    // 23 h late is an ERROR, not a text.
    const r = healthReport([], late(23, noon), noon);
    expect(r.alert).toBeNull();
    expect(r.errors).toHaveLength(1);
  });

  it("a partial run whose listing failed or came back short is an ERROR; a lone profile miss is a note", () => {
    const { errors } = healthReport(
      [
        {
          job: "tiktok-full",
          runId: 40,
          status: "partial",
          errors: [
            "@hotelcreator profile: no_json",
            "@lima.creator listing incomplete: 179 of 671",
          ],
        },
        {
          job: "tiktok-young",
          runId: 41,
          status: "partial",
          errors: ["@hotelcreator profile: no_json"],
        },
      ],
      [],
      NOW,
    );
    expect(errors).toEqual([
      "ERROR tiktok-full run 40 partial: 2 errors; first: @lima.creator listing incomplete: 179 of 671",
      "note: tiktok-young run 41 partial: 1 errors; first: @hotelcreator profile: no_json",
    ]);
  });
});

describe("a video gone from the platform", () => {
  it("is reported unread after 7 days, never late, so it never alerts daily", () => {
    const noon = new Date("2026-10-30T16:20:00Z");
    const h = accountHealth(
      accounts,
      [
        video({ lastReadAt: new Date(noon.getTime() - 8 * DAY).toISOString() }),
        video({ lastReadAt: new Date(noon.getTime() - HOUR).toISOString() }),
        video({ lastReadAt: new Date(noon.getTime() - HOUR).toISOString() }),
      ],
      noon,
    );
    expect(h[0]).toMatchObject({ unreadable: 1, overdue: 0 });
    expect(h[0].lateHours).toBeLessThan(1);
    expect(healthReport([], h, noon)).toEqual({ errors: [], alert: null });
  });

  it("an account mostly unread for 7 days is an ERROR (an outage), never a text", () => {
    const noon = new Date("2026-10-30T16:20:00Z");
    const gone = new Date(noon.getTime() - 8 * DAY).toISOString();
    const h = accountHealth(
      accounts,
      [video({ lastReadAt: gone }), video({ lastReadAt: gone })],
      noon,
    );
    expect(healthReport([], h, noon)).toEqual({
      errors: ["ERROR tiktok @lima.creator: 2 of 2 videos unread for 7 days or more"],
      alert: null,
    });
  });

  // Half is the line, and a read elsewhere on the account does not excuse it.
  it("half an account unread for 7 days is an ERROR though its other half is fresh", () => {
    const noon = new Date("2026-10-30T16:20:00Z");
    const gone = video({ lastReadAt: new Date(noon.getTime() - 8 * DAY).toISOString() });
    const fresh = video({ lastReadAt: new Date(noon.getTime() - HOUR).toISOString() });
    const report = (videos: HealthVideo[]) =>
      healthReport([], accountHealth(accounts, videos, noon), noon).errors;
    expect(report([gone, gone, fresh, fresh])).toEqual([
      "ERROR tiktok @lima.creator: 2 of 4 videos unread for 7 days or more",
    ]);
    expect(report([gone, fresh, fresh])).toEqual([]);
  });

  it("a cross-post lookup failure or an unproven short listing is not a missed listing", () => {
    const { errors } = healthReport(
      [
        { job: "instagram-full", status: "partial", errors: ["crosspost listing: HTTP 500"] },
        {
          job: "tiktok-full",
          status: "partial",
          errors: ["@hotelcreator listing incomplete: 52 of unknown"],
        },
        { job: "facebook-full", status: "partial", errors: ["limacreator listing: HTTP 500"] },
      ],
      [],
      NOW,
    );
    expect(errors.map((e) => e.split(" ")[0])).toEqual(["note:", "note:", "ERROR"]);
  });
});

// Lima's reel CReel100010 (uploaded 2026-10-18 19:06Z, 668 Instagram
// videos on the account) answers 403 "age restricted" since its last
// ScrapeCreators read at 2026-10-30 18:30Z.
describe("restricted videos", () => {
  const ig: HealthAccount[] = [{ id: "lima", handle: "lima.creator", platform: "instagram" }];
  const healthAt = (now: Date, restricted: HealthVideo["restricted"]) => {
    const fresh = Array.from(
      { length: 667 },
      (): HealthVideo => ({
        platform: "instagram",
        accountId: "lima",
        uploadedAt: "2026-09-01T00:00:00Z",
        firstSeenAt: "2026-10-01T00:00:00Z",
        lastReadAt: new Date(now.getTime() - 2 * HOUR).toISOString(),
      }),
    );
    const reel: HealthVideo = {
      platform: "instagram",
      accountId: "lima",
      uploadedAt: "2026-10-18T19:06:09Z",
      firstSeenAt: "2026-10-18T20:57:34Z",
      lastReadAt: "2026-10-30T18:30:58Z",
      restricted,
    };
    return healthReport([], accountHealth(ig, [...fresh, reel], now), now).errors;
  };
  const restriction = (reads: Array<{ source: string; at: string }>) => ({
    reason: "age restricted",
    since: "2026-10-31T06:20:40Z",
    external: "CReel100010",
    reads,
  });
  const sc = { source: "scrapecreators", at: "2026-10-30T18:30:58Z" };

  it("today, before the fix: the reel is an overdue count and drops out of health after 7 days", () => {
    const now = new Date("2026-10-31T12:30:00Z");
    expect(healthAt(now, null)).toEqual([
      "ERROR instagram @lima.creator: 1 of 668 videos past their read promise, the latest 6 h late",
    ]);
    // Never recorded as restricted, it would vanish from health on 11-06.
    expect(healthAt(new Date("2026-11-07T00:00:00Z"), null)).toEqual([]);
  });

  it("a fallback read within its promise is a WARN naming the reel, the source and the time", () => {
    const now = new Date("2026-11-01T10:00:00Z");
    const lines = healthAt(
      now,
      restriction([sc, { source: "imported", at: "2026-10-31T21:59:13Z" }]),
    );
    expect(lines).toEqual([
      "WARN instagram @lima.creator: reel CReel100010 age restricted since 2026-10-31 06:20Z, read by imported at 2026-10-31 21:59Z",
    ]);
    expect(lines.some((l) => l.startsWith("ERROR"))).toBe(false);
  });

  it("an Instagram Graph read is a fallback within the video's own cadence", () => {
    const now = new Date("2026-11-01T10:00:00Z");
    expect(
      healthAt(now, restriction([sc, { source: "ig_graph", at: "2026-11-01T00:30:00Z" }])),
    ).toEqual([
      "WARN instagram @lima.creator: reel CReel100010 age restricted since 2026-10-31 06:20Z, read by ig_graph at 2026-11-01 00:30Z",
    ]);
    // 12 h band plus 1.5 h slack: 13.6 h after the Graph read it no longer counts.
    expect(
      healthAt(
        new Date("2026-11-01T14:06:00Z"),
        restriction([sc, { source: "ig_graph", at: "2026-11-01T00:30:00Z" }]),
      )[0],
    ).toMatch(/^ERROR /);
  });

  it("no source within its promise is an ERROR, and it never drops out, however long", () => {
    const late = healthAt(
      new Date("2026-11-01T23:59:14Z"),
      restriction([sc, { source: "imported", at: "2026-10-31T21:59:13Z" }]),
    );
    expect(late).toEqual([
      "ERROR instagram @lima.creator: reel CReel100010 age restricted since 2026-10-31 06:20Z, no source read it within its promise (last read: imported at 2026-10-31 21:59Z)",
    ]);
    // After the import cutover nothing reads it: still an ERROR on day 30 and after.
    for (const day of ["2026-11-07T00:00:00Z", "2026-11-17T23:00:00Z", "2026-12-31T00:00:00Z"])
      expect(healthAt(new Date(day), restriction([sc]))).toEqual([
        "ERROR instagram @lima.creator: reel CReel100010 age restricted since 2026-10-31 06:20Z, no source read it within its promise (last read: scrapecreators at 2026-10-30 18:30Z)",
      ]);
  });

  it("a restricted reel we never read is counted, never left out", () => {
    const now = new Date("2026-11-01T10:00:00Z");
    const health = accountHealth(
      [{ id: "mike", handle: "mike.creator", platform: "instagram" }],
      [
        {
          platform: "instagram",
          accountId: "mike",
          uploadedAt: "2026-08-31T00:00:00Z",
          firstSeenAt: "2026-09-01T02:27:25Z",
          lastReadAt: null,
          restricted: {
            reason: "age restricted",
            since: "2026-11-01T06:20:00Z",
            external: "CReel100011",
            reads: [],
          },
        },
      ],
      now,
    );
    expect(health[0]).toMatchObject({ videos: 1, neverRead: 0, unreadable: 0 });
    expect(healthReport([], health, now).errors).toEqual([
      "ERROR instagram @mike.creator: reel CReel100011 age restricted since 2026-11-01 06:20Z, no source read it within its promise (last read: never)",
    ]);
  });
});
