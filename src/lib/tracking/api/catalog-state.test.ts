// A server instance keeps each workspace's video catalog across
// data versions and reads only what was written since (video_catalog_since):
// catalog rows and each video's last reads.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { clearSharedCache, sharedMemo } from "./cache";
import { createTrackingApi, defaultVideoSort, videoSortFields } from "./engine";
import { parseSort } from "./scope";
import { clearCatalogStates, patchCatalog, supabaseTrackingSource } from "./supabase-source";

const row = (id: string, caption = "c", platform: "tiktok" | "youtube" = "tiktok") => ({
  id,
  platform,
  account_id: "a1",
  handle: "mike",
  url: `https://www.tiktok.com/@mike/video/${id}`,
  caption,
  uploaded_at: "2026-10-01T00:00:00+00:00",
  duration_seconds: 20,
  sound: null,
  tracking_mode: "account" as const,
  is_removed: false,
  is_private: false,
  is_hidden: false,
  first_seen_at: "2026-10-02T00:00:00+00:00",
  collection_ids: [],
  thumbnail_source_url: null,
  thumbnail_path: null,
});

type Res = { data: unknown; error: { code?: string; message: string } | null };
const missing = { code: "PGRST202", message: "not found" };

/**
 * tracking.rpc answers from `answers` (a function of the call's args), the
 * shared reads as missing, anything else empty; every call is logged.
 */
function client(
  answers: Record<string, (args: Record<string, unknown>) => Res | Promise<Res>>,
  calls: unknown[][],
) {
  const chain = (res: Res | Promise<Res>) => {
    const q: Record<string, unknown> = {
      then: (f: (r: Res) => unknown, g?: (e: unknown) => unknown) =>
        Promise.resolve(res).then(f, g),
    };
    for (const m of ["select", "eq", "is", "order", "range", "in", "limit"]) q[m] = () => q;
    return q;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    const f =
      answers[name] ??
      (name.endsWith("_shared") || name === "video_catalog_base"
        ? () => ({ data: null, error: missing })
        : undefined);
    return chain(f ? f(args) : { data: [], error: null });
  };
  return {
    schema: () => ({ rpc, from: () => chain({ data: [], error: null }) }),
  } as unknown as SupabaseClient;
}

const at = (db: SupabaseClient, version: string) =>
  supabaseTrackingSource(
    db,
    "ws",
    new Date("2026-10-30T12:00:00Z"),
    sharedMemo("ws", version, "2026-10-30"),
  );

beforeEach(() => {
  clearSharedCache();
  clearCatalogStates();
});

