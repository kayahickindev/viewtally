// A page that was answered stale asks again until the new numbers land.
import { afterEach, describe, expect, it, vi } from "vitest";
import { STALE_REFRESH_MAX_MS, staleRefresher } from "./stale-refresh";

afterEach(() => vi.useRealTimers());

describe("staleRefresher", () => {
  it("refetches once a few seconds after stale answers, however many came", () => {
    vi.useFakeTimers();
    const refetch = vi.fn();
    const r = staleRefresher(refetch);
    for (let i = 0; i < 9; i++) r.stale();
    vi.advanceTimersByTime(1_999);
    expect(refetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("backs off while answers stay stale, and stops after its limit", () => {
    vi.useFakeTimers();
    const refetch = vi.fn();
    const r = staleRefresher(refetch);
    const at: number[] = [];
    const start = Date.now();
    refetch.mockImplementation(() => {
      at.push(Date.now() - start);
      r.stale(); // the refetch was answered stale again
    });
    r.stale();
    vi.advanceTimersByTime(STALE_REFRESH_MAX_MS + 60_000);
    expect(at.slice(0, 4)).toEqual([2_000, 5_000, 10_000, 18_000]);
    expect(Math.max(...at)).toBeLessThanOrEqual(STALE_REFRESH_MAX_MS + 20_000);
    const n = refetch.mock.calls.length;
    vi.advanceTimersByTime(600_000);
    expect(refetch).toHaveBeenCalledTimes(n);
  });

  it("a page half revalidated keeps backing off; a stale answer after 30 s quiet starts over", () => {
    vi.useFakeTimers();
    const refetch = vi.fn();
    const r = staleRefresher(refetch);
    const at: number[] = [];
    const start = Date.now();
    let waves = 0;
    refetch.mockImplementation(() => {
      at.push(Date.now() - start);
      // Each wave: one query fresh, another still stale, for the first 4 waves.
      if (++waves <= 4) r.stale();
    });
    r.stale();
    vi.advanceTimersByTime(60_000);
    expect(at).toEqual([2_000, 5_000, 10_000, 18_000, 31_000]);
    // 190 s after the first series began, a new version's stale answer is never dropped.
    vi.advanceTimersByTime(130_000);
    r.stale();
    vi.advanceTimersByTime(2_000);
    expect(refetch).toHaveBeenCalledTimes(6);
  });

  it("a stale answer long after the last series starts a new one", () => {
    vi.useFakeTimers();
    const refetch = vi.fn();
    const r = staleRefresher(refetch);
    r.stale();
    vi.advanceTimersByTime(2_000);
    vi.advanceTimersByTime(STALE_REFRESH_MAX_MS * 2);
    r.stale();
    vi.advanceTimersByTime(2_000);
    expect(refetch).toHaveBeenCalledTimes(2);
  });
});
