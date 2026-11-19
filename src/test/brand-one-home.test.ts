// The product name has one home: src/lib/brand.ts. Every user-visible
// mention in the app and the scripts reads BRAND, so in code a rename is a
// one-line change there (brand.ts lists the files outside the code that also
// carry the name). A new string that spells the name out fails here. The match
// is case-sensitive; if the new name is a common word that code uses for other
// things, narrow this check.

/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { BRAND } from "@/lib/brand";

const REPO = path.resolve(__dirname, "../..");
const HOME = "src/lib/brand.ts";
const ROOTS = ["src", "scripts"];
const EXTS = /\.(ts|tsx)$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : files(full);
    return EXTS.test(name) ? [full] : [];
  });
}

/** A line that spells the name in a string or JSX text, not a comment. */
function spellsName(line: string, name: string): boolean {
  const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
  return code.includes(name);
}

describe("the product name", () => {
  it("is spelled out only in src/lib/brand.ts", () => {
    const found: string[] = [];
    for (const root of ROOTS)
      for (const file of files(path.join(REPO, root))) {
        const rel = path.relative(REPO, file);
        if (rel === HOME) continue;
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((line, i) => {
            if (spellsName(line, BRAND.name)) found.push(`${rel}:${i + 1}`);
          });
      }
    expect(found).toEqual([]);
  });
});
