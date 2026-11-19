// A run nothing is beating any more does not stay "running".
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFakeClient, createFakeState, writes } from "../../test/fake-supabase";
import {
  STALE_RUN_MINUTES,
  supabaseStaleRunStore,
  sweepStaleRuns,
  type RunningRun,
} from "./health";

const NOW = new Date("2026-11-01T22:06:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

function fakeStore(rows: RunningRun[], lost: number[] = []) {
  const marks: Array<{ id: number; error: string; cutoff: string }> = [];
  return {
    marks,
    runningRuns: async () => rows,
    markAborted: async (run: RunningRun, error: string, _at: Date, cutoff: Date) => {
      if (lost.includes(run.id)) return false;
      marks.push({ id: run.id, error, cutoff: cutoff.toISOString() });
      return true;
    },
  };
}

describe("sweepStaleRuns", () => {
  it("marks the three rows of 11-01 failed, one report line each", async () => {
    const store = fakeStore([
      { id: 104, job: "instagram-full", heartbeatAt: "2026-11-01T07:22:55.422608+00:00" },
      { id: 105, job: "tiktok-full", heartbeatAt: "2026-11-01T10:20:11.170866+00:00" },
      { id: 107, job: "instagram-full", heartbeatAt: "2026-11-01T13:48:54.16+00:00" },
    ]);
    const lines = await sweepStaleRuns(store, NOW);
    expect(store.marks.map((m) => [m.id, m.error])).toEqual([
      [104, "aborted (no heartbeat since 2026-11-01T07:22:55.422Z)"],
      [105, "aborted (no heartbeat since 2026-11-01T10:20:11.170Z)"],
      [107, "aborted (no heartbeat since 2026-11-01T13:48:54.160Z)"],
    ]);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatch(/^ERROR instagram-full run 107 aborted \(no heartbeat since /);
  });

  it("leaves a run that beat within the 30 minutes alone, and takes one just past them", async () => {
    expect(STALE_RUN_MINUTES).toBe(30);
    const store = fakeStore([
      { id: 1, job: "tiktok-full", heartbeatAt: ago(29) },
      { id: 2, job: "tiktok-full", heartbeatAt: ago(30) },
      { id: 3, job: "tiktok-full", heartbeatAt: ago(31) },
    ]);
    const lines = await sweepStaleRuns(store, NOW);
    expect(store.marks.map((m) => m.id)).toEqual([3]);
    expect(lines).toHaveLength(1);
  });

  it("writes only behind the cutoff, so a beat after the read keeps its run", async () => {
    const store = fakeStore([{ id: 3, job: "tiktok-full", heartbeatAt: ago(31) }]);
    await sweepStaleRuns(store, NOW);
    expect(store.marks[0].cutoff).toBe(ago(30));
  });

  it("says nothing about a run that came back between the read and the write", async () => {
    const store = fakeStore([{ id: 3, job: "tiktok-full", heartbeatAt: ago(31) }], [3]);
    expect(await sweepStaleRuns(store, NOW)).toEqual([]);
  });

  it("a dry run writes nothing and only says what it would do", async () => {
    const store = fakeStore([{ id: 3, job: "tiktok-full", heartbeatAt: ago(31) }]);
    const lines = await sweepStaleRuns(store, NOW, { dryRun: true });
    expect(store.marks).toEqual([]);
    expect(lines[0]).toMatch(/^would mark tiktok-full run 3 failed/);
  });

  it("is quiet with nothing to sweep", async () => {
    expect(await sweepStaleRuns(fakeStore([]), NOW)).toEqual([]);
  });

  it("one write that fails is its own ERROR line and the rest still go", async () => {
    const store = fakeStore([
      { id: 1, job: "tiktok-full", heartbeatAt: ago(40) },
      { id: 2, job: "tiktok-full", heartbeatAt: ago(40) },
    ]);
    const real = store.markAborted;
    store.markAborted = async (run, error, at, cutoff) => {
      if (run.id === 1) throw new Error("database gone");
      return real(run, error, at, cutoff);
    };
    const lines = await sweepStaleRuns(store, NOW);
    expect(store.marks.map((m) => m.id)).toEqual([2]);
    expect(lines[0]).toMatch(/^ERROR tiktok-full run 1 .*not marked.*database gone/);
    expect(lines).toHaveLength(2);
  });
});

describe("supabaseStaleRunStore", () => {
  const run = { id: 107, job: "instagram-full", heartbeatAt: ago(40) };
  function store(updated: unknown[]) {
    const state = createFakeState();
    state.resolve = (op) => {
      if (op.action === "update") return { data: updated };
      if (op.single) return { data: { errors: ["@a listing failed"] } };
      return { data: [{ id: 107, job: "instagram-full", heartbeat_at: ago(40) }] };
    };
    const client = createFakeClient(state) as unknown as SupabaseClient;
    return { state, stale: supabaseStaleRunStore(client, "ws") };
  }

  it("reads only this workspace's running runs", async () => {
    const { state, stale } = store([]);
    expect(await stale.runningRuns()).toEqual([run]);
    const filters = state.ops[0].filters.map((f) => [f.kind, f.column, f.value]);
    expect(filters).toContainEqual(["eq", "workspace_id", "ws"]);
    expect(filters).toContainEqual(["eq", "status", "running"]);
  });

  it("writes failed behind the running and cutoff guards, keeping the run's errors and its beat", async () => {
    const { state, stale } = store([{ id: 107 }]);
    const cutoff = new Date(ago(30));
    expect(await stale.markAborted(run, "aborted (x)", NOW, cutoff)).toBe(true);
    const [op] = writes(state, "tracking.sync_runs");
    expect(op.payload).toEqual({
      status: "failed",
      finished_at: NOW.toISOString(),
      error_count: 2,
      errors: ["aborted (x)", "@a listing failed"],
    });
    const filters = op.filters.map((f) => [f.kind, f.column, f.value]);
    expect(filters).toContainEqual(["eq", "id", 107]);
    expect(filters).toContainEqual(["eq", "status", "running"]);
    expect(filters).toContainEqual(["lt", "heartbeat_at", cutoff.toISOString()]);
  });

  it("answers false when the guards matched no row: the run came back", async () => {
    const { stale } = store([]);
    expect(await stale.markAborted(run, "aborted (x)", NOW, new Date(ago(30)))).toBe(false);
  });
});
