// A re-read through the real store keeps a video
// on its account. The column allows null and the service role bypasses the
// guard trigger, so a null written here would take the video off the ledger.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createFakeClient, createFakeState, type Op } from "../../test/fake-supabase";
import { runInstagramCollector } from "./meta-collector";
import { ScHttpError, type ScClient } from "./scrapecreators";
import { supabaseCollectorStore } from "./supabase-collector-store";
import type { TikTokVideo } from "./tiktok";
import { runTikTokCollector, type CollectorSources } from "./tiktok-collector";

const WS = "ws";
const NOW = new Date("2026-10-28T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const opts = { now: () => NOW };

type Row = Record<string, unknown>;

const videoRow = (externalId: string, platform: string, extra: Row = {}): Row => ({
  id: `id-${externalId}`,
  workspace_id: WS,
  external_id: externalId,
  platform,
  url: `https://example.test/${externalId}`,
  uploaded_at: ago(3).toISOString(),
  account_id: "acc-1",
  tracking_mode: "account",
  is_removed: false,
  public_miss_at: null,
  restricted_at: null,
  ...extra,
});

const accountRow = (platform: string): Row => ({
  id: "acc-1",
  workspace_id: WS,
  handle: "creator",
  platform,
  status: "active",
  external_id: null,
  crosspost_profile_id: null,
  crosspost_profile_url: null,
  crosspost_checked_at: NOW.toISOString(),
  views_basis: "instagram_only",
});

/**
 * The little of Postgres these paths depend on: eq, in and not-null filters
 * apply, a read of videos returns only the columns it selects (keepKnown would
 * otherwise restore what it never read), and an upsert changes only the columns
 * it sends, as ON CONFLICT DO UPDATE does. Other writes to videos are not applied.
 */
function fakeDb(videos: Row[], accounts: Row[] = []) {
  const rows = new Map(videos.map((v) => [v.external_id as string, { ...v }]));
  const state = createFakeState();
  const applies = (op: Op, row: Row) =>
    op.filters.every((f) => {
      if (f.kind === "eq") return row[f.column] === f.value;
      if (f.kind === "in") return (f.value as unknown[]).includes(row[f.column]);
      if (f.kind === "not") return row[f.column] !== null;
      return true;
    });
  state.rpc = () => ({ data: [], error: null });
  state.resolve = (op) => {
    if (op.table === "tracking.sync_runs" && op.action === "insert") return { data: { id: 1 } };
    if (op.table === "tracking.creator_accounts")
      return { data: accounts.filter((a) => applies(op, a)) };
    if (op.table !== "tracking.videos") return undefined;
    if (op.action === "upsert") {
      const written = (op.payload as Row[]).map((p) => {
        const key = p.external_id as string;
        const merged = { ...(rows.get(key) ?? { id: `new-${key}`, account_id: null }), ...p };
        rows.set(key, merged);
        return merged;
      });
      return { data: written };
    }
    const columns = (op.columns ?? "").split(",").map((c) => c.trim());
    return {
      data: [...rows.values()]
        .filter((r) => applies(op, r))
        .map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))),
    };
  };
  const client = createFakeClient(state) as unknown as SupabaseClient;
  return {
    client,
    state,
    row: (externalId: string) => rows.get(externalId)!,
    upserted: () =>
      state.ops
        .filter((op) => op.table === "tracking.videos" && op.action === "upsert")
        .flatMap((op) => op.payload as Row[]),
    snapshotIds: () =>
      state.ops
        .filter((op) => op.table === "tracking.video_snapshots" && op.action === "insert")
        .flatMap((op) => op.payload as Row[])
        .map((r) => r.video_id),
  };
}

const read = (externalId: string): TikTokVideo => ({
  externalId,
  url: `https://www.instagram.com/reel/${externalId}`,
  uploadedAt: ago(3).toISOString(),
  caption: "",
  durationSeconds: 10,
  sound: null,
  views: 100,
  likes: 1,
  comments: 0,
  shares: null,
  saves: null,
  handle: "creator",
});