describe("the catalog kept across data versions", () => {
  it("names the snapshot its own reads came from, the latest read's, and /freshness's input carries it", async () => {
    let delta: Res = {
      data: {
        generation: 3,
        since: "100",
        full: true,
        rows: [row("b")],
        removed: [],
        reads: { b: "2026-10-29T06:00:00+00:00" },
        snapshot: "100:104:101",
        version: "7",
      },
      error: null,
    };
    const db = client({ video_catalog_since: () => delta }, []);
    expect((await at(db, "1").catalog()).readsAsOf).toEqual({
      snapshot: "100:104:101",
      version: "7",
    });
    delta = {
      data: {
        generation: 3,
        since: "120",
        full: false,
        rows: [],
        removed: [],
        reads: { b: "2026-10-30T09:00:00+00:00" },
        snapshot: "120:121:",
        version: "8",
      },
      error: null,
    };
    const input = await createTrackingApi(at(db, "2")).freshnessInput();
    expect(input.readsAsOf).toEqual({ snapshot: "120:121:", version: "8" });
    expect(input.videos.map((v) => v.lastRefreshedAt)).toEqual(["2026-10-30T09:00:00+00:00"]);
    // Before its migration the delta names none, and neither does the input.
    clearSharedCache();
    clearCatalogStates();
    delta = { data: { ...(delta.data as object), snapshot: undefined }, error: null };
    expect((await createTrackingApi(at(db, "3")).freshnessInput()).readsAsOf).toBeUndefined();
  });

  it("reads the whole catalog once, then only the rows written since, patched in id order", async () => {
    const calls: unknown[][] = [];
    let delta: Res = {
      data: {
        generation: 3,
        since: "100",
        full: true,
        rows: [row("b"), row("d")],
        removed: [],
        reads: { b: "2026-10-29T06:00:00+00:00", d: [null, "2026-10-30T07:00:00+00:00"] },
      },
      error: null,
    };
    const db = client(
      {
        video_catalog_since: () => delta,
      },
      calls,
    );
    const v1 = (await at(db, "1").catalog()).videos;
    expect(v1.map((v) => v.id)).toEqual(["b", "d"]);
    // A collector platform shows our own last read; never read by us: none.
    expect(v1.map((v) => v.lastRefreshedAt)).toEqual(["2026-10-29T06:00:00+00:00", null]);

    delta = {
      data: {
        generation: 3,
        since: "120",
        full: false,
        rows: [row("a"), row("d", "new caption")],
        removed: ["b"],
        // D is read by our collector; a is never read.
        reads: { d: "2026-10-30T09:00:00+00:00", a: null },
      },
      error: null,
    };
    const v2 = (await at(db, "2").catalog()).videos;
    expect(v2.map((v) => [v.id, v.caption, v.lastRefreshedAt])).toEqual([
      ["a", "c", null],
      ["d", "new caption", "2026-10-30T09:00:00+00:00"],
    ]);
    const sinceCalls = calls.filter((c) => c[0] === "video_catalog_since").map((c) => c[1]);
    expect(sinceCalls).toEqual([
      { p_workspace_id: "ws", p_generation: null, p_since: null },
      { p_workspace_id: "ws", p_generation: 3, p_since: "100" },
    ]);
    // The first version's catalog is untouched by the patch.
    expect(v1.map((v) => [v.id, v.caption])).toEqual([
      ["b", "c"],
      ["d", "c"],
    ]);
    // The same version reads nothing again.
    await at(db, "2").catalog();
    expect(calls.filter((c) => c[0] === "video_catalog_since")).toHaveLength(2);
    // Nor does the old catalog path run.
    expect(calls.some((c) => c[0] === "video_catalog_shared" || c[0] === "video_own_reads")).toBe(
      false,
    );
  });

  it("a failed read answers its request as before the migration and keeps the state for the next", async () => {
    const calls: unknown[][] = [];
    let delta: Res = {
      data: { generation: 3, since: "100", full: true, rows: [row("b")], removed: [], reads: {} },
      error: null,
    };
    const db = client(
      {
        video_catalog_since: () => delta,
        video_catalog_shared: () => ({
          data: [{ ...row("b", "as stored"), last_captured_at: "2026-10-30T07:00:00+00:00" }],
          error: null,
        }),
        video_own_reads: () => ({ data: { b: "2026-10-29T06:00:00+00:00" }, error: null }),
      },
      calls,
    );
    await at(db, "1").catalog();
    delta = { data: null, error: { message: "canceling statement due to statement timeout" } };
    const [v] = (await at(db, "2").catalog()).videos;
    expect([v.caption, v.lastRefreshedAt]).toEqual(["as stored", "2026-10-29T06:00:00+00:00"]);
    delta = {
      data: { generation: 3, since: "130", full: false, rows: [row("c")], removed: [], reads: {} },
      error: null,
    };
    expect((await at(db, "3").catalog()).videos.map((v) => v.id)).toEqual(["b", "c"]);
    const since = calls.filter((c) => c[0] === "video_catalog_since").map((c) => c[1]);
    expect(since.at(-1)).toEqual({ p_workspace_id: "ws", p_generation: 3, p_since: "100" });
  });

  it("a read in flight never holds up the next; the later read is kept", async () => {
    const calls: unknown[][] = [];
    let release: (r: Res) => void = () => {};
    const answers: Res[] = [
      {
        data: { generation: 3, since: "100", full: true, rows: [row("b")], removed: [], reads: {} },
        error: null,
      },
    ];
    const db = client(
      {
        video_catalog_since: () => {
          const next = answers.shift();
          return next ?? new Promise<Res>((r) => (release = r));
        },
      },
      calls,
    );
    await at(db, "1").catalog();
    // Version 2's read hangs; version 3's read starts from the same state and answers.
    const hung = at(db, "2").catalog();
    await new Promise((r) => setTimeout(r, 0));
    answers.push({
      data: { generation: 3, since: "120", full: false, rows: [row("c")], removed: [], reads: {} },
      error: null,
    });
    expect((await at(db, "3").catalog()).videos.map((v) => v.id)).toEqual(["b", "c"]);
    // The hung read lands late, with an earlier since: answered, not kept.
    release({
      data: { generation: 3, since: "110", full: false, rows: [], removed: [], reads: {} },
      error: null,
    });
    expect((await hung).videos.map((v) => v.id)).toEqual(["b"]);
    answers.push({
      data: { generation: 3, since: "130", full: false, rows: [], removed: [], reads: {} },
      error: null,
    });
    await at(db, "4").catalog();
    const since = calls.filter((c) => c[0] === "video_catalog_since").map((c) => c[1]);
    expect(since.map((a) => (a as { p_since: string | null }).p_since)).toEqual([
      null,
      "100",
      "100",
      "120",
    ]);
  });

  it("a new instance starts from the stored whole answer, then reads on from its since", async () => {
    const calls: unknown[][] = [];
    const db = client(
      {
        video_catalog_base: () => ({
          data: {
            generation: 3,
            since: "90",
            full: true,
            rows: [row("b")],
            removed: [],
            reads: { b: "2026-10-29T06:00:00+00:00" },
          },
          error: null,
        }),
        video_catalog_since: () => ({
          data: {
            generation: 3,
            since: "100",
            full: false,
            rows: [row("c")],
            removed: [],
            reads: { b: "2026-10-30T06:00:00+00:00" },
          },
          error: null,
        }),
      },
      calls,
    );
    const videos = (await at(db, "1").catalog()).videos;
    expect(videos.map((v) => [v.id, v.lastRefreshedAt])).toEqual([
      ["b", "2026-10-30T06:00:00+00:00"],
      ["c", null],
    ]);
    expect(calls.filter((c) => c[0] === "video_catalog_since").map((c) => c[1])).toEqual([
      { p_workspace_id: "ws", p_generation: 3, p_since: "90" },
    ]);
    // A later version on the same instance reads no base again.
    await at(db, "2").catalog();
    expect(calls.filter((c) => c[0] === "video_catalog_base")).toHaveLength(1);
  });

  it("before its migration: the stored catalog and own reads, as before", async () => {
    const calls: unknown[][] = [];
    const db = client(
      {
        video_catalog_since: () => ({ data: null, error: missing }),
        video_catalog_shared: () => ({
          data: [{ ...row("b"), last_captured_at: "2026-10-30T07:00:00+00:00" }],
          error: null,
        }),
        video_own_reads: () => ({ data: { b: "2026-10-29T06:00:00+00:00" }, error: null }),
      },
      calls,
    );
    const [v] = (await at(db, "1").catalog()).videos;
    expect(v.lastRefreshedAt).toBe("2026-10-29T06:00:00+00:00");
    expect(calls.map((c) => c[0])).toContain("video_catalog_shared");
  });
});

