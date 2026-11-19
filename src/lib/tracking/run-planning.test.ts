// Every collector run's credits count inside the daily credit budget:
// creditsSince, as collect.ts calls it, reads them back from sync_runs.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createFakeClient, createFakeState, type Op } from "../../test/fake-supabase";
import { creditsSince } from "./run-planning";
import { supabaseCollectorStore } from "./supabase-collector-store";

type Row = Record<string, unknown>;

/** tracking.sync_runs in memory: inserts and updates apply, reads filter on eq and gte. */
function runsTable() {
  const rows: Row[] = [];
  const state = createFakeState();
  const matches = (op: Op, r: Row) =>
    op.filters.every((f) =>
      f.kind === "eq"
        ? r[f.column] === f.value
        : f.kind === "gte"
          ? String(r[f.column]) >= String(f.value)
          : true,
    );
  state.resolve = (op) => {
    if (op.table !== "tracking.sync_runs") return undefined;
    if (op.action === "insert") {
      const row = {
        id: rows.length + 1,
        started_at: new Date().toISOString(),
        ...(op.payload as Row),
      };
      rows.push(row);
      return { data: { id: row.id } };
    }
    if (op.action === "update") {
      for (const r of rows) if (matches(op, r)) Object.assign(r, op.payload);
      return { data: null };
    }
    return { data: rows.filter((r) => matches(op, r)) };
  };
  return { client: createFakeClient(state) as unknown as SupabaseClient, rows };
}

const finish = async (
  store: ReturnType<typeof supabaseCollectorStore>,
  job: string,
  creditsUsed: number,
  status: "ok" | "failed" = "ok",
) =>
  store.finishRun(await store.startRun(job), status, {
    accountsSeen: 1,
    videosSeen: 1,
    snapshotsWritten: 1,
    errors: status === "failed" ? ["boom"] : [],
    creditsUsed,
  });

describe("creditsSince", () => {
  it("adds up every run's credits", async () => {
    const { client, rows } = runsTable();
    const since = new Date(Date.now() - 86_400_000);
    const store = supabaseCollectorStore(client, "ws", { source: "scrapecreators" });
    await finish(store, "tiktok-full", 100);
    await finish(store, "instagram-window", 20);
    expect(rows.map((r) => [r.job, r.credits_used])).toEqual([
      ["tiktok-full", 100],
      ["instagram-window", 20],
    ]);
    expect(await creditsSince(client, "ws", since)).toBe(120);
  });

  it("counts a failed run's credits too, and no other workspace's", async () => {
    const { client } = runsTable();
    await finish(supabaseCollectorStore(client, "ws"), "facebook-full", 7, "failed");
    await finish(supabaseCollectorStore(client, "other"), "facebook-full", 20);
    expect(await creditsSince(client, "ws", new Date(Date.now() - 86_400_000))).toBe(7);
  });
});
