// @vitest-environment node
// the one paging loop. Run
// against a real supabase-js client whose fetch answers like PostgREST (at most
// 1,000 rows a call, offset and limit from the URL), so the no-order guard sees
// the real request, and against the shared paging fake every store test uses.
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { pagingClient } from "./__fixtures__/paging-client";
import { PAGE, pages } from "./pages";

const MAX_ROWS = 1000;
const row = (i: number) => ({ id: `v-${String(i).padStart(5, "0")}`, n: i });

/** A PostgREST that serves `rows` by the URL's offset and limit, capped at 1,000. */
function server(rows: Array<{ id: string; n: number }>) {
  const calls: Array<{ offset: number; limit: number; order: string | null }> = [];
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? Infinity);
    calls.push({ offset, limit, order: url.searchParams.get("order") });
    const data = rows.slice(offset, offset + Math.min(limit, MAX_ROWS));
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = createClient("http://postgrest.test", "anon", { global: { fetch } });
  return { db: client.schema("tracking"), calls };
}

describe("pages", () => {
  it("walks past the 1,000-row cap and keeps every row in order", async () => {
    const rows = Array.from({ length: 2_345 }, (_, i) => row(i));
    const { db, calls } = server(rows);
    const got = await pages("videos", (a, b) =>
      db.from("videos").select("id, n").order("id").range(a, b),
    );
    expect(got).toEqual(rows);
    expect(calls.map((c) => [c.offset, c.limit])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 1000],
    ]);
    expect(calls.every((c) => c.order === "id.asc")).toBe(true);
  });

  it("stops at the first short page", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => row(i));
    const { db, calls } = server(rows);
    expect(
      await pages("videos", (a, b) => db.from("videos").select("*").order("id").range(a, b)),
    ).toEqual(rows);
    expect(calls).toHaveLength(1);
    const empty = server([]);
    expect(
      await pages("none", (a, b) => empty.db.from("none").select("*").order("id").range(a, b)),
    ).toEqual([]);
    expect(empty.calls).toHaveLength(1);
  });

  it("asks once more after a page of exactly 1,000 rows, and loses nothing", async () => {
    const rows = Array.from({ length: PAGE }, (_, i) => row(i));
    const { db, calls } = server(rows);
    const got = await pages("videos", (a, b) =>
      db.from("videos").select("*").order("id").range(a, b),
    );
    expect(got).toHaveLength(1000);
    expect(calls.map((c) => c.offset)).toEqual([0, 1000]);
  });

  it("throws when a table read is paged with no order, before asking", async () => {
    const { db, calls } = server([row(1)]);
    await expect(
      pages("videos", (a, b) => db.from("videos").select("*").range(a, b)),
    ).rejects.toThrow("videos: paged with no order");
    expect(calls).toHaveLength(0);
  });

  it("lets an RPC page without an order: the function orders its rows", async () => {
    const rows = Array.from({ length: 1_001 }, (_, i) => row(i));
    const { db } = server(rows);
    expect(await pages("catalog", (a, b) => db.rpc("video_catalog", {}).range(a, b))).toEqual(rows);
  });

  it("names the read in a failed page's error", async () => {
    const client = createClient("http://postgrest.test", "anon", {
      global: {
        fetch: async () =>
          new Response(JSON.stringify({ message: "boom" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      },
    });
    await expect(
      pages("videos", (a, b) =>
        client.schema("tracking").from("videos").select("*").order("id").range(a, b),
      ),
    ).rejects.toThrow("videos: boom");
  });

  it("takes a smaller page size", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => row(i));
    const { db, calls } = server(rows);
    expect(
      await pages("videos", (a, b) => db.from("videos").select("*").order("id").range(a, b), 10),
    ).toEqual(rows);
    expect(calls.map((c) => [c.offset, c.limit])).toEqual([
      [0, 10],
      [10, 10],
      [20, 10],
    ]);
  });

  it("pages the shared fake the same way, and the fake refuses an unordered page", async () => {
    const rows = Array.from({ length: 1_500 }, (_, i) => ({ ...row(i), workspace_id: "ws" }));
    const db = pagingClient({ videos: rows }).schema("tracking");
    const got = await pages("videos", (a, b) =>
      db.from("videos").select("id, n").eq("workspace_id", "ws").order("id").range(a, b),
    );
    expect(got).toEqual(rows.map(({ id, n }) => ({ id, n })));
    await expect(
      pages("videos", (a, b) => db.from("videos").select("id").range(a, b)),
    ).rejects.toThrow("videos: a page with no order");
  });
});
