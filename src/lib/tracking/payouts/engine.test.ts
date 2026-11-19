import { describe, expect, it } from "vitest";
import { createCreatorsApi, type CreatorsSource, type VideoInfo } from "./engine";
import type { Reading } from "./rules";
import type { Creator, Program } from "./types";

const MILESTONES = [
  { views: 10_000, cents: 1000 },
  { views: 50_000, cents: 2000 },
  { views: 100_000, cents: 6000 },
];

function memorySource(today = "2026-10-28") {
  const program: Program = {
    id: "g1",
    name: "Northwind Creators",
    currency: "USD",
    postedOnOrAfter: "2026-08-01",
    bonusWindowDays: 30,
    milestones: MILESTONES,
  };
  const creators: Creator[] = [
    {
      id: "c1",
      name: "Lima",
      groupId: "g1",
      offboardedAt: null,
      accounts: [{ id: "a1", platform: "instagram", handle: "lima.creator" }],
    },
    {
      id: "c2",
      name: "Hotel",
      groupId: "g1",
      offboardedAt: "2026-09-20T12:00:00Z",
      accounts: [{ id: "a2", platform: "tiktok", handle: "hotelcreator" }],
    },
    { id: "c3", name: "Juliet", groupId: null, offboardedAt: null, accounts: [] },
  ];
  const v = (id: string, accountId: string, uploadDay: string): VideoInfo => ({
    id,
    accountId,
    platform: accountId === "a1" ? "instagram" : "tiktok",
    handle: accountId === "a1" ? "lima.creator" : "hotelcreator",
    caption: `Caption ${id}`,
    url: `https://example.com/${id}`,
    uploadDay,
  });
  const videos = [
    v("old", "a1", "2026-07-20"), // before the program's start: never earns
    v("aug", "a1", "2026-08-02"), // day 30 = Sep 1
    v("sep", "a1", "2026-09-10"),
    v("oct", "a1", "2026-10-20"), // window open until Nov 19
    v("jakeAug", "a2", "2026-08-03"),
  ];
  // Views by video and day: the reading is the last value on or before the day.
  const series: Record<string, [string, number][]> = {
    old: [
      ["2026-07-20", 200_000],
      ["2026-10-28", 310_000],
    ],
    aug: [
      ["2026-08-02", 1_000],
      ["2026-09-01", 98_891],
      ["2026-10-28", 120_000],
    ],
    sep: [
      ["2026-09-10", 500],
      ["2026-10-10", 60_000],
      ["2026-10-28", 61_000],
    ],
    oct: [
      ["2026-10-20", 5_000],
      ["2026-10-28", 12_000],
    ],
    jakeAug: [
      ["2026-08-03", 100],
      ["2026-09-02", 9_885],
    ],
  };
  // A video's reading method can be forced, e.g. "carried" when no read came after day 30.
  const methods: Record<string, string> = {};
  const reading = (id: string, day: string): Reading => {
    const pts = series[id].filter(([d]) => d <= day);
    const [d, views] = pts.at(-1) ?? series[id][0];
    return {
      views,
      method: methods[id] ?? (pts.length ? "snapshot" : "backfill"),
      source: "imported",
      capturedAt: `${d}T12:00:00Z`,
    };
  };
  const writes: unknown[] = [];
  const source: CreatorsSource = {
    today,
    program: async () => program,
    creators: async () => creators,
    freeAccounts: async () => [{ id: "a9", platform: "tiktok", handle: "spare" }],
    videos: async (ids) => videos.filter((x) => ids.includes(x.accountId)),
    readings: async (pairs) =>
      new Map(pairs.map(([id, day]) => [`${id}|${day}`, reading(id, day)])),
    saveCreator: async (id, c, off) => {
      writes.push({ id, ...c, off });
      const cid = id ?? `c${creators.length + 1}`;
      const prev = creators.find((x) => x.id === cid);
      const row: Creator = {
        id: cid,
        name: c.name,
        groupId: c.groupId,
        offboardedAt:
          off == null ? (prev?.offboardedAt ?? null) : off ? `${today}T12:00:00Z` : null,
        accounts: c.accountIds.map((a) => ({ id: a, platform: "tiktok", handle: a })),
      };
      if (prev) creators[creators.indexOf(prev)] = row;
      else creators.push(row);
      return cid;
    },
  };
  return { source, methods, creators, writes };
}

