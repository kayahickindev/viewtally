// A collector told to stop marks its open runs failed and exits 143,
// so a run never stays "running" and no new platform starts after the signal.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ABORT_DEADLINE_MS, LIVE_BEAT_MS, collectAbort } from "./collect-abort";
import type { RunCounts, RunStatus } from "../../src/lib/tracking/tiktok-collector";

const counts = (over: Partial<RunCounts> = {}): RunCounts => ({
  accountsSeen: 0,
  videosSeen: 0,
  snapshotsWritten: 0,
  errors: [],
  ...over,
});

function fakeStore(first = 100) {
  let next = first;
  const finished: Array<{ id: number; status: RunStatus; counts: RunCounts }> = [];
  const beats: number[] = [];
  return {
    finished,
    beats,
    started: [] as string[],
    async startRun(job: string) {
      this.started.push(job);
      return ++next;
    },
    async heartbeat(id: number, _counts?: RunCounts) {
      beats.push(id);
    },
    async finishRun(id: number, status: RunStatus, c: RunCounts) {
      finished.push({ id, status, counts: c });
    },
  };
}

function setup(over: { cleanup?: () => Promise<void>; deadlineMs?: number } = {}) {
  const exits: number[] = [];
  const lines: string[] = [];
  const abort = collectAbort({
    log: (l) => lines.push(l),
    exit: (c) => exits.push(c),
    deadlineMs: over.deadlineMs ?? 1_000,
  });
  if (over.cleanup) abort.setCleanup(over.cleanup);
  return { abort, exits, lines };
}

