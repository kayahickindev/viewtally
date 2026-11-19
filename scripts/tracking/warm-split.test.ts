// The collector's warm, one request per part.
import { describe, expect, it } from "vitest";
import { PART_TIMEOUT_MS, warmSplit } from "./warm-split";

type Answer = { status: number; text: string };
const ok = (data: unknown): Answer => ({ status: 200, text: JSON.stringify({ data }) });

function server(answer: (query: string, n: number) => Answer) {
  const asked: string[] = [];
  const timeouts: number[] = [];
  const counts = new Map<string, number>();
  const post = async (query: string, timeoutMs: number) => {
    asked.push(query);
    timeouts.push(timeoutMs);
    const n = (counts.get(query) ?? 0) + 1;
    counts.set(query, n);
    return answer(query, n);
  };
  return { post, asked, timeouts };
}

describe("warmSplit", () => {
  it("asks for the plan, then warms each part in its order, one request each", async () => {
    const parts = ["overview|from=a&to=b", "videos|page1", "collection|c-1"];
    const s = server((q) => (q === "&plan=1" ? ok({ parts }) : ok({ warmed: 3, cached: 1 })));
    const log: string[] = [];
    expect(await warmSplit(s.post, (l) => log.push(l))).toEqual({ failed: [] });
    expect(s.asked).toEqual(["&plan=1", ...parts.map((p) => `&part=${encodeURIComponent(p)}`)]);
    expect(s.timeouts.slice(1).every((t) => t === PART_TIMEOUT_MS)).toBe(true);
    expect(log.at(-1)).toMatch(/^warm: 3 parts in [\d.]+ s, 9 views warmed, 3 cached, 0 held/);
  });

  it("a failed part costs only itself, and is tried once more at the end", async () => {
    const parts = ["p1", "p2", "p3"];
    const s = server((q, n) => {
      if (q === "&plan=1") return ok({ parts });
      if (q === "&part=p1" && n === 1) return { status: 500, text: "Something went wrong" };
      if (q === "&part=p2") throw new Error("The operation was aborted due to timeout");
      return ok({ warmed: 1, cached: 0 });
    });
    const log: string[] = [];
    expect(await warmSplit(s.post, (l) => log.push(l))).toEqual({ failed: ["p2"] });
    expect(s.asked).toEqual([
      "&plan=1",
      "&part=p1",
      "&part=p2",
      "&part=p3",
      "&part=p1",
      "&part=p2",
    ]);
    expect(log.at(-1)).toContain("2 views warmed");
    expect(log.at(-1)).toContain("failed: p2");
  });

  it("an older deployment warms everything at plan=1: its answer is logged as before", async () => {
    const s = server(() => ok({ warmed: 18, cached: 0, collections: 13 }));
    const log: string[] = [];
    expect(await warmSplit(s.post, (l) => log.push(l))).toEqual({ failed: [] });
    expect(s.asked).toEqual(["&plan=1"]);
    expect(s.timeouts).toEqual([120_000]);
    expect(log).toEqual([expect.stringMatching(/^warm: 200 \{"data":\{"warmed":18/)]);
  });

  it("finishes only the warm claim its plan took", async () => {
    const claim = { key: "b|2026-10-31|~page|warm|1", version: "41", nonce: "1|n" };
    const s = server((q) => (q === "&plan=1" ? ok({ parts: ["p1"], claim }) : ok({ warmed: 1 })));
    await warmSplit(s.post, () => {});
    expect(s.asked.at(-1)).toBe(
      `&finish=1&claim=${encodeURIComponent(claim.key)}&version=41&nonce=${encodeURIComponent("1|n")}`,
    );
    // Without a claim of its own (another warm holds the version), it finishes nothing.
    const t = server((q) => (q === "&plan=1" ? ok({ parts: ["p1"] }) : ok({ warmed: 1 })));
    await warmSplit(t.post, () => {});
    expect(t.asked).toEqual(["&plan=1", "&part=p1"]);
  });

  it("a new UTC day mid-warm: plans once more and warms the new day's parts", async () => {
    let day = 1;
    const s = server((q) => {
      if (q === "&plan=1") return ok({ parts: day === 1 ? ["a", "w1", "c"] : ["a", "w2", "c"] });
      if (q === "&part=w1") {
        day = 2;
        return { status: 400, text: '{"error":{"message":"unknown part"}}' };
      }
      return ok({ warmed: 1 });
    });
    const log: string[] = [];
    expect(await warmSplit(s.post, (l) => log.push(l))).toEqual({ failed: [] });
    expect(s.asked).toEqual(["&plan=1", "&part=a", "&part=w1", "&plan=1", "&part=w2", "&part=c"]);
  });

  it("starts no part past its budget (the run start's warm)", async () => {
    let now = 0;
    const real = Date.now;
    Date.now = () => now;
    try {
      const s = server((q) => {
        now += 40_000;
        return q === "&plan=1" ? ok({ parts: ["p1", "p2", "p3", "p4"] }) : ok({ warmed: 1 });
      });
      const log: string[] = [];
      await warmSplit(s.post, (l) => log.push(l), 90_000);
      expect(s.asked).toEqual(["&plan=1", "&part=p1", "&part=p2"]);
      expect(log.at(-1)).toContain("2 past the budget");
    } finally {
      Date.now = real;
    }
  });

  it("a failed plan is logged and warms nothing", async () => {
    const s = server(() => ({ status: 500, text: "Something went wrong" }));
    const log: string[] = [];
    expect(await warmSplit(s.post, (l) => log.push(l))).toEqual({ failed: ["all"] });
    expect(log).toEqual(["warm: 500 Something went wrong"]);
  });
});