describe("creators overview", () => {
  it("shows the one program read-only and every month from its start, newest first", async () => {
    const { source } = memorySource();
    const view = await createCreatorsApi(source).overview(null);
    expect(view.program).toMatchObject({
      name: "Northwind Creators",
      bonusWindowDays: 30,
      milestones: MILESTONES,
    });
    expect(
      view.months.map((m) => [
        m.month,
        m.bonusCents,
        m.posts,
        m.earningPosts,
        m.openWindows,
        m.current,
      ]),
    ).toEqual([
      ["2026-10", 1000, 1, 1, 1, true], // oct to date: 12,000, the $10 tier, window open
      ["2026-09", 2000, 1, 1, 0, false], // sep read at Oct 10: 60,000
      ["2026-08", 2000, 2, 1, 0, false], // aug read at Sep 1: 98,891; Hotel's 9,885 earns nothing
    ]);
    expect(view.months[2]).toMatchObject({
      range: "Aug 1 - Aug 31",
      paysOn: "2026-10-01",
      week: "2026-W32",
    });
    expect(view.selected.month).toBe("2026-10");
  });

  it("a month's rows: the program's creators with their posts, day-30 views and bonus", async () => {
    const { source } = memorySource();
    const view = await createCreatorsApi(source).overview("2026-W32");
    expect(view.selected.month).toBe("2026-08");
    expect(
      view.rows.map((r) => [
        r.creator.name,
        r.posts,
        r.earningPosts,
        r.views,
        r.bonusCents,
        r.active,
      ]),
    ).toEqual([
      ["Hotel", 1, 0, 9_885, 0, false],
      ["Lima", 1, 1, 98_891, 2000, true],
    ]);
    expect(view.rows[1].lines[0]).toMatchObject({
      videoId: "aug",
      views: 98_891,
      milestone: { views: 50_000 },
      windowOpen: false,
    });
    expect(view.outside.map((c) => c.name)).toEqual(["Juliet"]);
    expect(view.freeAccounts).toHaveLength(1);
  });

  it("a post before the program's start shows but earns nothing", async () => {
    const { source } = memorySource();
    const view = await createCreatorsApi(source).overview("2026-W30"); // July
    const lima = view.rows.find((r) => r.creator.name === "Lima")!;
    expect(lima.lines.map((l) => [l.videoId, l.eligible, l.milestoneCents])).toEqual([
      ["old", false, 0],
    ]);
  });

  it("counts unconfirmed closed windows per month and per creator", async () => {
    const { source, methods } = memorySource();
    methods.sep = "carried";
    const view = await createCreatorsApi(source).overview("2026-W37");
    expect(view.months.find((m) => m.month === "2026-09")!.unconfirmed).toBe(1);
    expect(view.rows.find((r) => r.creator.name === "Lima")!.unconfirmed).toBe(1);
  });

  it("with no program yet, the page says so", async () => {
    const { source } = memorySource();
    source.program = async () => null;
    const view = await createCreatorsApi(source).overview(null);
    expect(view.program).toBeNull();
    expect(view.rows).toEqual([]);
  });
});

