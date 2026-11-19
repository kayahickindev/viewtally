// One rule for an archived (stopped) account on every tracking
// page. Its videos leave the catalog with it, so Overview, All Videos, the
// account filter, collections and exports all count what All Accounts counts.
// A paused account stays in. Nothing is deleted: the source reads every row
// and filters, so un-archiving brings everything back.

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTrackingApi } from "./engine";
import { clearCatalogStates, supabaseTrackingSource } from "./supabase-source";

type Row = Record<string, unknown>;

const WS = "ws-a";
const account = (id: string, status: string) => ({
  id,
  workspace_id: WS,
  status,
  created_at: "2026-10-01T00:00:00Z",
});

const video = (id: string, accountId: string, mode: "account" | "single" = "account") => ({
  id,
  platform: "instagram",
  account_id: accountId,
  handle: accountId,
  url: `https://www.instagram.com/reel/${id}`,
  caption: null,
  uploaded_at: "2026-10-20T12:00:00Z",
  duration_seconds: 30,
  sound: null,
  tracking_mode: mode,
  is_removed: false,
  is_private: false,
  is_hidden: false,
  first_seen_at: "2026-10-20T13:00:00Z",
  collection_ids: ["col-1"],
  thumbnail_source_url: null,
  thumbnail_path: null,
});

const VIDEOS = [
  video("a1", "acc-active"),
  video("a2", "acc-active"),
  video("p1", "acc-paused"),
  video("z1", "acc-archived"),
  video("z2", "acc-archived"),
  // A video tracked on its own whose handle has an archived account row: it
  // was never one of the account's videos and stays, as the collectors and
  // health check keep reading it.
  video("s1", "acc-archived", "single"),
];

function fakeClient(statuses: Record<string, string>) {
  const tables: Record<string, Row[]> = {
    creator_accounts: Object.entries(statuses).map(([id, s]) => account(id, s)),
    collections: [{ id: "col-1", workspace_id: WS, deleted_at: null }],
    collection_accounts: [],
    creator_groups: [],
    sync_runs: [],
    videos: [],
  };
  const accountCatalog = Object.keys(statuses).map((id) => ({
    id,
    platform: "instagram",
    handle: id,
    post_count: 0,
    followers: null,
    following: null,
    last_captured_at: null,
    followers_from: null,
    followers_to: null,
  }));
  // Views: 100 a day for every video, read on day 1 and every day after.
  const viewsAt = (day: string) => (Number(day.slice(8, 10)) - 19) * 100;
  const query = (rows: Row[]) => {
    const filters: [string, unknown][] = [];
    let slice: [number, number] | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "gte", "lte", "in", "is", "neq"]) q[m] = () => q;
    q.eq = (col: string, v: unknown) => (filters.push([col, v]), q);
    q.range = (from: number, to: number) => ((slice = [from, to]), q);
    q.then = (ok: (v: unknown) => unknown) => {
      let out = rows.filter((r) => filters.every(([col, v]) => !(col in r) || r[col] === v));
      if (slice) out = out.slice(slice[0], slice[1] + 1);
      return Promise.resolve({ data: out, error: null }).then(ok);
    };
    return q;
  };
  const rowsAt = (args: Row) =>
    (args.p_video_ids as string[]).map((id, i) => {
      const day = (args.p_days as string[])[i];
      return {
        video_id: id,
        at_day: day,
        day,
        method: "collector",
        views: day < "2026-10-20" ? 0 : viewsAt(day),
        likes: null,
        comments: null,
        shares: null,
        saves: null,
      };
    });
  const client = {
    schema: () => ({
      from: (table: string) => query(tables[table] ?? []),
      rpc: (name: string, args: Row) => {
        if (name === "account_catalog") return query(accountCatalog);
        if (name === "video_catalog_since" || name === "video_catalog_base")
          return Promise.resolve({
            data: { generation: 1, since: "1", full: true, rows: VIDEOS, removed: [], reads: {} },
            error: null,
          });
        if (name === "video_rows_at" || name === "lens_rows_at")
          return Promise.resolve({ data: rowsAt(args), error: null });
        if (name === "lens_daily_totals" || name === "daily_totals") {
          const ids = args.p_video_ids as string[];
          const out: Row[] = [];
          for (let d = 0; ; d++) {
            const day = new Date(Date.parse(`${args.p_from}T00:00:00Z`) + d * 86_400_000)
              .toISOString()
              .slice(0, 10);
            if (day > (args.p_to as string)) break;
            out.push({
              day,
              views: day < "2026-10-20" ? 0 : viewsAt(day) * ids.length,
              likes: null,
              comments: null,
              shares: null,
              saves: null,
            });
          }
          return query(out);
        }
        // Shared reads answer "missing", so the source reads on its own.
        return Promise.resolve({ data: null, error: { code: "PGRST202", message: "missing" } });
      },
    }),
  };
  return client as unknown as SupabaseClient;
}

