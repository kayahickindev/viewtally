import { describe, expect, it } from "vitest";
import { axisCompact } from "../AccountDetailPane";

describe("axisCompact", () => {
  it("keeps neighbouring ticks distinct where one decimal would repeat them", () => {
    const ticks = [1_300_000, 1_350_000, 1_400_000, 1_450_000].map(axisCompact);
    expect(ticks).toEqual(["1.3M", "1.35M", "1.4M", "1.45M"]);
    expect(new Set(ticks).size).toBe(ticks.length);
  });

  it("drops trailing zeros and keeps K and plain counts", () => {
    expect(axisCompact(8_300_000)).toBe("8.3M");
    expect(axisCompact(12_500)).toBe("12.5K");
    expect(axisCompact(940)).toBe("940");
    expect(axisCompact(0)).toBe("0");
  });
});
