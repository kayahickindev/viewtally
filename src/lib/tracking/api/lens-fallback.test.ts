// Lens totals the database gave up on fall back to stored totals
//, and that answer is reported so it is never stored for every
// instance; a missing lens function is the answer until its migration lands.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { clearSharedCache, sharedMemo } from "./cache";
import { supabaseTrackingSource } from "./supabase-source";

const stored = [
  { day: "2026-10-29", views: 5, likes: null, comments: null, shares: null, saves: null },
];

const lensRows = [
  { day: "2026-10-29", views: 7, likes: null, comments: null, shares: null, saves: null },
];

/**
 * tracking.rpc: lens_daily_totals answers `lens` (an error, or after `heals`
 * calls its rows), daily_totals_shared the stored rows, and
 * lens_daily_totals_shared `shared`: missing unless given.
 */
const missing = { code: "PGRST202", message: "not found" };
function client(
  lens: { code?: string; message: string },
  heals = Infinity,
  shared: { data: unknown; error: { code?: string; message: string } | null } = {
    data: null,
    error: missing,
  },
  calls: string[] = [],
) {
  let lensCalls = 0;
  const rpc = (name: string) => {
    calls.push(name);
    const res =
      name === "lens_daily_totals"
        ? ++lensCalls > heals
          ? { data: lensRows, error: null }
          : { data: null, error: lens }
        : name === "daily_totals_shared"
          ? { data: stored, error: null }
          : name === "lens_daily_totals_shared"
            ? shared
            : { data: null, error: { message: `unexpected ${name}` } };
    return {
      ...Promise.resolve(res),
      then: (f: (r: typeof res) => unknown) => Promise.resolve(res).then(f),
      range: () => Promise.resolve(res),
    };
  };
  return { schema: () => ({ rpc }) } as unknown as SupabaseClient;
}

describe("lens totals fallback", () => {
  it("a fallback leaves this instance's memo: the next request asks lens_daily_totals again", async () => {
    clearSharedCache();
    const db = client({ message: "canceling statement due to statement timeout" }, 1);
    const at = (onFallback: () => void) =>
      supabaseTrackingSource(db, "ws", new Date(), sharedMemo("ws", "7", "2026-10-30"), onFallback);
    let told = 0;
    expect((await at(() => told++).lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(
      5,
    );
    expect(told).toBe(1);
    // The same instance, version and day: the lens answer, not the stored totals again.
    expect((await at(() => told++).lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(
      7,
    );
    expect(told).toBe(1);
    // And a lens answer is kept.
    expect((await at(() => told++).lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(
      7,
    );
  });

  it("a database that gave up answers stored totals and says so", async () => {
    let told = 0;
    const s = supabaseTrackingSource(
      client({ message: "canceling statement due to statement timeout" }),
      "ws",
      new Date(),
      undefined,
      () => told++,
    );
    expect((await s.lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(5);
    expect(told).toBe(1);
  });

  it("shared lens totals answer for every instance", async () => {
    let told = 0;
    const calls: string[] = [];
    const s = supabaseTrackingSource(
      client(missing, Infinity, { data: lensRows, error: null }, calls),
      "ws",
      new Date(),
      undefined,
      () => told++,
    );
    expect((await s.lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(7);
    expect(told).toBe(0);
    expect(calls).toEqual(["lens_daily_totals_shared"]);
  });

  it("shared lens totals that give up fall back at once, without computing the lens again", async () => {
    let told = 0;
    const calls: string[] = [];
    const s = supabaseTrackingSource(
      client(
        missing,
        Infinity,
        { data: null, error: { message: "canceling statement due to statement timeout" } },
        calls,
      ),
      "ws",
      new Date(),
      undefined,
      () => told++,
    );
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect((await s.lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(5);
    } finally {
      console.warn = warn;
    }
    expect(told).toBe(1);
    expect(calls).not.toContain("lens_daily_totals");
  });

  it("a lens function not in the database yet is no fallback", async () => {
    let told = 0;
    const s = supabaseTrackingSource(
      client({ code: "PGRST202", message: "not found" }),
      "ws",
      new Date(),
      undefined,
      () => told++,
    );
    expect((await s.lensTotals!(["v1"], "2026-10-28", "2026-10-29"))[0].views).toBe(5);
    expect(told).toBe(0);
  });
});