const NOW = new Date("2026-10-30T05:00:00Z");
const RANGE = { from: "2026-10-24", to: "2026-10-30" };

function api(statuses: Record<string, string>) {
  clearCatalogStates();
  return createTrackingApi(supabaseTrackingSource(fakeClient(statuses), WS, NOW));
}

const ARCHIVED = { "acc-active": "active", "acc-paused": "paused", "acc-archived": "archived" };

describe("an archived account counts the same on every page", () => {
  it("leaves the catalog with its videos; a paused account and a single video stay", async () => {
    clearCatalogStates();
    const { videos, accounts } = await supabaseTrackingSource(
      fakeClient(ARCHIVED),
      WS,
      NOW,
    ).catalog();
    expect(accounts.map((a) => a.id).sort()).toEqual(["acc-active", "acc-paused"]);
    expect(videos.map((v) => v.id).sort()).toEqual(["a1", "a2", "p1", "s1"]);
  });

  it("All Videos, the account filter and All Accounts agree on the count", async () => {
    const t = api(ARCHIVED);
    const page = await t.videos({}, { sort: [{ field: "id", desc: false }], offset: 0, limit: 50 });
    expect(page.total).toBe(4);
    const filter = await t.filterAccounts({});
    expect(filter.reduce((n, e) => n + e.videos, 0)).toBe(page.total);
    const accounts = await t.accounts({}, []);
    const singles = page.rows.filter((r) => r.trackingMode === "single").length;
    expect(accounts.reduce((n, a) => n + a.videosTracked, 0) + singles).toBe(page.total);
  });

  it("Overview's views equal All Accounts plus single videos and All Videos for a range", async () => {
    const t = api(ARCHIVED);
    const scope = { range: RANGE };
    const summary = await t.summary(scope);
    const overview = summary.cards.views.value as number;
    const page = await t.videos(scope, {
      sort: [{ field: "id", desc: false }],
      offset: 0,
      limit: 50,
    });
    const videoSum = page.rows.reduce((n, r) => n + r.views, 0);
    const accounts = await t.accounts(scope, []);
    const singles = page.rows
      .filter((r) => r.trackingMode === "single")
      .reduce((n, r) => n + r.views, 0);
    expect(overview).toBe(4 * 700);
    expect(videoSum).toBe(overview);
    expect(accounts.reduce((n, a) => n + a.views, 0) + singles).toBe(overview);
  });

  it("a collection leaves the archived account's videos out too", async () => {
    const page = await api(ARCHIVED).videos(
      { collectionIds: ["col-1"] },
      { sort: [{ field: "id", desc: false }], offset: 0, limit: 50 },
    );
    expect(page.rows.map((r) => r.id)).toEqual(["a1", "a2", "p1", "s1"]);
  });

  it("un-archiving brings the account and every video back", async () => {
    const t = api({ ...ARCHIVED, "acc-archived": "active" });
    const page = await t.videos({}, { sort: [{ field: "id", desc: false }], offset: 0, limit: 50 });
    expect(page.rows.map((r) => r.id)).toEqual(["a1", "a2", "p1", "s1", "z1", "z2"]);
    const filter = await t.filterAccounts({});
    expect(filter.find((e) => e.id === "acc-archived")?.videos).toBe(2);
  });
});
