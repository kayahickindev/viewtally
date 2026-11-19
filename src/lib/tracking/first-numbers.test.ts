import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { firstNumbersNote } from "./first-numbers";

describe("the wait the Track toast states", () => {
  it("says seconds only for TikTok, whose first read is free", () => {
    expect(firstNumbersNote(["tiktok", "tiktok"])).toBe("First numbers in about 15 seconds.");
    expect(firstNumbersNote(["instagram"])).toBe(
      "First numbers at the next refresh, within 6 hours.",
    );
    expect(firstNumbersNote(["facebook", "tiktok"])).toContain(
      "TikTok numbers in about 15 seconds",
    );
    expect(firstNumbersNote(["facebook", "tiktok"])).toContain("within 6 hours");
    expect(firstNumbersNote([])).toBe("First numbers arrive with the next refresh.");
  });
});

// Pages imported read-tracked.ts for this one function, which put the
// collector modules (ScrapeCreators, TikTok page parsing) in the browser's graph.
describe("collector modules stay out of the browser", () => {
  const SRC = join(__dirname, "../..");
  const COLLECTOR =
    /from\s+["'](?:@\/lib\/tracking|\.{1,2}(?:\/[\w.-]+)*)\/(read-tracked|scrapecreators|tiktok)["']/;
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory()
        ? files(p)
        : /\.tsx?$/.test(f) && !/\.test\./.test(f)
          ? [p]
          : [];
    });

  it("no component or route imports a collector module", () => {
    const offenders = ["components", "routes"]
      .flatMap((d) => files(join(SRC, d)))
      .filter((f) => COLLECTOR.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  it("first-numbers.ts imports nothing", () => {
    expect(readFileSync(join(__dirname, "first-numbers.ts"), "utf8")).not.toMatch(/^import /m);
  });
});
