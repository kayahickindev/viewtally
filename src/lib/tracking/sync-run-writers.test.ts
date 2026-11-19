// The rows the collector store's sync_runs writer sends, pinned byte for byte
// (key order included).
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeClient, createFakeState, type FakeState } from "../../test/fake-supabase";
import { supabaseCollectorStore } from "./supabase-collector-store";

const WS = "ws";
const NOW = "2026-11-02T12:00:00.000Z";
const errors = Array.from({ length: 260 }, (_, i) => `e${i}`);

function fake(): { client: SupabaseClient; state: FakeState } {
  const state = createFakeState();
  state.resolve = (op) =>
    op.table === "tracking.sync_runs" && op.action === "insert" ? { data: { id: 7 } } : undefined;
  return { client: createFakeClient(state) as unknown as SupabaseClient, state };
}

/** The sync_runs writes as sent: action, JSON payload (key order kept), filters. */
const runWrites = (state: FakeState) =>
  state.ops
    .filter((op) => op.table === "tracking.sync_runs")
    .map((op) => ({ action: op.action, payload: JSON.stringify(op.payload), filters: op.filters }));

const capped = (n: number) => JSON.stringify(errors.slice(0, n));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => vi.useRealTimers());

describe("sync_runs rows the collector store sends", () => {
  it("the collector store: start, heartbeat and finish", async () => {
    const { client, state } = fake();
    const store = supabaseCollectorStore(client, WS, {
      platform: "instagram",
      source: "scrapecreators",
    });
    const counts = { accountsSeen: 3, videosSeen: 40, snapshotsWritten: 38, errors };

    expect(await store.startRun("instagram-recent")).toBe(7);
    await store.heartbeat(7, counts);
    await store.finishRun(7, "partial", { ...counts, creditsUsed: 12 });
    await store.finishRun(7, "ok", { ...counts, errors: [] });

    const idFilter = [{ kind: "eq", column: "id", value: 7 }];
    expect(runWrites(state)).toEqual([
      {
        action: "insert",
        payload:
          '{"workspace_id":"ws","job":"instagram-recent","source":"scrapecreators","status":"running"}',
        filters: [],
      },
      {
        action: "update",
        payload: `{"heartbeat_at":"${NOW}","accounts_seen":3,"videos_seen":40,"snapshots_written":38,"error_count":260,"errors":${capped(200)}}`,
        filters: idFilter,
      },
      {
        action: "update",
        payload: `{"status":"partial","finished_at":"${NOW}","heartbeat_at":"${NOW}","accounts_seen":3,"videos_seen":40,"snapshots_written":38,"error_count":260,"errors":${capped(200)},"credits_used":12}`,
        filters: idFilter,
      },
      {
        action: "update",
        payload: `{"status":"ok","finished_at":"${NOW}","heartbeat_at":"${NOW}","accounts_seen":3,"videos_seen":40,"snapshots_written":38,"error_count":0,"errors":[]}`,
        filters: idFilter,
      },
    ]);
  });

  it("the collector store tags a run with its default source", async () => {
    const { client, state } = fake();
    await supabaseCollectorStore(client, WS).startRun("tiktok-full");
    expect(runWrites(state)[0].payload).toBe(
      '{"workspace_id":"ws","job":"tiktok-full","source":"public","status":"running"}',
    );
  });
});
