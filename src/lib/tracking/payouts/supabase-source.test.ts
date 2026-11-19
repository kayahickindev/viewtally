import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { payoutReadings, supabaseCreatorsSource } from "./supabase-source";
import { createCreatorsApi } from "./engine";
import { MAX_ROWS, postgrestFake, type Row } from "./__fixtures__/postgrest-fake";

const fakeClient = (tables: Record<string, Row[]>) =>
  postgrestFake(
    Object.fromEntries(
      Object.entries(tables).map(([t, rows]) => [
        t,
        rows.map((r) => ({ workspace_id: "ws", ...r })),
      ]),
    ),
  ).client;

describe("supabaseCreatorsSource accounts", () => {
  const client = () =>
    fakeClient({
      creators: [
        {
          id: "c1",
          name: "Lima",
          group_id: "g1",
          offboarded_at: null,
          status: "active",
        },
      ],
      creator_groups: [
        {
          id: "g1",
          name: "Northwind Creators",
          currency: "USD",
          posted_on_or_after: "2026-08-01",
          bonus_window_days: 30,
          milestones: [{ views: 10000, cents: 1000 }],
          created_at: "2026-08-01T00:00:00Z",
        },
      ],
      creator_accounts: [
        { id: "a1", platform: "instagram", handle: "live", creator_id: "c1", status: "active" },
        { id: "a2", platform: "tiktok", handle: "stopped", creator_id: "c1", status: "archived" },
        { id: "a3", platform: "facebook", handle: "paused", creator_id: "c1", status: "paused" },
        { id: "a4", platform: "tiktok", handle: "spare", creator_id: null, status: "active" },
        { id: "a5", platform: "tiktok", handle: "gone", creator_id: null, status: "archived" },
      ],
      videos: [
        {
          id: "v1",
          account_id: "a1",
          platform: "instagram",
          caption: null,
          url: "u1",
          uploaded_at: "2026-10-02T00:00:00Z",
          vendor_upload_day: null,
          tracking_mode: "account",
        },
        {
          id: "v2",
          account_id: "a2",
          platform: "tiktok",
          caption: null,
          url: "u2",
          uploaded_at: "2026-10-03T00:00:00Z",
          vendor_upload_day: null,
          tracking_mode: "account",
        },
      ],
    });

  it("keeps a creator's stopped (archived) and paused accounts, so their posts stay on the statement", async () => {
    const source = supabaseCreatorsSource(client(), "ws");
    const [lima] = await source.creators();
    expect(lima.accounts.map((a) => a.handle).sort()).toEqual(["live", "paused", "stopped"]);
    const videos = await source.videos(lima.accounts.map((a) => a.id));
    expect(videos.map((v) => [v.id, v.handle])).toEqual([
      ["v1", "live"],
      ["v2", "stopped"],
    ]);
  });

  it("reads the one program", async () => {
    const source = supabaseCreatorsSource(client(), "ws");
    expect(await source.program()).toEqual({
      id: "g1",
      name: "Northwind Creators",
      currency: "USD",
      postedOnOrAfter: "2026-08-01",
      bonusWindowDays: 30,
      milestones: [{ views: 10000, cents: 1000 }],
    });
  });

  it("offers only tracked accounts to link", async () => {
    const source = supabaseCreatorsSource(client(), "ws");
    expect((await source.freeAccounts()).map((a) => a.handle)).toEqual(["spare"]);
  });
});

