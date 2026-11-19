// The catalog's collection membership read: an account a
// collection holds belongs to it before it has any videos. The fake client
// applies eq / is / range to in-memory tables, so the workspace and removal
// rules are exercised, not just recorded.

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTrackingApi } from "./engine";
import { supabaseTrackingSource } from "./supabase-source";

type Row = Record<string, unknown>;

const WS = "ws-a";
const OTHER = "ws-b";

const TABLES: Record<string, Row[]> = {
  creator_accounts: [
    { id: "acc-1", workspace_id: WS, status: "active", created_at: "2026-10-30T00:00:00Z" },
    { id: "acc-2", workspace_id: WS, status: "active", created_at: "2026-10-30T00:00:00Z" },
    { id: "acc-3", workspace_id: WS, status: "active", created_at: "2026-10-30T00:00:00Z" },
    { id: "acc-x", workspace_id: OTHER, status: "active", created_at: "2026-10-30T00:00:00Z" },
  ],
  collections: [
    { id: "col-live", workspace_id: WS, deleted_at: null },
    { id: "col-deleted", workspace_id: WS, deleted_at: "2026-10-30T01:00:00Z" },
    { id: "col-other", workspace_id: OTHER, deleted_at: null },
  ],
  collection_accounts: [
    // Acc-1: held, no videos yet.
    { workspace_id: WS, collection_id: "col-live", account_id: "acc-1", removed_at: null },
    // Acc-2: removed from the live collection.
    {
      workspace_id: WS,
      collection_id: "col-live",
      account_id: "acc-2",
      removed_at: "2026-10-30T02:00:00Z",
    },
    // Acc-3: only in a soft-deleted collection.
    { workspace_id: WS, collection_id: "col-deleted", account_id: "acc-3", removed_at: null },
    // Another workspace's row naming acc-1 must never be read.
    { workspace_id: OTHER, collection_id: "col-other", account_id: "acc-1", removed_at: null },
  ],
};

const ACCOUNT_CATALOG: Row[] = ["acc-1", "acc-2", "acc-3"].map((id) => ({
  id,
  platform: "tiktok",
  handle: id,
  post_count: 0,
  followers: null,
  following: null,
  last_captured_at: null,
  followers_from: null,
  followers_to: null,
}));

function fakeClient() {
  const reads: { table: string; filters: [string, string, unknown][] }[] = [];
  const query = (rows: Row[], table: string) => {
    const filters: [string, string, unknown][] = [];
    let slice: [number, number] | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "gte", "lte", "in"]) q[m] = () => q;
    q.eq = (col: string, v: unknown) => (filters.push(["eq", col, v]), q);
    q.is = (col: string, v: unknown) => (filters.push(["is", col, v]), q);
    q.range = (from: number, to: number) => ((slice = [from, to]), q);
    q.then = (ok: (v: unknown) => unknown) => {
      reads.push({ table, filters });
      let out = rows.filter((r) => filters.every(([, col, v]) => r[col] === v));
      if (slice) out = out.slice(slice[0], slice[1] + 1);
      return Promise.resolve({ data: out, error: null }).then(ok);
    };
    return q;
  };
  const client = {
    schema: () => ({
      from: (table: string) => query(TABLES[table] ?? [], table),
      rpc: (name: string, args: Row) =>
        name === "account_catalog"
          ? query(args.p_workspace_id === WS ? ACCOUNT_CATALOG : [], name)
          : name === "video_catalog_since" || name === "video_catalog_base"
            ? Promise.resolve({
                data: { generation: 1, since: "1", full: true, rows: [], removed: [], reads: {} },
                error: null,
              })
            : // No videos: every other read (the video catalog, daily rows) is empty.
              query([], name),
    }),
  };
  return { client: client as unknown as SupabaseClient, reads };
}

const NOW = new Date("2026-10-30T05:00:00Z");

describe("supabase source: collection membership", () => {
  it("a collection holding an account with no videos returns that account", async () => {
    const { client } = fakeClient();
    const api = createTrackingApi(supabaseTrackingSource(client, WS, NOW));
    const rows = await api.accounts({ collectionIds: ["col-live"] }, []);
    expect(rows.map((r) => r.id)).toEqual(["acc-1"]);
    expect(rows[0].videosTracked).toBe(0);
  });

  it("excludes a removed membership and a soft-deleted collection", async () => {
    const { client } = fakeClient();
    const { accounts } = await supabaseTrackingSource(client, WS, NOW).catalog();
    const byId = new Map(accounts.map((a) => [a.id, a.collectionIds]));
    expect(byId.get("acc-1")).toEqual(["col-live"]);
    expect(byId.get("acc-2")).toEqual([]);
    expect(byId.get("acc-3")).toEqual([]);
    const api = createTrackingApi(supabaseTrackingSource(fakeClient().client, WS, NOW));
    expect(await api.accounts({ collectionIds: ["col-deleted"] }, [])).toEqual([]);
  });

  it("never reads another workspace's collections or memberships", async () => {
    const { client, reads } = fakeClient();
    const { accounts } = await supabaseTrackingSource(client, WS, NOW).catalog();
    for (const table of ["collection_accounts", "collections"]) {
      const mine = reads.filter((r) => r.table === table);
      expect(mine.length).toBeGreaterThan(0);
      for (const r of mine) expect(r.filters).toContainEqual(["eq", "workspace_id", WS]);
    }
    // Ws-b's row naming acc-1 (col-other) never reaches the catalog.
    expect(accounts.flatMap((a) => a.collectionIds ?? [])).not.toContain("col-other");
  });
});
