// The one string addDays. Run the suite under TZ=America/New_York and
// TZ=UTC; a day here is a UTC day, so the machine's zone must not matter.
import { describe, expect, it } from "vitest";
import { addDays } from "./day-math";

// The two forms it replaced: setUTCDate and millisecond arithmetic.
const setUtcDate = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const msForm = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe("addDays", () => {
  it("steps across both 2026 US DST changes to the next calendar day", () => {
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    expect(addDays("2026-03-09", -1)).toBe("2026-03-08");
    expect(addDays("2026-11-02", -1)).toBe("2026-11-01");
  });

  it("crosses month, year and leap-day ends", () => {
    expect(addDays("2026-09-20", 30)).toBe("2026-10-20");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-11-01", 0)).toBe("2026-11-01");
  });

  it("matches every copy it replaced on every day of 2025 to 2028", () => {
    let day = "2025-01-01";
    let checked = 0;
    while (day < "2029-01-01") {
      for (const n of [-400, -31, -30, -7, -1, 0, 1, 7, 30, 31, 400]) {
        const want = setUtcDate(day, n);
        expect(addDays(day, n)).toBe(want);
        expect(msForm(day, n)).toBe(want);
      }
      checked++;
      day = setUtcDate(day, 1);
    }
    expect(checked).toBe(1461);
  });

  it("throws on a malformed day, as every copy did", () => {
    expect(() => addDays("2026-13-01", 1)).toThrow(RangeError);
    expect(() => setUtcDate("2026-13-01", 1)).toThrow(RangeError);
  });
});