describe("a cross-posted reel on the ledger", () => {
  const program = {
    id: "g1",
    name: "Program",
    currency: "USD",
    posted_on_or_after: null,
    bonus_window_days: 30,
    milestones: [{ views: 10000, cents: 1000 }],
    created_at: "2026-08-01T00:00:00Z",
  };
  const reel = (id: string, account: string, platform: string, extra: Row = {}): Row => ({
    id,
    account_id: account,
    platform,
    external_id: `x-${id}`,
    crosspost_external_id: null,
    caption: null,
    url: `u-${id}`,
    uploaded_at: "2026-09-10T12:00:00Z",
    vendor_upload_day: null,
    tracking_mode: "account",
    ...extra,
  });
  const setup = (basis: string, fbCreator = "c1") =>
    postgrestFake(
      {
        creator_groups: [{ workspace_id: "ws", ...program }],
        creators: [
          {
            workspace_id: "ws",
            id: "c1",
            name: "Lima",
            group_id: "g1",
            offboarded_at: null,
            status: "active",
          },
          {
            workspace_id: "ws",
            id: "c2",
            name: "Mike",
            group_id: "g1",
            offboarded_at: null,
            status: "active",
          },
        ],
        creator_accounts: [
          {
            workspace_id: "ws",
            id: "ig",
            platform: "instagram",
            handle: "lima",
            creator_id: "c1",
            status: "active",
            views_basis: basis,
          },
          {
            workspace_id: "ws",
            id: "fb",
            platform: "facebook",
            handle: "lima.page",
            creator_id: fbCreator,
            status: "active",
            views_basis: "unverified",
          },
        ],
        videos: [
          // The reel's count is Instagram's 40,000 plus its Facebook copy's 20,000.
          {
            workspace_id: "ws",
            ...reel("igReel", "ig", "instagram", { crosspost_external_id: "FB1" }),
          },
          { workspace_id: "ws", ...reel("fbCopy", "fb", "facebook", { external_id: "FB1" }) },
          { workspace_id: "ws", ...reel("fbOwn", "fb", "facebook", { external_id: "FB2" }) },
        ],
      },
      (id) => ({
        views: id === "igReel" ? 60000 : 20000,
        method: "snapshot",
        source: "scrapecreators",
        captured_at: "2026-10-10T20:00:00Z",
      }),
    ).client;

  const lines = async (client: SupabaseClient) => {
    const api = createCreatorsApi(
      supabaseCreatorsSource(client, "ws", new Date("2026-11-18T12:00:00Z")),
    );
    const view = await api.overview("2026-W37");
    return view.rows.flatMap((r) =>
      r.lines.map((l) => [r.creator.name, l.videoId, l.milestoneCents]),
    );
  };

  it("pays the Facebook copy of a combined reel once, through the reel", async () => {
    expect(await lines(setup("combined"))).toEqual([
      ["Lima", "igReel", 1000],
      ["Lima", "fbOwn", 1000],
    ]);
  });

  it("drops the copy even when the page pays another creator", async () => {
    expect(await lines(setup("combined", "c2"))).toEqual([
      ["Lima", "igReel", 1000],
      ["Mike", "fbOwn", 1000],
    ]);
  });

  it("keeps the Facebook reel when the Instagram count is Instagram's alone", async () => {
    expect((await lines(setup("instagram_only"))).map(([, id]) => id).sort()).toEqual([
      "fbCopy",
      "fbOwn",
      "igReel",
    ]);
  });
});