describe("collectAbort", () => {
  it("marks an open run failed with the signal and the step, then exits 143", async () => {
    const { abort, exits } = setup();
    const store = fakeStore();
    const tracked = abort.track(store);
    abort.at("instagram");
    const id = await tracked.startRun("instagram-full");
    await abort.onSignal("SIGTERM");
    expect(store.finished).toHaveLength(1);
    expect(store.finished[0]).toMatchObject({ id, status: "failed" });
    expect(store.finished[0].counts.errors).toEqual(["aborted: SIGTERM at instagram"]);
    expect(exits).toEqual([143]);
  });

  it("exits 143 on SIGINT too, naming it", async () => {
    const { abort, exits } = setup();
    const store = fakeStore();
    await abort.track(store).startRun("tiktok-full");
    abort.at("tiktok");
    await abort.onSignal("SIGINT");
    expect(store.finished[0].counts.errors[0]).toBe("aborted: SIGINT at tiktok");
    expect(exits).toEqual([143]);
  });

  it("marks every run still open on every store, and leaves a finished run alone", async () => {
    const { abort } = setup();
    const a = fakeStore();
    const b = fakeStore();
    const ta = abort.track(a);
    const tb = abort.track(b);
    const done = await ta.startRun("tiktok-young");
    await ta.finishRun(done, "ok", counts());
    const openA = await ta.startRun("instagram-catchup");
    const openB = await tb.startRun("instagram-graph");
    await abort.onSignal("SIGTERM");
    expect(a.finished.map((f) => [f.id, f.status])).toEqual([
      [done, "ok"],
      [openA, "failed"],
    ]);
    expect(b.finished.map((f) => [f.id, f.status])).toEqual([[openB, "failed"]]);
  });

  it("keeps what the last heartbeat counted, with the abort first so the row's cap never drops it", async () => {
    const { abort } = setup();
    const store = fakeStore();
    const t = abort.track(store);
    const id = await t.startRun("instagram-full");
    const seen = counts({ videosSeen: 65, creditsUsed: 127, errors: ["@a listing failed"] });
    await t.heartbeat(id, seen);
    abort.at("instagram");
    await abort.onSignal("SIGTERM");
    expect(store.finished[0].counts).toMatchObject({ videosSeen: 65, creditsUsed: 127 });
    expect(store.finished[0].counts.errors).toEqual([
      "aborted: SIGTERM at instagram",
      "@a listing failed",
    ]);
  });

  it("records the credits a run spent before its first heartbeat", async () => {
    const { abort } = setup();
    const store = fakeStore();
    const t = abort.track(store);
    abort.at("instagram");
    abort.credits(() => 42);
    await t.startRun("instagram-full");
    await abort.onSignal("SIGTERM");
    expect(store.finished[0].counts.creditsUsed).toBe(42);
  });

  it("never starts a run after the signal, and says it is stopped", async () => {
    const { abort } = setup();
    const store = fakeStore();
    const t = abort.track(store);
    expect(abort.stopped()).toBe(false);
    await abort.onSignal("SIGTERM");
    expect(abort.stopped()).toBe(true);
    await expect(t.startRun("facebook-full")).rejects.toThrow(/SIGTERM/);
    expect(store.started).toEqual([]);
  });

  it("the collector's own late finish and heartbeat never overwrite the abort", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { abort } = setup({ cleanup: () => gate });
    const store = fakeStore();
    const t = abort.track(store);
    const id = await t.startRun("tiktok-full");
    abort.at("tiktok");
    const stopping = abort.onSignal("SIGTERM");
    await t.heartbeat(id, counts());
    await t.finishRun(id, "ok", counts());
    release();
    await stopping;
    expect(store.finished.map((f) => f.status)).toEqual(["failed"]);
    expect(store.beats).toEqual([]);
  });

  it("a run whose insert was in flight at the signal is marked too", async () => {
    const { abort } = setup();
    const store = fakeStore();
    let answer = (_: number) => {};
    const slow = {
      ...store,
      finishRun: store.finishRun.bind(store),
      startRun: (_job: string) => new Promise<number>((r) => (answer = r)),
    };
    const t = abort.track(slow);
    const opening = t.startRun("facebook-full");
    const stopping = abort.onSignal("SIGTERM");
    answer(7);
    await opening;
    await stopping;
    expect(store.finished.map((f) => f.id)).toEqual([7]);
  });

  it("a normal finish in flight at the signal stands, not marked aborted", async () => {
    const { abort } = setup();
    const store = fakeStore();
    let done = () => {};
    const written: string[] = [];
    const slow = {
      ...store,
      startRun: store.startRun.bind(store),
      finishRun: async (id: number, status: RunStatus, c: RunCounts) => {
        if (status === "ok") await new Promise<void>((r) => (done = r));
        written.push(status);
        await store.finishRun(id, status, c);
      },
    };
    const t = abort.track(slow);
    const id = await t.startRun("tiktok-young");
    const finishing = t.finishRun(id, "ok", counts());
    const stopping = abort.onSignal("SIGTERM");
    done();
    await finishing;
    await stopping;
    expect(written).toEqual(["ok"]);
  });

  it("a normal finish that fails at the signal is marked aborted", async () => {
    const { abort } = setup();
    const store = fakeStore();
    let fail = (_: Error) => {};
    const slow = {
      ...store,
      startRun: store.startRun.bind(store),
      finishRun: (id: number, status: RunStatus, c: RunCounts) =>
        status === "ok"
          ? new Promise<void>((_, reject) => (fail = reject))
          : store.finishRun(id, status, c),
    };
    const t = abort.track(slow);
    const id = await t.startRun("tiktok-young");
    const finishing = t.finishRun(id, "ok", counts());
    const stopping = abort.onSignal("SIGTERM");
    fail(new Error("network"));
    await expect(finishing).rejects.toThrow("network");
    await stopping;
    expect(store.finished.map((f) => [f.id, f.status])).toEqual([[id, "failed"]]);
  });

  it("runs the cleanup once, after the marks", async () => {
    const order: string[] = [];
    const { abort } = setup({
      cleanup: async () => {
        order.push("cleanup");
      },
    });
    const store = fakeStore();
    const realFinish = store.finishRun.bind(store);
    store.finishRun = async (id, status, c) => {
      order.push("mark");
      await realFinish(id, status, c);
    };
    await abort.track(store).startRun("tiktok-full");
    await abort.onSignal("SIGTERM");
    await abort.onSignal("SIGTERM");
    expect(order).toEqual(["mark", "cleanup"]);
  });

  it("a mark that fails is logged, the others still go, and it still exits 143", async () => {
    const { abort, exits, lines } = setup();
    const bad = fakeStore();
    bad.finishRun = async () => {
      throw new Error("database gone");
    };
    const good = fakeStore(200);
    await abort.track(bad).startRun("tiktok-full");
    await abort.track(good).startRun("instagram-full");
    await abort.onSignal("SIGTERM");
    expect(good.finished).toHaveLength(1);
    expect(lines.join("\n")).toContain("database gone");
    expect(exits).toEqual([143]);
  });

  it("exits 143 at its deadline when the database never answers, before a supervisor's SIGKILL", async () => {
    const { abort, exits, lines } = setup({ deadlineMs: 20 });
    const store = fakeStore();
    store.finishRun = () => new Promise<void>(() => {});
    await abort.track(store).startRun("tiktok-full");
    await abort.onSignal("SIGTERM");
    expect(exits).toEqual([143]);
    expect(lines.join("\n")).toMatch(/deadline/);
  });

  it("works on a store with no heartbeat (the Graph store)", async () => {
    const { abort } = setup();
    const store = fakeStore();
    const { heartbeat: _unused, ...graph } = store;
    const t = abort.track({
      ...graph,
      startRun: store.startRun.bind(store),
      finishRun: store.finishRun.bind(store),
    });
    expect("heartbeat" in t).toBe(false);
    await t.startRun("instagram-graph");
    await abort.onSignal("SIGTERM");
    expect(store.finished[0].status).toBe("failed");
  });
});

