// HealthInput past 1,000 rows, and
// what recordHealth writes, over the shared paging fake (src/lib/shared/
// __fixtures__/paging-client): PostgREST's filters, order, range
// and 1,000-row cap, and a throw on a page asked for with no order.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { pagingClient, type Row } from "../shared/__fixtures__/paging-client";
import { createFakeClient, createFakeState, writes } from "../../test/fake-supabase";
import { accountHealth, HEALTH_JOB, healthReport } from "./cadence";
import { healthInput, recordHealth } from "./health";

const WS = "ws";
const NOW = new Date("2026-11-01T12:00:00Z");
const HOUR = 3_600_000;
const ago = (h: number) => new Date(NOW.getTime() - h * HOUR).toISOString();

const account = (id: string, platform = "tiktok", status = "active") => ({
  id,
  handle: id,
  platform,
  status,
  workspace_id: WS,
});

const video = (id: string, over: Row = {}): Row => ({
  id,
  workspace_id: WS,
  is_removed: false,
  platform: "tiktok",
  account_id: "acct",
  tracking_mode: "account",
  uploaded_at: ago(90 * 24),
  first_seen_at: ago(100 * 24),
  thumbnail_path: "thumb",
  external_id: id,
  restricted_reason: null,
  restricted_at: null,
  ...over,
});

/** Reads with consecutive ids, so a cursor off by one loses a row. */
function readsLog() {
  const reads: Row[] = [];
  return {
    reads,
    add(video_id: string, hoursAgo: number, source = "public") {
      reads.push({
        id: reads.length + 1,
        workspace_id: WS,
        video_id,
        source,
        captured_at: ago(hoursAgo),
      });
    },
  };
}

const pad = (i: number) => String(i).padStart(4, "0");
const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => prefix + pad(i));

// Ids sort a < b < p < s, so a stop after 1,000 videos sees only the fresh ones,
// and the heavy videos are one whole batch of 100 in the older reads.
const FRESH = ids("a-fresh-", 1200);
const BACKFILLED = "a-fresh-0005";
const STALE_HEAVY = ids("b-heavy-", 100);
const STALE = ids("b-stale-", 1050);
const PAUSED = ids("p-paused-", 150);
const NEVER = "s-import-only";

/** 2,501 videos, 2,351 tracked; each paging loop has more than 1,000 rows to read. */
function bigWorkspace() {
  const { reads, add } = readsLog();
  // The 72-hour scan: every video's old read has a lower id than any newest read,
  // so the first page holds only old ones.
  for (const id of FRESH) add(id, 70);
  for (const id of FRESH) add(id, 1);
  // The older reads: one batch of 100 videos holds 1,200 reads, oldest first.
  for (let k = 0; k < 12; k++) for (const id of STALE_HEAVY) add(id, 300 - k * 20);
  for (const id of STALE) add(id, 80);
  // Written last but captured earlier: the newest read is by time, not by id.
  add(BACKFILLED, 50);
  // An import inside the window is not a read of ours.
  add(NEVER, 2, "imported");
  const videos = [
    ...FRESH.map((id) => video(id)),
    ...[...STALE_HEAVY, ...STALE].map((id) => video(id, { thumbnail_path: null })),
    ...PAUSED.map((id) => video(id, { account_id: "off" })),
    video(NEVER),
    video("z-other-workspace", { workspace_id: "other" }),
    video("z-removed", { is_removed: true }),
  ];
  // Another workspace's video and its read: neither is ours to count.
  reads.push({
    id: reads.length + 1,
    workspace_id: "other",
    video_id: "z-other-workspace",
    source: "public",
    captured_at: ago(1),
  });
  return pagingClient({
    creator_accounts: [
      account("acct"),
      account("off", "tiktok", "paused"),
      { ...account("elsewhere"), workspace_id: "other" },
    ],
    videos: videos,
    video_snapshots: reads,
  });
}

const lastReads = async (client: SupabaseClient) =>
  new Map((await healthInput(client, WS, NOW)).videos.map((v) => [v.id, v.lastReadAt]));

