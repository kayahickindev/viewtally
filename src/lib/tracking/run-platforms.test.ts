/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { creditBudget, runPlatforms } from "./run-platforms";

describe("runPlatforms", () => {
  it("keeps going after a platform whose setup check throws (yt-dlp version)", async () => {
    const ran: string[] = [];
    const lines: string[] = [];
    const result = await runPlatforms(
      [
        {
          platform: "tiktok",
          run: async () => {
            throw new Error(
              "yt-dlp 2026.11.01 found, 2026.10.26 pinned; install it as the README says",
            );
          },
        },
        { platform: "instagram", run: async () => void ran.push("instagram") },
        { platform: "facebook", run: async () => void ran.push("facebook") },
      ],
      [async () => void ran.push("rollup")],
      (l) => lines.push(l),
    );
    expect(ran).toEqual(["instagram", "facebook", "rollup"]);
    expect(result.failed).toEqual(["tiktok"]);
    expect(lines).toEqual([
      "tiktok failed: yt-dlp 2026.11.01 found, 2026.10.26 pinned; install it as the README says",
    ]);
  });
});

describe("creditBudget", () => {
  it("caps each platform at what the last 24 hours left, and logs an ERROR when the budget stops it", () => {
    const lines: string[] = [];
    const budget = creditBudget(700, (l) => lines.push(l));
    const ig = budget.cap(1500);
    expect(ig).toBe(700);
    budget.spend("instagram", 700, ig, 1500);
    expect(lines).toEqual([
      "ERROR daily credit budget reached during instagram: paid reads stopped, 0 credits left for the last 24 hours",
    ]);
    expect(budget.cap(800)).toBe(0);
  });

  it("stays quiet when a platform's own cap, not the budget, is the limit", () => {
    const lines: string[] = [];
    const budget = creditBudget(2000, (l) => lines.push(l));
    const fb = budget.cap(800);
    expect(fb).toBe(800);
    budget.spend("facebook", 800, fb, 800);
    expect(lines).toEqual([]);
    expect(budget.left()).toBe(1200);
  });

  it("never gives a negative cap after an overrun", () => {
    const budget = creditBudget(-50, () => {});
    expect(budget.cap(200)).toBe(0);
  });
});

describe("runPlatforms told to stop", () => {
  it("starts no platform and no later step once stopped", async () => {
    const ran: string[] = [];
    let stopped = false;
    const { failed } = await runPlatforms(
      [
        {
          platform: "tiktok",
          run: async () => {
            ran.push("tiktok");
            stopped = true;
          },
        },
        { platform: "instagram", run: async () => void ran.push("instagram") },
      ],
      [async () => void ran.push("rollup")],
      () => {},
      { stopped: () => stopped },
    );
    expect(ran).toEqual(["tiktok"]);
    expect(failed).toEqual([]);
  });

  it("names each platform before it starts", async () => {
    const steps: string[] = [];
    await runPlatforms(
      [
        { platform: "tiktok", run: async () => void steps.push("ran tiktok") },
        { platform: "facebook", run: async () => void steps.push("ran facebook") },
      ],
      [],
      () => {},
      { onStep: (s) => steps.push(s) },
    );
    expect(steps).toEqual(["tiktok", "ran tiktok", "facebook", "ran facebook"]);
  });
});