describe("collectAbort's beats", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("beats an open run on a clock with its latest counts, until the signal", async () => {
    expect(LIVE_BEAT_MS).toBeLessThan(30 * 60_000);
    const abort = collectAbort({ log: () => {}, exit: () => {}, beatMs: 5 });
    const store = fakeStore();
    const id = await abort.track(store).startRun("tiktok-full");
    await wait(30);
    expect(store.beats.length).toBeGreaterThan(0);
    expect(new Set(store.beats)).toEqual(new Set([id]));
    await abort.onSignal("SIGTERM");
    const seen = store.beats.length;
    await wait(30);
    expect(store.beats.length).toBe(seen);
  });

  it("a beat in flight at the signal lands before the mark, so the mark's errors stand", async () => {
    const { abort } = setup();
    const order: string[] = [];
    const store = fakeStore();
    let land = () => {};
    const slow = {
      startRun: store.startRun.bind(store),
      finishRun: async (id: number, s: RunStatus, c: RunCounts) => {
        order.push("mark");
        await store.finishRun(id, s, c);
      },
      heartbeat: (_id: number, _c: RunCounts) =>
        new Promise<void>((r) => {
          land = () => {
            order.push("beat");
            r();
          };
        }),
    };
    const t = abort.track(slow);
    const id = await t.startRun("tiktok-full");
    const beating = t.heartbeat(id, counts());
    const stopping = abort.onSignal("SIGTERM");
    land();
    await beating;
    await stopping;
    expect(order).toEqual(["beat", "mark"]);
  });
});

describe("collect.ts wires the abort in", () => {
  const src = readFileSync(`${__dirname}/collect.ts`, "utf8");

  it("the exit comes before a supervisor's kill", () => {
    expect(ABORT_DEADLINE_MS).toBeLessThanOrEqual(15_000);
  });

  it("handles both signals, tracks all three stores and tells runPlatforms", () => {
    expect(src).toContain('process.on("SIGTERM", () => void abort.onSignal("SIGTERM"))');
    expect(src).toContain('process.on("SIGINT", () => void abort.onSignal("SIGINT"))');
    expect(src.match(/abort\.track\(/g)).toHaveLength(3);
    expect(src).toContain("{ stopped: abort.stopped, onStep: abort.at }");
    expect(src).toContain("abort.setCleanup(endRun)");
  });

  it("sweeps inside the health step, and its ERROR lines go on the row", () => {
    expect(src).toContain(
      "sweepStaleRuns(supabaseStaleRunStore(client, workspaceId), now, { dryRun })",
    );
    expect(src).toContain('...swept.filter((l) => l.startsWith("ERROR"))');
  });
});