describe("saveVideos and the account a video sits on", () => {
  it("a re-read with no account sends no account_id, so the video stays on its account", async () => {
    const db = fakeDb([videoRow("R1", "instagram")]);
    const store = supabaseCollectorStore(db.client, WS, { platform: "instagram" });

    const ids = await store.saveVideos(null, [read("R1")]);

    expect(ids.get("R1")).toBe("id-R1");
    expect(db.upserted()).toHaveLength(1);
    expect(db.upserted()[0]).not.toHaveProperty("account_id");
    expect(db.row("R1").account_id).toBe("acc-1");
  });

  it("every batch of a long re-read leaves the account alone", async () => {
    const codes = Array.from({ length: 151 }, (_, i) => `R${i}`);
    const db = fakeDb(codes.map((c) => videoRow(c, "instagram")));
    const store = supabaseCollectorStore(db.client, WS, { platform: "instagram" });

    await store.saveVideos(null, codes.map(read));

    const batches = db.state.ops.filter(
      (op) => op.table === "tracking.videos" && op.action === "upsert",
    );
    expect(batches.map((op) => (op.payload as Row[]).length)).toEqual([150, 1]);
    expect(codes.filter((c) => db.row(c).account_id !== "acc-1")).toEqual([]);
  });

  it("a listing read does write its account: the branch that attaches a new video", async () => {
    const db = fakeDb([]);
    const store = supabaseCollectorStore(db.client, WS, { platform: "instagram" });

    await store.saveVideos("acc-1", [read("New")]);

    expect(db.upserted()[0].account_id).toBe("acc-1");
    expect(db.row("New").account_id).toBe("acc-1");
  });
});