describe("patchCatalog", () => {
  const full = patchCatalog(null, {
    generation: 1,
    since: "10",
    full: true,
    rows: [row("a"), row("c")],
    removed: [],
    reads: {},
  });

  it("a new generation replaces every row", () => {
    const next = patchCatalog(full, {
      generation: 2,
      since: "20",
      full: false,
      rows: [row("b")],
      removed: [],
      reads: {},
    });
    expect(next.sorted.map((r) => r.id)).toEqual(["b"]);
  });

  it("nothing written keeps the rows and moves since", () => {
    const next = patchCatalog(full, {
      generation: 1,
      since: "20",
      full: false,
      rows: [],
      removed: [],
      reads: {},
    });
    expect(next.sorted).toBe(full.sorted);
    expect(next.since).toBe("20");
  });

  it("orders uuids as Postgres does", () => {
    const ids = ["0f0e6c5a-0000-4000-8000-000000000000", "a1000000-0000-4000-8000-000000000000"];
    const next = patchCatalog(full, {
      generation: 1,
      since: "20",
      full: false,
      rows: [row(ids[1]), row(ids[0])],
      removed: ["a", "c"],
      reads: {},
    });
    expect(next.sorted.map((r) => r.id)).toEqual(ids);
  });
});

describe("patchCatalog reads", () => {
  it("a read replaces the video's reads, a null clears them, and a removed video loses them", () => {
    const base = patchCatalog(null, {
      generation: 1,
      since: "10",
      full: true,
      rows: [row("a"), row("b"), row("c")],
      removed: [],
      reads: {
        a: "2026-10-29T00:00:00+00:00",
        b: ["2026-10-28T00:00:00+00:00", "2026-10-29T00:00:00+00:00"],
        c: "2026-10-27T00:00:00+00:00",
      },
    });
    const next = patchCatalog(base, {
      generation: 1,
      since: "20",
      full: false,
      rows: [],
      removed: ["c"],
      reads: { a: [null, "2026-10-30T00:00:00+00:00"], b: null },
    });
    expect([...next.own]).toEqual([]);
    expect([...next.any]).toEqual([["a", "2026-10-30T00:00:00+00:00"]]);
    // The earlier state is untouched.
    expect(base.own.get("b")).toBe("2026-10-28T00:00:00+00:00");
    expect(base.any.get("c")).toBe("2026-10-27T00:00:00+00:00");
  });
});

// Rows of one upload day came in id order (parseSort's tiebreak), so a
// video uploaded at 09:00 could sit below one uploaded at 01:00. Upload time
// now breaks the tie, in the day's direction, before the id.
describe("rows within an upload day", () => {
  it("lists one day's videos by upload time under an upload-day sort, either way", async () => {
    const up = (id: string, uploaded_at: string | null) => ({ ...row(id), uploaded_at });
    const db = client(
      {
        video_catalog_since: () => ({
          data: {
            generation: 1,
            since: "1",
            full: true,
            rows: [
              up("a", "2026-10-30T01:00:00+00:00"),
              up("b", "2026-10-29T23:00:00+00:00"),
              up("c", "2026-10-30T17:51:00+00:00"),
              up("d", "2026-10-30T09:00:00+00:00"),
              up("e", null),
            ],
            removed: [],
            reads: {},
          },
          error: null,
        }),
      },
      [],
    );
    const api = createTrackingApi(at(db, "1"));
    const sort = (q: string | null) => parseSort(q, videoSortFields, defaultVideoSort);
    const ids = async (q: string | null) =>
      (await api.videos({}, { sort: sort(q), offset: 0, limit: 10 })).rows.map((r) => r.id);
    expect(await ids(null)).toEqual(["c", "d", "a", "b", "e"]);
    expect(await ids("uploadDay:asc")).toEqual(["b", "a", "d", "c", "e"]);
  });
});