describe("supabaseCreatorsSource roster writes", () => {
  const A1 = "11111111-1111-4111-8111-111111111111";
  /** Records every rpc; answers each with `reply`. */
  function rpcClient(reply: { data?: unknown; error?: { code: string; message: string } }) {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const writes: string[] = [];
    const client = {
      schema: () => ({
        rpc: async (fn: string, args: Record<string, unknown>) => {
          calls.push({ fn, args });
          return { data: reply.data ?? null, error: reply.error ?? null };
        },
        from: (t: string) => {
          writes.push(t);
          throw new Error(`no table writes: ${t}`);
        },
      }),
    } as unknown as SupabaseClient;
    return { client, calls, writes };
  }

  it("saves through tracking.save_creator in one call, off-boarding included", async () => {
    const { client, calls, writes } = rpcClient({ data: "c1" });
    const source = supabaseCreatorsSource(client, "ws", new Date("2026-10-29T12:00:00Z"));
    expect(
      await source.saveCreator("c1", { name: "Hotel", accountIds: [A1], groupId: "g1" }, true),
    ).toBe("c1");
    await source.saveCreator(
      null,
      { name: "Hotel", accountIds: [], groupId: "g1", moveAccounts: true },
      null,
    );
    expect(calls).toEqual([
      {
        fn: "save_creator",
        args: {
          p_workspace_id: "ws",
          p_creator_id: "c1",
          p_name: "Hotel",
          p_group_id: "g1",
          p_account_ids: [A1],
          p_offboard: true,
          p_move_accounts: false,
        },
      },
      {
        fn: "save_creator",
        args: {
          p_workspace_id: "ws",
          p_creator_id: null,
          p_name: "Hotel",
          p_group_id: "g1",
          p_account_ids: [],
          p_offboard: null,
          p_move_accounts: true,
        },
      },
    ]);
    expect(writes).toEqual([]);
  });

  it("refuses an id that is not a uuid before any write", async () => {
    const { client, calls } = rpcClient({ data: "c1" });
    const source = supabaseCreatorsSource(client, "ws");
    await expect(
      source.saveCreator(null, { name: "X", accountIds: [A1, "x"], groupId: "g1" }, null),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
  });

  it("answers the function's refusals as 400, 404 and 409", async () => {
    const save = (code: string, message: string) =>
      supabaseCreatorsSource(rpcClient({ error: { code, message } }).client, "ws").saveCreator(
        null,
        { name: "X", accountIds: [A1], groupId: "g1" },
        null,
      );
    await expect(save("PT400", `unknown account ${A1}`)).rejects.toMatchObject({ status: 400 });
    await expect(save("PT404", "creator not found")).rejects.toMatchObject({ status: 404 });
    const taken = save("PT409", "@lima (tiktok) is linked to Lima");
    await expect(taken).rejects.toMatchObject({ status: 409 });
    await expect(taken).rejects.toThrow(/@lima \(tiktok\) is linked to Lima.*moveAccounts/);
    await expect(save("42P01", "boom")).rejects.toThrow("save creator: boom");
  });
});

// Production scale: about 6,850 videos sit on
// fewer than 200 linked accounts, so one in() chunk of accounts pages past
// 1,000 videos, and the day-30 readings run past one 1,000-row answer.
describe("supabaseCreatorsSource at ledger scale", () => {
  const ACCOUNTS = 150;
  const PER_ACCOUNT = 8; // 1,200 September posts, all on one creator
  const NOW = new Date("2026-11-01T12:00:00Z");
  const pad = (n: number) => String(n).padStart(3, "0");
  const accountIds = Array.from({ length: ACCOUNTS }, (_, i) => `a${pad(i)}`);
  // Unlinked accounts with one post each: with the members, past one in() chunk of 200.
  const spareIds = Array.from({ length: 100 }, (_, i) => `b${pad(i)}`);

  const video = (id: string, account: string, extra: Row = {}): Row => ({
    workspace_id: "ws",
    id,
    account_id: account,
    platform: "instagram",
    caption: null,
    url: `https://example.com/${id}`,
    uploaded_at: "2026-09-05T12:00:00Z",
    vendor_upload_day: null,
    tracking_mode: "account",
    ...extra,
  });

  function fixture() {
    return postgrestFake(
      {
        creator_groups: [
          {
            workspace_id: "ws",
            id: "g1",
            name: "Northwind Creators",
            currency: "USD",
            posted_on_or_after: "2026-08-01",
            bonus_window_days: 30,
            milestones: [{ views: 10_000, cents: 1000 }],
            created_at: "2026-08-01T00:00:00Z",
          },
          // An older program in another workspace: never this workspace's program.
          {
            workspace_id: "other",
            id: "g0",
            name: "Elsewhere",
            currency: "EUR",
            posted_on_or_after: null,
            bonus_window_days: 7,
            milestones: [],
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        creators: [
          {
            workspace_id: "ws",
            id: "c1",
            name: "Many",
            group_id: "g1",
            offboarded_at: null,
            status: "active",
          },
          // The removed Bravo: archived, still in the group.
          {
            workspace_id: "ws",
            id: "c2",
            name: "Bravo",
            group_id: "g1",
            offboarded_at: "2026-10-01T00:00:00Z",
            status: "archived",
          },
          {
            workspace_id: "other",
            id: "c3",
            name: "Elsewhere",
            group_id: "g1",
            offboarded_at: null,
            status: "active",
          },
        ],
        creator_accounts: [
          ...accountIds.map((id) => ({
            workspace_id: "ws",
            id,
            platform: "instagram",
            handle: `h${id}`,
            creator_id: "c1",
            status: "active",
          })),
          ...spareIds.map((id) => ({
            workspace_id: "ws",
            id,
            platform: "tiktok",
            handle: `h${id}`,
            creator_id: null,
            status: "active",
          })),
          // Another workspace's account that points at c1: never on c1's statement.
          {
            workspace_id: "other",
            id: "o1",
            platform: "instagram",
            handle: "elsewhere",
            creator_id: "c1",
            status: "active",
          },
          {
            workspace_id: "ws",
            id: "z1",
            platform: "tiktok",
            handle: "bravo",
            creator_id: "c2",
            status: "active",
          },
        ],
        videos: [
          ...accountIds.flatMap((a) =>
            Array.from({ length: PER_ACCOUNT }, (_, k) =>
              video(`v-${a}-${k}`, a, { uploaded_at: `2026-09-0${k + 1}T12:00:00Z` }),
            ),
          ),
          ...spareIds.map((b) => video(`v-${b}`, b, { platform: "tiktok" })),
          // A single-tracked post the collector stamped with its account (meta-collector.ts).
          video("single", "a000", { tracking_mode: "single" }),
          video("bravo", "z1", { platform: "tiktok" }),
          video("elsewhere", "a000", { workspace_id: "other" }),
          // The imported upload day is Aug 31; the UTC day of uploaded_at is Sep 1.
          video("edge", "a001", {
            uploaded_at: "2026-09-01T03:00:00Z",
            vendor_upload_day: "2026-08-31",
          }),
        ],
      },
      () => ({ views: 12_000, method: "snapshot", source: "imported", captured_at: null }),
    );
  }

  it("pages one in() chunk of accounts past the first 1,000 videos", async () => {
    const { client, calls } = fixture();
    const videos = await supabaseCreatorsSource(client, "ws", NOW).videos(accountIds);
    expect(videos).toHaveLength(ACCOUNTS * PER_ACCOUNT + 1); // + edge
    expect(new Set(videos.map((v) => v.id)).size).toBe(videos.length);
    expect(videos.map((v) => v.id)).toContain("v-a149-7");
    // The cap really was hit: the filters matched more rows than one answer carries.
    expect(calls.some((c) => c.table === "videos" && c.matched > MAX_ROWS)).toBe(true);
  });

  it("reads every in() chunk of accounts", async () => {
    const { client } = fixture();
    const source = supabaseCreatorsSource(client, "ws", NOW);
    const ids = (await source.videos([...accountIds, ...spareIds])).map((v) => v.id);
    expect(ids).toHaveLength(ACCOUNTS * PER_ACCOUNT + 1 + spareIds.length);
    expect(ids).toContain("v-b099");
  });

  it("pays only account-tracked videos, never a single video on a member account", async () => {
    const { client } = fixture();
    const ids = (await supabaseCreatorsSource(client, "ws", NOW).videos(accountIds)).map(
      (v) => v.id,
    );
    expect(ids).not.toContain("single");
  });

  it("reads only this workspace's videos, accounts and program", async () => {
    const { client } = fixture();
    const source = supabaseCreatorsSource(client, "ws", NOW);
    expect((await source.videos(accountIds)).map((v) => v.id)).not.toContain("elsewhere");
    const [many] = await source.creators();
    expect(many.accounts.map((a) => a.id)).not.toContain("o1");
    expect((await source.program())?.id).toBe("g1");
  });

  it("keeps the ledger's upload day at the call site: the imported day, not the UTC day", async () => {
    const { client } = fixture();
    const videos = await supabaseCreatorsSource(client, "ws", NOW).videos(["a001"]);
    expect(videos.find((v) => v.id === "edge")?.uploadDay).toBe("2026-08-31");
    expect(videos.find((v) => v.id === "v-a001-0")?.uploadDay).toBe("2026-09-01");
  });

  it("leaves archived creators off the roster", async () => {
    const { client } = fixture();
    const creators = await supabaseCreatorsSource(client, "ws", NOW).creators();
    expect(creators.map((c) => c.name)).toEqual(["Many"]);
    expect(creators[0].accounts).toHaveLength(ACCOUNTS);
  });

  it("reads every day-30 pair past one 1,000-row answer", async () => {
    const { client, calls } = fixture();
    const pairs = Array.from({ length: 2_500 }, (_, i) => [`v${i}`, "2026-10-05"] as const);
    const readings = await payoutReadings(client, pairs, "2026-11-01");
    expect(readings.size).toBe(2_500);
    expect(readings.get("v2499|2026-10-05")?.views).toBe(12_000);
    expect(calls.every((c) => c.matched <= MAX_ROWS)).toBe(true);
  });

  it("the September ledger pays all 1,200 posts, and only the member's", async () => {
    const { client } = fixture();
    const api = createCreatorsApi(supabaseCreatorsSource(client, "ws", NOW));
    const sep = await api.overview("2026-W37");
    expect(sep.selected.month).toBe("2026-09");
    expect(sep.rows.map((r) => r.creator.name)).toEqual(["Many"]);
    expect(sep.selected.posts).toBe(ACCOUNTS * PER_ACCOUNT);
    expect(sep.selected.unconfirmed).toBe(0);
    expect(sep.selected.bonusCents).toBe(ACCOUNTS * PER_ACCOUNT * 1000);
    const aug = sep.months.find((m) => m.month === "2026-08");
    expect(aug?.posts).toBe(1); // edge, by the imported upload day
  });
});