describe("saveVideos and who a listed video belongs to", () => {
  const single = (externalId: string, accountId: string | null) =>
    videoRow(externalId, "instagram", { tracking_mode: "single", account_id: accountId });
  const storeWithLog = (db: ReturnType<typeof fakeDb>) => {
    const lines: string[] = [];
    const store = supabaseCollectorStore(db.client, WS, {
      platform: "instagram",
      log: (line) => lines.push(line),
    });
    return { store, lines };
  };

  it("a listing files a video tracked by link as its account's, so the ledger counts it", async () => {
    const db = fakeDb([single("Linked", null)]);
    const { store, lines } = storeWithLog(db);

    await store.saveVideos("acc-1", [read("Linked")]);

    expect(db.row("Linked")).toMatchObject({ account_id: "acc-1", tracking_mode: "account" });
    expect(lines).toEqual([]);
  });

  it("a link pasted under the listing account's handle is filed the same way", async () => {
    const db = fakeDb([single("Pasted", "acc-1")]);
    const { store } = storeWithLog(db);

    await store.saveVideos("acc-1", [read("Pasted")]);

    expect(db.row("Pasted")).toMatchObject({ account_id: "acc-1", tracking_mode: "account" });
  });

  it("a listing of another account never moves an account's video, and logs the conflict", async () => {
    const db = fakeDb([videoRow("Collab", "instagram")]);
    const { store, lines } = storeWithLog(db);

    const ids = await store.saveVideos("acc-2", [read("Collab")]);

    expect(ids.get("Collab")).toBe("id-Collab");
    expect(db.row("Collab")).toMatchObject({ account_id: "acc-1", tracking_mode: "account" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Collab.*acc-2.*acc-1/);
  });

  it("a link pasted under another account's handle stays a single on it, and is logged", async () => {
    const db = fakeDb([single("Other", "acc-2")]);
    const { store, lines } = storeWithLog(db);

    await store.saveVideos("acc-1", [read("Other")]);

    expect(db.row("Other")).toMatchObject({ account_id: "acc-2", tracking_mode: "single" });
    expect(lines).toHaveLength(1);
  });

  it("one batch writes each video its own way", async () => {
    const db = fakeDb([videoRow("Theirs", "instagram"), single("Linked", null)]);
    const { store } = storeWithLog(db);

    const ids = await store.saveVideos("acc-2", [read("New"), read("Theirs"), read("Linked")]);

    expect([...ids.keys()].sort()).toEqual(["Linked", "New", "Theirs"]);
    expect(db.row("New")).toMatchObject({ account_id: "acc-2", tracking_mode: "account" });
    expect(db.row("Theirs")).toMatchObject({ account_id: "acc-1", tracking_mode: "account" });
    expect(db.row("Linked")).toMatchObject({ account_id: "acc-2", tracking_mode: "account" });
    // Every upsert carries the same keys on each row, as a bulk upsert must.
    for (const op of db.state.ops.filter(
      (o) => o.table === "tracking.videos" && o.action === "upsert",
    )) {
      const keys = (op.payload as Row[]).map((p) => Object.keys(p).sort().join(","));
      expect(new Set(keys).size).toBe(1);
    }
  });
});

describe("removed videos due a re-read", () => {
  it("trackedVideos and singleVideos keep a removed video only while it is due a re-read", async () => {
    const db = fakeDb(
      [
        videoRow("Live", "tiktok"),
        videoRow("Due", "tiktok", { is_removed: true }),
        videoRow("Gone", "tiktok", { is_removed: true }),
        videoRow("DueSingle", "tiktok", {
          is_removed: true,
          tracking_mode: "single",
          account_id: null,
        }),
        videoRow("GoneSingle", "tiktok", {
          is_removed: true,
          tracking_mode: "single",
          account_id: null,
        }),
      ],
      [accountRow("tiktok")],
    );
    db.state.rpc = (name) =>
      name === "removed_videos_probe_due"
        ? { data: [{ video_id: "id-Due" }, { video_id: "id-DueSingle" }], error: null }
        : { data: [], error: null };
    const store = supabaseCollectorStore(db.client, WS, { platform: "tiktok" });

    expect((await store.trackedVideos!()).map((v) => v.externalId).sort()).toEqual([
      "Due",
      "DueSingle",
      "Live",
    ]);
    expect((await store.singleVideos()).map((v) => v.externalId)).toEqual(["DueSingle"]);
  });
});

describe("the collectors' re-reads through the real store", () => {
  const igPost = (code: string) => ({
    data: {
      xdt_shortcode_media: {
        shortcode: code,
        video_play_count: 500,
        taken_at_timestamp: Math.floor(ago(3).getTime() / 1000),
        video_duration: 10,
        owner: { username: "creator" },
      },
    },
  });
  const ageRestricted = () =>
    new ScHttpError(
      "/v1/instagram/post HTTP 403: Shoot it looks like the post is age restricted :( We only scrape public data, so we sadly can't scrape this :( You will not be charged any credits for this.",
      403,
    );
  /** Answers a listing with one reel and every post read but those it refuses. */
  const igClient = (refused: string[] = []): ScClient => ({
    creditsUsed: () => 0,
    async get(route, params) {
      if (route === "/v2/instagram/user/posts")
        return {
          items: [
            {
              code: "Listed",
              product_type: "clips",
              taken_at: Math.floor(ago(1).getTime() / 1000),
              like_count: 1,
              comment_count: 0,
              play_count: 9,
              ig_play_count: 9,
              video_duration: 10,
              user: { username: "creator" },
            },
          ],
          more_available: false,
        };
      if (route === "/v1/instagram/post") {
        const code = String(params.url).split("/").filter(Boolean).pop()!;
        if (refused.includes(code)) throw ageRestricted();
        return igPost(code);
      }
      throw new Error(`${route} HTTP 404: no route`);
    },
  });
  const igRun = async (db: ReturnType<typeof fakeDb>, sc: ScClient) => {
    const run = await runInstagramCollector(
      supabaseCollectorStore(db.client, WS, { platform: "instagram" }),
      sc,
      { ...opts, readProfiles: false },
    );
    expect(run.counts.errors).toEqual([]);
    expect(run.status).toBe("ok");
  };

  it("an account's unlisted reel read from its post stays on the account", async () => {
    const db = fakeDb([videoRow("Unlisted", "instagram")], [accountRow("instagram")]);

    await igRun(db, igClient());

    expect(db.row("Unlisted").account_id).toBe("acc-1");
    expect(db.row("Listed").account_id).toBe("acc-1");
    expect(db.upserted().map((p) => p.external_id)).toContain("Unlisted");
    expect(db.snapshotIds()).toContain("id-Unlisted");
  });

  it("an account's restricted reel whose read gets through stays on the account", async () => {
    const db = fakeDb(
      [videoRow("Restr", "instagram", { restricted_at: ago(2).toISOString() })],
      [accountRow("instagram")],
    );

    await igRun(db, igClient());

    expect(db.row("Restr").account_id).toBe("acc-1");
    expect(db.upserted().map((p) => p.external_id)).toContain("Restr");
    expect(db.snapshotIds()).toContain("id-Restr");
    expect(db.state.rpcs.find((r) => r.name === "clear_restricted")?.args.p_video_ids).toContain(
      "id-Restr",
    );
  });

  it("a reel still refused as restricted writes no video row and keeps its account", async () => {
    const db = fakeDb([videoRow("Refused", "instagram")], [accountRow("instagram")]);

    await igRun(db, igClient(["Refused"]));

    expect(db.upserted().map((p) => p.external_id)).toEqual(["Listed"]);
    expect(db.row("Refused").account_id).toBe("acc-1");
    expect(db.state.rpcs.some((r) => r.name === "note_restricted")).toBe(true);
  });

  it("an Instagram single that belongs to an account stays on it", async () => {
    const db = fakeDb(
      [videoRow("Single", "instagram", { tracking_mode: "single" })],
      [accountRow("instagram")],
    );

    await igRun(db, igClient());

    expect(db.row("Single").account_id).toBe("acc-1");
    expect(db.upserted().map((p) => p.external_id)).toContain("Single");
    expect(db.snapshotIds()).toContain("id-Single");
  });

  it("a TikTok single that belongs to an account stays on it", async () => {
    const page = `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(
      {
        __DEFAULT_SCOPE__: {
          "webapp.video-detail": {
            statusCode: 0,
            itemInfo: {
              itemStruct: {
                id: "7999",
                createTime: String(Math.floor(ago(3).getTime() / 1000)),
                author: { uniqueId: "creator" },
                stats: { playCount: 42 },
              },
            },
          },
        },
      },
    )}</script>`;
    const sources: CollectorSources = {
      fetchHtml: async () => page,
      ytdlp: async () => "{}",
      sleep: async () => {},
    };
    const db = fakeDb([videoRow("7999", "tiktok", { tracking_mode: "single" })]);

    await runTikTokCollector(supabaseCollectorStore(db.client, WS), sources, opts);

    expect(db.upserted().map((p) => p.external_id)).toEqual(["7999"]);
    expect(db.row("7999").account_id).toBe("acc-1");
    expect(db.snapshotIds()).toContain("id-7999");
  });
});

describe("storedFacebookReels", () => {
  it("returns the account's reels that are not removed, with their latest snapshot since the bound", async () => {
    const videos = [
      videoRow("111", "facebook"),
      videoRow("222", "facebook", { restricted_at: ago(5).toISOString() }),
      videoRow("333", "facebook", { is_removed: true }),
      videoRow("444", "facebook", { account_id: "acc-2" }),
    ];
    const snapshots = [
      { id: 1, workspace_id: WS, video_id: "id-111", captured_at: ago(2).toISOString() },
      { id: 2, workspace_id: WS, video_id: "id-111", captured_at: ago(1).toISOString() },
      { id: 3, workspace_id: WS, video_id: "id-222", captured_at: ago(5).toISOString() },
    ];
    const state = createFakeState();
    const applies = (op: Op, row: Row) =>
      op.filters.every((f) => {
        if (f.kind === "eq") return row[f.column] === f.value;
        if (f.kind === "in") return (f.value as unknown[]).includes(row[f.column]);
        if (f.kind === "gte") return String(row[f.column]) >= String(f.value);
        return true;
      });
    state.resolve = (op) => {
      if (op.table === "tracking.videos") return { data: videos.filter((v) => applies(op, v)) };
      if (op.table === "tracking.video_snapshots")
        return { data: snapshots.filter((s) => applies(op, s)) };
      return undefined;
    };
    const store = supabaseCollectorStore(createFakeClient(state) as unknown as SupabaseClient, WS, {
      platform: "facebook",
    });
    const reels = await store.storedFacebookReels!("acc-1", ago(3));
    expect(reels).toEqual([
      {
        id: "id-111",
        externalId: "111",
        uploadedAt: ago(3).toISOString(),
        lastSnapshotAt: ago(1),
        restrictedAt: null,
      },
      {
        id: "id-222",
        externalId: "222",
        uploadedAt: ago(3).toISOString(),
        lastSnapshotAt: null,
        restrictedAt: ago(5),
      },
    ]);
  });
});

describe("lastFacebookListingAt", () => {
  it("replays the listing rule over the workspace's finished full runs", async () => {
    const run = (day: string, extra: Row = {}): Row => ({
      workspace_id: WS,
      job: "facebook-full",
      status: "ok",
      started_at: `${day}T10:20:00.000Z`,
      ...extra,
    });
    const runs = [
      run("2026-10-25"),
      run("2026-10-26", { status: "partial" }),
      run("2026-10-31"),
      // Neither counts: a failed run, and another workspace's.
      run("2026-11-02", { status: "failed" }),
      run("2026-11-03", { workspace_id: "other" }),
    ];
    const state = createFakeState();
    const ops: Op[] = [];
    state.resolve = (op) => {
      ops.push(op);
      if (op.table !== "tracking.sync_runs") return undefined;
      return {
        data: runs.filter((r) =>
          op.filters.every((f) =>
            f.kind === "eq"
              ? r[f.column] === f.value
              : f.kind === "in"
                ? (f.value as unknown[]).includes(r[f.column])
                : true,
          ),
        ),
      };
    };
    const store = supabaseCollectorStore(createFakeClient(state) as unknown as SupabaseClient, WS, {
      platform: "facebook",
      fullJob: "facebook-full",
    });
    expect(await store.lastFacebookListingAt!()).toEqual(new Date("2026-10-25T10:20:00Z"));
    // Monday's self-heal run stopped at the credit cap, or its errors were cut
    // to 200: neither counts, so Tuesday lists.
    runs.push(
      run("2026-11-02", {
        status: "partial",
        errors: ["run: ScrapeCreators credit cap reached"],
        error_count: 1,
      }),
      run("2026-11-02", { status: "partial", errors: ["facebook reel 1: 500"], error_count: 250 }),
    );
    expect(await store.lastFacebookListingAt!()).toEqual(new Date("2026-10-25T10:20:00Z"));
    // A partial run with only a reel read error still counts.
    runs.push(
      run("2026-11-02", { status: "partial", errors: ["facebook reel 1: 500"], error_count: 1 }),
    );
    expect(await store.lastFacebookListingAt!()).toEqual(new Date("2026-11-02T10:20:00Z"));
    expect(ops.every((o) => o.table === "tracking.sync_runs")).toBe(true);
  });
});

describe("the payout-program gate's reads", () => {
  const resolveWith = (tables: Record<string, Row[]>) => {
    const state = createFakeState();
    const applies = (op: Op, row: Row) =>
      op.filters.every((f) => {
        if (f.kind === "eq") return row[f.column] === f.value;
        if (f.kind === "in") return (f.value as unknown[]).includes(row[f.column]);
        if (f.kind === "not") return row[f.column] !== null;
        return true;
      });
    state.resolve = (op) => {
      const rows = tables[op.table];
      return rows ? { data: rows.filter((r) => applies(op, r)) } : undefined;
    };
    return state;
  };

  it("payoutAccountIds: this platform's accounts of creators with a payout group, any status", async () => {
    const state = resolveWith({
      "tracking.creators": [
        { id: "c-lima", workspace_id: WS, group_id: "g-1" },
        { id: "c-juliet", workspace_id: WS, group_id: null },
      ],
      "tracking.creator_accounts": [
        { id: "a-lima-tt", workspace_id: WS, platform: "tiktok", creator_id: "c-lima" },
        { id: "a-lima-ig", workspace_id: WS, platform: "instagram", creator_id: "c-lima" },
        { id: "a-juliet-tt", workspace_id: WS, platform: "tiktok", creator_id: "c-juliet" },
        { id: "a-none-tt", workspace_id: WS, platform: "tiktok", creator_id: null },
      ],
    });
    const store = supabaseCollectorStore(createFakeClient(state) as unknown as SupabaseClient, WS, {
      platform: "tiktok",
    });
    expect([...(await store.payoutAccountIds!())]).toEqual(["a-lima-tt"]);
  });

  it("day30Due: each video carries its account", async () => {
    const state = resolveWith({
      "tracking.videos": [
        { id: "v-1", workspace_id: WS, account_id: "a-lima-tt" },
        { id: "v-2", workspace_id: WS, account_id: null },
      ],
    });
    state.rpc = () => ({
      data: [
        {
          video_id: "v-1",
          external_id: "1",
          uploaded_at: null,
          paused: false,
          read_today: true,
          exact_today: false,
        },
        {
          video_id: "v-2",
          external_id: "2",
          uploaded_at: null,
          paused: true,
          read_today: false,
          exact_today: false,
        },
      ],
      error: null,
    });
    const store = supabaseCollectorStore(createFakeClient(state) as unknown as SupabaseClient, WS, {
      platform: "tiktok",
    });
    const due = await store.day30Due!("2026-11-07");
    expect(due.map((v) => [v.id, v.accountId])).toEqual([
      ["v-1", "a-lima-tt"],
      ["v-2", null],
    ]);
  });
});