describe("healthInput past 1,000 rows", () => {
  it("checks every tracked video, not the first 1,000", async () => {
    const input = await healthInput(bigWorkspace(), WS, NOW);
    expect(input.videos.map((v) => v.id)).toEqual(
      [...STALE_HEAVY, ...STALE, ...FRESH, NEVER].sort(),
    );
    expect(input.pausedVideos).toBe(PAUSED.length);
    expect(input.withoutThumbnail).toBe(STALE_HEAVY.length + STALE.length);
  });

  it("so videos unread past the first 1,000 raise their ERROR", async () => {
    const input = await healthInput(bigWorkspace(), WS, NOW);
    const { errors } = healthReport([], accountHealth(input.accounts, input.videos, NOW), NOW);
    expect(errors).toEqual([
      "ERROR tiktok @acct: 1150 of 2351 videos past their read promise, the latest 68 h late",
    ]);
  });

  it("the 72-hour scan keeps each video's newest read past its first page", async () => {
    const last = await lastReads(bigWorkspace());
    const old = FRESH.filter((id) => last.get(id) !== ago(1));
    expect(old).toEqual([]);
  });

  it("the older reads keep each video's newest past a batch's first page", async () => {
    const last = await lastReads(bigWorkspace());
    const old = STALE_HEAVY.filter((id) => last.get(id) !== ago(80));
    expect(old).toEqual([]);
    expect(STALE.filter((id) => last.get(id) !== ago(80))).toEqual([]);
  });

  it("a read's time decides the newest, not its id", async () => {
    const { reads, add } = readsLog();
    add("a", 1);
    add("a", 50);
    add("b", 90);
    add("b", 200);
    const last = await lastReads(
      pagingClient({
        creator_accounts: [account("acct")],
        videos: [video("a"), video("b")],
        video_snapshots: reads,
      }),
    );
    expect(last.get("a")).toBe(ago(1));
    expect(last.get("b")).toBe(ago(90));
  });

  it("an import is not a read of ours, in the scan or the older reads", async () => {
    expect((await lastReads(bigWorkspace())).get(NEVER)).toBeNull();
  });

  it("the older reads lose no row at a page's edge: the newest is row 1,001", async () => {
    const { reads, add } = readsLog();
    for (let i = 0; i < 1001; i++) add("a", 80 + (1000 - i));
    const last = await lastReads(
      pagingClient({
        creator_accounts: [account("acct")],
        videos: [video("a")],
        video_snapshots: reads,
      }),
    );
    expect(last.get("a")).toBe(ago(80));
  });

  it("a single is reported apart from the account it came from", async () => {
    const input = await healthInput(
      pagingClient({
        creator_accounts: [account("acct")],
        videos: [video("one", { tracking_mode: "single" })],
        video_snapshots: [],
      }),
      WS,
      NOW,
    );
    expect(input.videos[0].accountId).toBeNull();
  });

  it("a failed read throws, never a green row with no videos", async () => {
    const state = createFakeState();
    state.resolve = (op) =>
      op.table === "tracking.videos" ? { data: null, error: { message: "boom" } } : undefined;
    const client = createFakeClient(state) as unknown as SupabaseClient;
    await expect(healthInput(client, WS, NOW)).rejects.toThrow("health videos: boom");
  });

  it("pages that end exactly on 1,000 rows lose nothing and end", async () => {
    const { reads, add } = readsLog();
    const fresh = ids("f-", 900);
    const stale = ids("s-", 100);
    for (const id of fresh) add(id, 1);
    for (const id of fresh.slice(0, 100)) add(id, 2);
    for (let k = 0; k < 10; k++) for (const id of stale) add(id, 170 - k * 10);
    expect(reads).toHaveLength(2000);
    const last = await lastReads(
      pagingClient({
        creator_accounts: [account("acct")],
        videos: [...fresh, ...stale].map((id) => video(id)),
        video_snapshots: reads,
      }),
    );
    expect(last.size).toBe(1000);
    expect(fresh.every((id) => last.get(id) === ago(1))).toBe(true);
    expect(stale.every((id) => last.get(id) === ago(80))).toBe(true);
  });
});

