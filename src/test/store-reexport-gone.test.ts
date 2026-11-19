// The store split has finished: each name lives in the module
// that owns it (supabase-collector-store, run-planning, health, alerts), and the
// old re-export is gone. Nothing may import it or bring the file back.

/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

const REPO = path.resolve(__dirname, "../..");
const ROOTS = ["src", "scripts"];
const SELF = "src/test/store-reexport-gone.test.ts";
const EXTS = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;

/** A quoted module path ending in supabase-store, however it is imported. */
const NAMES_THE_OLD_STORE = /["'`](?:[^"'`\n]*\/)?supabase-store(?:\.[cm]?[jt]sx?)?["'`]/;

function files(dir: string): string[] {
  return readdirSync(path.join(REPO, dir)).flatMap((name) => {
    const rel = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) return [];
    if (statSync(path.join(REPO, rel)).isDirectory()) return files(rel);
    return EXTS.test(name) ? [rel] : [];
  });
}

describe("the supabase-store re-export is gone", () => {
  it("no file under src/ or scripts/ imports it", () => {
    const found = ROOTS.flatMap(files)
      .filter((rel) => rel !== SELF)
      .filter((rel) => NAMES_THE_OLD_STORE.test(readFileSync(path.join(REPO, rel), "utf8")));
    expect(found).toEqual([]);
  });

  it("the file itself did not come back", () => {
    expect(existsSync(path.join(REPO, "src/lib/tracking/supabase-store.ts"))).toBe(false);
  });

  it.each([
    `} from "../../src/lib/tracking/supabase-store";`,
    `import { keepKnown } from './supabase-store';`,
    `export * from "./supabase-store.ts";`,
    `const m = await import("@/lib/tracking/supabase-store");`,
    `vi.mock("./supabase-store", () => ({}));`,
    `import "./supabase-store.js";`,
  ])("catches %s", (line) => {
    expect(NAMES_THE_OLD_STORE.test(line)).toBe(true);
  });

  it("leaves the modules it split into and a mention in prose alone", () => {
    expect(NAMES_THE_OLD_STORE.test(`from "./supabase-collector-store";`)).toBe(false);
    expect(NAMES_THE_OLD_STORE.test(`from "./supabase-store-helpers";`)).toBe(false);
    expect(NAMES_THE_OLD_STORE.test(`// the loop copies it replaced (supabase-store's`)).toBe(
      false,
    );
  });
});