describe("calendar months, not week-aligned periods", () => {
  // Week-aligned periods Aug 3 - Sep 6 and Sep 7 - Oct 4 would put Sep 1 to 6
  // in "August" and Oct 1 to 4 in "September". Here each is its own calendar month.
  function edges() {
    const m = memorySource("2026-10-28");
    const add = (id: string, uploadDay: string, views: number) => {
      const base = m.source.videos;
      m.source.videos = async (ids) => [
        ...(await base(ids)),
        ...(ids.includes("a2")
          ? [
              {
                id,
                accountId: "a2",
                platform: "tiktok",
                handle: "hotelcreator",
                caption: null,
                url: `https://example.com/${id}`,
                uploadDay,
              },
            ]
          : []),
      ];
      const reads = m.source.readings;
      m.source.readings = async (pairs) => {
        const out = await reads(pairs.filter(([v]) => v !== id));
        for (const [v, day] of pairs)
          if (v === id)
            out.set(`${v}|${day}`, {
              views,
              method: "snapshot",
              source: "public",
              capturedAt: `${day}T23:20:00Z`,
            });
        return out;
      };
    };
    add("edgeSep1", "2026-09-01", 60_000);
    add("edgeSep6", "2026-09-06", 12_000);
    add("edgeOct1", "2026-10-01", 120_000);
    add("edgeAug31", "2026-08-31", 15_000);
    return m;
  }

  it("puts Sep 1 to 6 in September and Oct 1 in October, by upload day", async () => {
    const api = createCreatorsApi(edges().source);
    const ids = async (week: string) =>
      (await api.overview(week)).rows
        .flatMap((r) => r.lines.map((l) => l.videoId))
        .filter((v) => v.startsWith("edge"))
        .sort();
    expect(await ids("2026-W32")).toEqual(["edgeAug31"]);
    expect(await ids("2026-W37")).toEqual(["edgeSep1", "edgeSep6"]);
    expect(await ids("2026-W41")).toEqual(["edgeOct1"]);
    const view = await api.overview("2026-W37");
    expect(view.selected).toMatchObject({
      start: "2026-09-01",
      end: "2026-09-30",
      range: "Sep 1 - Sep 30",
    });
  });

  it("an off-boarded creator keeps earning on posts after the off-boarding (three of them)", async () => {
    const view = await createCreatorsApi(edges().source).overview("2026-W41");
    // Hotel was off-boarded on Sep 20; his Oct 1 post still reads and earns.
    const hotel = view.rows.find((r) => r.creator.name === "Hotel")!;
    expect(hotel.active).toBe(false);
    expect(hotel.lines.map((l) => [l.videoId, l.milestoneCents])).toEqual([["edgeOct1", 6000]]);
    expect(view.selected.bonusCents).toBe(1000 + 6000);
  });
});

describe("the roster", () => {
  it("a new creator joins the program with linked accounts", async () => {
    const { source, writes } = memorySource();
    const api = createCreatorsApi(source);
    await expect(api.saveCreator(null, { name: "" })).rejects.toMatchObject({ status: 400 });
    await api.saveCreator(null, { name: "November", accountIds: ["a9"], groupId: "elsewhere" });
    expect(writes).toEqual([
      {
        id: null,
        name: "November",
        accountIds: ["a9"],
        groupId: "g1",
        moveAccounts: false,
        off: null,
      },
    ]);
  });

  it("refuses account ids that are not a list of strings, before any write", async () => {
    const { source, writes } = memorySource();
    const api = createCreatorsApi(source);
    for (const accountIds of ["a9", [5], ["a9", null], { a: "a9" }])
      await expect(api.saveCreator(null, { name: "X", accountIds })).rejects.toMatchObject({
        status: 400,
      });
    await expect(
      api.saveCreator(null, { name: "X", accountIds: ["a9"], moveAccounts: "yes" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(writes).toEqual([]);
  });

  it("passes an explicit move on, and nothing else asks for one", async () => {
    const { source, writes } = memorySource();
    const api = createCreatorsApi(source);
    await api.saveCreator("c1", { name: "Lima", accountIds: ["a1", "a1"] });
    await api.saveCreator("c1", { name: "Lima", accountIds: ["a1"], moveAccounts: true });
    expect(writes).toEqual([
      { id: "c1", name: "Lima", accountIds: ["a1"], groupId: "g1", moveAccounts: false, off: null },
      { id: "c1", name: "Lima", accountIds: ["a1"], groupId: "g1", moveAccounts: true, off: null },
    ]);
  });

  it("off-boards and re-boards a creator, keeping the program", async () => {
    const { source, creators } = memorySource();
    const api = createCreatorsApi(source);
    await api.saveCreator("c1", { name: "Lima", accountIds: ["a1"], offboard: true });
    expect(creators.find((c) => c.id === "c1")).toMatchObject({
      groupId: "g1",
      offboardedAt: "2026-10-28T12:00:00Z",
    });
    await api.saveCreator("c1", { name: "Lima", accountIds: ["a1"], offboard: false });
    expect(creators.find((c) => c.id === "c1")!.offboardedAt).toBeNull();
    await expect(api.saveCreator("nope", { name: "X" })).rejects.toMatchObject({ status: 404 });
  });
});