describe("a restricted reel in healthInput", () => {
  const REEL = "CReel100010";
  const SINCE = "2026-10-31T06:20:40Z";
  const report = async (reads: Row[]) => {
    const input = await healthInput(
      pagingClient({
        creator_accounts: [account("lima", "instagram")],
        videos: [
          video(REEL, {
            platform: "instagram",
            account_id: "lima",
            restricted_at: SINCE,
            restricted_reason: "age restricted",
          }),
        ],
        video_snapshots: reads,
      }),
      WS,
      NOW,
    );
    return {
      input,
      errors: healthReport([], accountHealth(input.accounts, input.videos, NOW), NOW).errors,
    };
  };
  const warn = (at: string) =>
    `WARN instagram @lima: reel ${REEL} age restricted since 2026-10-31 06:20Z, read by imported at ${at}`;

  it("read by the import, it is a WARN naming the import, and still no read of ours", async () => {
    const { reads, add } = readsLog();
    add(REEL, 120, "scrapecreators");
    add(REEL, 3, "imported");
    const { input, errors } = await report(reads);
    expect(errors).toEqual([warn("2026-11-01 09:00Z")]);
    expect(input.videos[0].lastReadAt).toBe(ago(120));
  });

  it("its newest read past the first 1,000 still keeps it a WARN", async () => {
    const { reads, add } = readsLog();
    for (let i = 0; i < 1100; i++) add(REEL, 2 + (1099 - i), "imported");
    expect((await report(reads)).errors).toEqual([warn("2026-11-01 10:00Z")]);
  });

  it("its newest read is by time, not by id", async () => {
    const { reads, add } = readsLog();
    add(REEL, 3, "imported");
    add(REEL, 100, "imported");
    expect((await report(reads)).errors).toEqual([warn("2026-11-01 09:00Z")]);
  });
});

describe("recordHealth", () => {
  const record = async (errors: string[]) => {
    const state = createFakeState();
    state.resolve = (op) => (op.action === "insert" ? { data: { id: 41 } } : undefined);
    const client = createFakeClient(state) as unknown as SupabaseClient;
    const id = await recordHealth(client, WS, {
      startedAt: new Date(ago(1)),
      errors,
      accounts: 4,
      videos: 9,
    });
    const [op] = writes(state, "tracking.sync_runs");
    return { id, row: op.payload as Row };
  };

  it("a row with an ERROR line is failed, counting only the ERROR lines", async () => {
    const lines = ["WARN reel read by the import", "ERROR tiktok @a: 2 of 4", "note: one profile"];
    const { id, row } = await record(lines);
    expect(id).toBe(41);
    expect(row).toMatchObject({
      workspace_id: WS,
      job: HEALTH_JOB,
      finished_at: expect.any(String),
      status: "failed",
      error_count: 1,
      errors: lines,
      accounts_seen: 4,
      videos_seen: 9,
      started_at: ago(1),
    });
  });

  it("WARN and note lines alone leave it ok, and so does no line at all", async () => {
    const quiet = await record(["WARN reel read by the import", "note: one profile"]);
    expect(quiet.row).toMatchObject({ status: "ok", error_count: 0 });
    expect((await record([])).row).toMatchObject({ status: "ok", error_count: 0, errors: [] });
  });

  it("a line that only mentions ERROR later on does not fail the row", async () => {
    expect((await record(["note: saw ERROR upstream"])).row).toMatchObject({
      status: "ok",
      error_count: 0,
    });
  });

  it("keeps 200 lines but counts every ERROR", async () => {
    const { row } = await record(Array.from({ length: 250 }, (_, i) => `ERROR line ${i}`));
    expect(row.errors).toHaveLength(200);
    expect(row.error_count).toBe(250);
  });
});
