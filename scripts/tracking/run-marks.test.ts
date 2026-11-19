// A collector run's start ends a dead run's marks and warms before it writes.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BEAT_MS, beat, finishRun, startRun } from "./run-marks";

type Answer = { data?: unknown; error?: { code?: string; message: string } | null };

function fakeClient(answers: Record<string, Answer>) {
  const calls: string[] = [];
  const client = {
    schema: () => ({
      rpc: async (
        name: string,
        args: { p_run: string; p_dead?: string | null; p_unregistered_dead?: boolean },
      ) => {
        calls.push(
          `${name} ${args.p_run}${args.p_dead ? ` dead ${args.p_dead}` : ""}` +
            (args.p_unregistered_dead === false ? " beside a live writer" : ""),
        );
        const a = answers[name] ?? {};
        return { data: a.data ?? null, error: a.error ?? null };
      },
    }),
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const missing = { error: { code: "PGRST202", message: "missing" } };

afterEach(() => vi.useRealTimers());

describe("startRun", () => {
  it("10-30: a dead run's marks end at the next run's start, and that version is warmed before it writes", async () => {
    const { client, calls } = fakeClient({ begin_run: { data: 105 } });
    const log: string[] = [];
    await startRun(
      client,
      "run-2",
      undefined,
      (l) => log.push(l),
      async () => void calls.push("warm"),
    );
    // The run writes only after startRun returns: the warm came first.
    calls.push("first write");
    expect(calls).toEqual(["begin_run run-2", "warm", "first write"]);
    expect(log).toEqual(["a dead run's 105 marks ended; warming before this run writes"]);
  });

  it("warms nothing when no run left marks", async () => {
    const { client, calls } = fakeClient({ begin_run: { data: 0 } });
    await startRun(
      client,
      "run-2",
      undefined,
      () => {},
      async () => void calls.push("warm"),
    );
    expect(calls).toEqual(["begin_run run-2"]);
  });

  it("before the migration, or when the start fails, the run goes on", async () => {
    for (const answer of [missing, { error: { message: "timeout" } }]) {
      const { client, calls } = fakeClient({ begin_run: answer });
      const log: string[] = [];
      await startRun(
        client,
        "run-2",
        undefined,
        (l) => log.push(l),
        async () => void calls.push("warm"),
      );
      expect(calls).toEqual(["begin_run run-2"]);
      expect(log.length).toBe(answer === missing ? 0 : 1);
    }
  });

  it("names the run whose lock the host found dead, so its marks end even if it beat a moment ago", async () => {
    const dead = "aaaaaaaa-0000-4000-8000-000000000079";
    const { client, calls } = fakeClient({ begin_run: { data: 20 } });
    await startRun(
      client,
      "run-2",
      dead,
      () => {},
      async () => void calls.push("warm"),
    );
    expect(calls).toEqual([`begin_run run-2 dead ${dead}`, "warm"]);
    // A lock file from an older version holds only a pid.
    const old = fakeClient({ begin_run: { data: 0 } });
    await startRun(
      old.client,
      "run-2",
      "",
      () => {},
      async () => {},
    );
    expect(old.calls).toEqual(["begin_run run-2"]);
  });
});

describe("startRun beside read-tracked", () => {
  it("leaves unregistered marks alone while read-tracked's process is alive", async () => {
    const { client, calls } = fakeClient({ begin_run: { data: 0 } });
    await startRun(
      client,
      "run-2",
      undefined,
      () => {},
      async () => {},
      true,
    );
    expect(calls).toEqual(["begin_run run-2 beside a live writer"]);
  });
});

describe("beat", () => {
  it("says the run is alive every minute until stopped", async () => {
    vi.useFakeTimers();
    const { client, calls } = fakeClient({});
    const stop = beat(client, "run-2", () => {});
    await vi.advanceTimersByTimeAsync(BEAT_MS * 3);
    stop();
    await vi.advanceTimersByTimeAsync(BEAT_MS * 3);
    expect(calls).toEqual(["beat_run run-2", "beat_run run-2", "beat_run run-2"]);
  });
});

describe("finishRun", () => {
  it("ends the run's marks and the run", async () => {
    const { client, calls } = fakeClient({ finish_run: { data: 5188 } });
    const log: string[] = [];
    await finishRun(client, "run-2", (l) => log.push(l));
    expect(calls).toEqual(["finish_run run-2"]);
    expect(log).toEqual(["run marks ended: data version 5188"]);
  });

  it("on a database without finish_run, ends the marks the old way", async () => {
    const { client, calls } = fakeClient({ finish_run: missing, end_run_marks: { data: 7 } });
    await finishRun(client, "run-2", () => {});
    expect(calls).toEqual(["finish_run run-2", "end_run_marks run-2"]);
  });
});

describe("one data version per run", () => {
  it("collect.ts ends its marks once, after thumbnails and health, then warms", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(`${__dirname}/collect.ts`, "utf8");
    // No mark after the rollup: its writes and the health step's end in one.
    expect(src).not.toMatch(/endRunMarks|end_run_marks/);
    const health = src.indexOf("checkHealth(client, workspaceId, slotAt, runs, false)");
    // EndRun holds the one finishRun: the normal way out and a signal share it.
    const finish = src.indexOf("await endRun()");
    expect(src.indexOf("await finishRun(client, runId, log)")).toBeGreaterThan(
      src.indexOf("const endRun = "),
    );
    const warm = src.lastIndexOf("await warmApi(workspaceId)");
    expect(health).toBeGreaterThan(0);
    expect(finish).toBeGreaterThan(health);
    expect(warm).toBeGreaterThan(finish);
    expect(src.match(/await finishRun\(/g)).toHaveLength(1);
  });

  it("beats before the start's warm, which may take minutes, so the run is never judged dead", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(`${__dirname}/collect.ts`, "utf8");
    const beatAt = src.indexOf("stopBeat = beat(client, runId, log)");
    const startAt = src.indexOf("await startRun(");
    expect(beatAt).toBeGreaterThan(0);
    expect(beatAt).toBeLessThan(startAt);
  });
});
