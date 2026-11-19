// The one chunks matches the loop copies it replaced (supabase-store's
// fixed 500 and supabase-import-store's size = 500 default).
import { describe, expect, it } from "vitest";
import { chunks } from "./chunks";

const loop = <T>(rows: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
};

describe("chunks", () => {
  it("splits in order with a short last slice", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([], 500)).toEqual([]);
  });

  it("matches the loop form for every length and size used", () => {
    for (const size of [1, 100, 200, 500, 1000])
      for (const len of [0, 1, size - 1, size, size + 1, 3 * size, 3 * size + 7]) {
        const xs = Array.from({ length: Math.max(0, len) }, (_, i) => i);
        expect(chunks(xs, size)).toEqual(loop(xs, size));
      }
  });
});
