// The one sync_runs helper, over the fake client.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createFakeClient, createFakeState, type FakeState } from "../../test/fake-supabase";
import {
  finishSyncRun,
  heartbeatSyncRun,
  startSyncRun,
  SYNC_RUN_ERROR_CAP,
  syncRunColumns,
  syncRunStatus,
} from "./sync-run";

const AT = new Date("2026-11-02T12:00:00.000Z");

function fake(): { client: SupabaseClient; state: FakeState } {
  const state = createFakeState();
  state.resolve = (op) =>
    op.table === "tracking.sync_runs" && op.action === "insert" ? { data: { id: 41 } } : undefined;
  return { client: createFakeClient(state) as unknown as SupabaseClient, state };
}

describe("startSyncRun", () => {
  it("inserts a running row with its source and returns its id", async () => {
    const { client, state } = fake();
    const id = await startSyncRun(client, {
      workspaceId: "ws",
      job: "tiktok-full",
      source: "public",
    });
    expect(id).toBe(41);
    expect(state.ops).toHaveLength(1);
    expect(state.ops[0]).toMatchObject({ table: "tracking.sync_runs", action: "insert" });
    expect(JSON.stringify(state.ops[0].payload)).toBe(
      '{"workspace_id":"ws","job":"tiktok-full","source":"public","status":"running"}',
    );
  });

  it("sends no source when the run has none", async () => {
    const { client, state } = fake();
    await startSyncRun(client, { workspaceId: "ws", job: "rollup" });
    expect(state.ops[0].payload).not.toHaveProperty("source");
  });

  it("throws what the database said", async () => {
    const { client, state } = fake();
    state.resolve = () => ({ data: null, error: { message: "permission denied" } });
    await expect(startSyncRun(client, { workspaceId: "ws", job: "x" })).rejects.toThrow(
      "permission denied",
    );
  });
});

describe("finishSyncRun", () => {
  it("writes the status, one finish time for finished and heartbeat, and the counts", async () => {
    const { client, state } = fake();
    await finishSyncRun(client, 41, {
      status: "partial",
      accountsSeen: 2,
      videosSeen: 9,
      snapshotsWritten: 8,
      errors: ["one"],
      creditsUsed: 3,
      finishedAt: AT,
    });
    const [op] = state.ops;
    expect(op).toMatchObject({
      action: "update",
      filters: [{ kind: "eq", column: "id", value: 41 }],
    });
    expect(op.payload).toEqual({
      status: "partial",
      finished_at: AT.toISOString(),
      heartbeat_at: AT.toISOString(),
      accounts_seen: 2,
      videos_seen: 9,
      snapshots_written: 8,
      error_count: 1,
      errors: ["one"],
      credits_used: 3,
    });
  });

  it("caps the stored errors but counts every one", async () => {
    const { client, state } = fake();
    const errors = Array.from({ length: SYNC_RUN_ERROR_CAP + 5 }, (_, i) => `e${i}`);
    await finishSyncRun(client, 41, { status: "failed", errors, finishedAt: AT });
    const row = state.ops[0].payload as { errors: string[]; error_count: number };
    expect(SYNC_RUN_ERROR_CAP).toBe(200);
    expect(row.errors).toEqual(errors.slice(0, 200));
    expect(row.error_count).toBe(205);
  });

  it("an explicit error count wins over the errors' length", async () => {
    const { client, state } = fake();
    await finishSyncRun(client, 41, { status: "ok", errors: ["a note"], errorCount: 0 });
    expect(state.ops[0].payload).toMatchObject({ error_count: 0, errors: ["a note"] });
  });

  it("writes only the counts it is given", async () => {
    const { client, state } = fake();
    await finishSyncRun(client, 41, { status: "ok", errors: [], finishedAt: AT });
    expect(Object.keys(state.ops[0].payload as object)).toEqual([
      "status",
      "finished_at",
      "heartbeat_at",
      "error_count",
      "errors",
    ]);
  });
});

describe("heartbeatSyncRun", () => {
  it("moves the heartbeat and writes the counts, not the status", async () => {
    const { client, state } = fake();
    await heartbeatSyncRun(client, 41, { videosSeen: 3, errors: [], creditsUsed: 0 }, AT);
    expect(JSON.stringify(state.ops[0].payload)).toBe(
      `{"heartbeat_at":"${AT.toISOString()}","videos_seen":3,"error_count":0,"errors":[],"credits_used":0}`,
    );
  });
});

describe("syncRunColumns", () => {
  it("keeps the order every writer has always sent", () => {
    expect(
      Object.keys(
        syncRunColumns({
          creditsUsed: 1,
          errors: [],
          snapshotsWritten: 1,
          videosSeen: 1,
          accountsSeen: 1,
        }),
      ),
    ).toEqual([
      "accounts_seen",
      "videos_seen",
      "snapshots_written",
      "error_count",
      "errors",
      "credits_used",
    ]);
  });
});

describe("syncRunStatus", () => {
  it("is failed when every unit tried failed", () => {
    expect(syncRunStatus(3, 3, 3)).toBe("failed");
  });
  it("is partial when some failed or anything logged an error", () => {
    expect(syncRunStatus(3, 1, 1)).toBe("partial");
    expect(syncRunStatus(3, 0, 1)).toBe("partial");
  });
  it("is ok with no errors", () => {
    expect(syncRunStatus(3, 0, 0)).toBe("ok");
  });
  it("a run that tried nothing is not failed", () => {
    expect(syncRunStatus(0, 0, 0)).toBe("ok");
    expect(syncRunStatus(0, 0, 2)).toBe("partial");
  });
});
