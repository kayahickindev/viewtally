// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearSharedCache, digest, requestMemo, sharedMemo } from "./cache";
import { supabaseTrackingSource } from "./supabase-source";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
const { workspaceTrackingApi } = await import("./workspace-api.server");

beforeEach(() => clearSharedCache());

describe("sharedMemo", () => {
  it("drops a value its keep refuses, after answering it", async () => {
    let n = 0;
    const load = async () => ++n;
    const memo = sharedMemo("ws-k", "7", "2026-10-30");
    expect(await memo("x", load, (v) => v > 1)).toBe(1); // refused: answered, not kept
    expect(await memo("x", load, (v) => v > 1)).toBe(2); // kept
    expect(await memo("x", load, (v) => v > 1)).toBe(2);
    expect(n).toBe(2);
  });

  it("shares one read between requests for the same workspace, version and day", async () => {
    const load = vi.fn(async () => "rows");
    await sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    await sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shares a read still in flight", async () => {
    let resolve!: (v: string) => void;
    const load = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const a = sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    const b = sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    resolve("rows");
    expect(await Promise.all([a, b])).toEqual(["rows", "rows"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("never answers one workspace with another's read", async () => {
    await sharedMemo("ws-a", "7", "2026-10-30")("catalog", async () => "a's rows");
    const b = await sharedMemo("ws-b", "7", "2026-10-30")("catalog", async () => "b's rows");
    expect(b).toBe("b's rows");
  });

  it("reads again after any write (a new version) and on a new day", async () => {
    const load = vi.fn(async () => "rows");
    await sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    await sharedMemo("ws-a", "8", "2026-10-30")("catalog", load);
    await sharedMemo("ws-a", "8", "2026-10-31")("catalog", load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("frees a workspace's older versions once a newer one opens, and keeps other workspaces'", async () => {
    const load = vi.fn(async () => "rows");
    await sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    await sharedMemo("ws-b", "7", "2026-10-30")("catalog", load);
    await sharedMemo("ws-a", "8", "2026-10-30")("catalog", load);
    expect(load).toHaveBeenCalledTimes(3);
    await sharedMemo("ws-b", "7", "2026-10-30")("catalog", load);
    expect(load).toHaveBeenCalledTimes(3);
    // A request that read version 7 before the write is served fresh, not from a freed space.
    await sharedMemo("ws-a", "7", "2026-10-30")("catalog", load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("does not keep a failed read", async () => {
    const memo = sharedMemo("ws-a", "7", "2026-10-30");
    await expect(
      memo("catalog", async () => Promise.reject(new Error("timeout"))),
    ).rejects.toThrow();
    expect(await memo("catalog", async () => "rows")).toBe("rows");
  });

  it("keys long argument lists by their full SHA-256", async () => {
    expect(await digest(["a", "b"])).toBe(await digest(["a", "b"]));
    expect(await digest(["a", "b"])).not.toBe(await digest(["a,b"]));
    expect(await digest(["a", "b"])).toHaveLength(64);
  });
});

/** A client that records the order of reads and answers every one empty. */
function recordingClient(version: number | null, pending = false) {
  const calls: string[] = [];
  const builder = (name: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "range", "gte", "lte", "in", "is", "limit"])
      q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) => {
      calls.push(name);
      return Promise.resolve({ data: [], error: null }).then(ok);
    };
    return q;
  };
  const client = {
    schema: () => ({
      rpc: (name: string) =>
        name === "data_version"
          ? (calls.push(name),
            Promise.resolve(
              version == null
                ? { data: null, error: { message: "missing", code: "PGRST202" } }
                : { data: version, error: null },
            ))
          : name === "run_marks_pending"
            ? (calls.push(name), Promise.resolve({ data: pending, error: null }))
            : // The catalog with its functions not in the database.
              name === "video_catalog_since" || name === "video_catalog_base"
              ? Promise.resolve({ data: null, error: { message: "missing", code: "PGRST202" } })
              : builder(name),
      from: (table: string) => builder(table),
    }),
  };
  return { client: client as unknown as SupabaseClient, calls };
}

describe("workspaceTrackingApi", () => {
  it("reads the data version before any data, then serves repeats from the cache", async () => {
    const now = new Date("2026-10-30T03:00:00Z");
    const first = recordingClient(42);
    await (await workspaceTrackingApi(first.client, "ws-a", now)).freshness();
    expect(first.calls[0]).toBe("data_version");
    expect(first.calls).toContain("video_catalog_shared");

    const second = recordingClient(42);
    await (await workspaceTrackingApi(second.client, "ws-a", now)).freshness();
    expect(second.calls).toEqual(["data_version", "run_marks_pending"]);

    const otherWorkspace = recordingClient(42);
    await (await workspaceTrackingApi(otherWorkspace.client, "ws-b", now)).freshness();
    expect(otherWorkspace.calls).toContain("video_catalog_shared");

    const afterWrite = recordingClient(43);
    await (await workspaceTrackingApi(afterWrite.client, "ws-a", now)).freshness();
    expect(afterWrite.calls).toContain("video_catalog_shared");
  });

  it("keeps a read only for its minute while a collector run's marks are pending", async () => {
    const now = new Date("2026-10-30T03:00:10Z");
    // A read mid-run at version 50 is shared by the requests of its minute
    // (a cold page's concurrent reads compute the catalog once)...
    await (await workspaceTrackingApi(recordingClient(50, true).client, "ws-a", now)).freshness();
    const sameMinute = recordingClient(50, true);
    await (
      await workspaceTrackingApi(sameMinute.client, "ws-a", new Date("2026-10-30T03:00:50Z"))
    ).freshness();
    expect(sameMinute.calls).not.toContain("video_catalog_shared");
    // ...but not kept into the next minute...
    const nextMinute = recordingClient(50, true);
    await (
      await workspaceTrackingApi(nextMinute.client, "ws-a", new Date("2026-10-30T03:01:00Z"))
    ).freshness();
    expect(nextMinute.calls).toContain("video_catalog_shared");
    // ...nor served once nothing is pending at that version.
    const settled = recordingClient(50);
    await (
      await workspaceTrackingApi(settled.client, "ws-a", new Date("2026-10-30T03:01:00Z"))
    ).freshness();
    expect(settled.calls).toContain("video_catalog_shared");
    // A version's own reads are never served mid-run under a minute either.
    const own = recordingClient(52);
    await (await workspaceTrackingApi(own.client, "ws-a", now)).freshness();
    const midRun = recordingClient(52, true);
    await (await workspaceTrackingApi(midRun.client, "ws-a", now)).freshness();
    expect(midRun.calls).toContain("video_catalog_shared");
    // A known version (from the response cache's lookup) is checked too.
    const known = recordingClient(51, true);
    await (await workspaceTrackingApi(known.client, "ws-a", now, "51")).freshness();
    const again = recordingClient(51, true);
    await (
      await workspaceTrackingApi(again.client, "ws-a", new Date("2026-10-30T03:02:00Z"), "51")
    ).freshness();
    expect(again.calls).toContain("video_catalog_shared");
  });

  it("reads uncached when the version cannot be read", async () => {
    const now = new Date("2026-10-30T03:00:00Z");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 2; i++) {
      const c = recordingClient(null);
      await (await workspaceTrackingApi(c.client, "ws-a", now)).freshness();
      expect(c.calls).toContain("video_catalog_shared");
    }
    warn.mockRestore();
  });
});

describe("supabaseTrackingSource", () => {
  it("hands out a catalog no reader can sort in place", async () => {
    const { client } = recordingClient(1);
    const { videos } = await supabaseTrackingSource(
      client,
      "ws-a",
      new Date(),
      requestMemo(),
    ).catalog();
    expect(Object.isFrozen(videos)).toBe(true);
  });
});

describe("shared reads", () => {
  it("asks again while another instance computes, then reads its result", async () => {
    const calls: string[] = [];
    let busy = 2;
    const empty = { data: [], error: null };
    const builder = () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "range", "is", "limit"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(empty).then(ok);
      return q;
    };
    const client = {
      schema: () => ({
        rpc: (name: string) => {
          calls.push(name);
          if (name === "video_catalog_since" || name === "video_catalog_base")
            return Promise.resolve({ data: null, error: { message: "missing", code: "PGRST202" } });
          if (name === "video_catalog_shared")
            return Promise.resolve(busy-- > 0 ? { data: null, error: null } : empty);
          return builder();
        },
        from: () => builder(),
      }),
    } as unknown as SupabaseClient;
    await supabaseTrackingSource(client, "ws-a", new Date(), requestMemo()).catalog();
    expect(calls.filter((c) => c === "video_catalog_shared")).toHaveLength(3);
    expect(calls).not.toContain("video_catalog_json");
  });
});
