// CSV has one home: only src/lib/csv.ts builds CSV text or saves it
// as a file, so every export gets the same quoting and the formula guard, and
// the bonus ledger's bytes stay pinned by payouts/ledger-golden.test.ts. A new
// export that hand-rolls its own writer fails here; route it through toCsv and
// download instead.

/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

const REPO = path.resolve(__dirname, "../..");
const HOME = "src/lib/csv.ts";
const ROOTS = ["src", "supabase/functions", "scripts"];
const EXTS = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;

/** What only the CSV module may write. Each rule names what it found. */
const RULES: { name: string; test: (line: string) => boolean }[] = [
  {
    // A file picker's accept= list reads CSV; it builds nothing.
    name: "a text/csv Blob or type",
    test: (l) => /text\/csv/.test(l) && !/accept=/.test(l),
  },
  {
    name: 'a hand-written quote escape (" to "")',
    test: (l) =>
      /\.replace\(\s*\/"\/g\s*,\s*(["'`])""\1\s*\)/.test(l) ||
      /\.replaceAll\(\s*(?:\/"\/g|(["'`])"\1)\s*,\s*(["'`])""\2\s*\)/.test(l),
  },
  {
    name: "a header row joined with commas",
    test: (l) => /\b\w*(?:head|header|headers|columns)\w*\s*\.join\(\s*(["'`]),\1\s*\)/i.test(l),
  },
  {
    name: "a row of cells mapped through an escaper and joined with commas",
    test: (l) =>
      /\.map\(\s*(?:cell|esc\w*|quote\w*|csv\w*)\s*\)\s*\.join\(\s*(["'`]),\1\s*\)/i.test(l),
  },
  {
    name: "cells joined with commas, then lines joined with newlines",
    test: (l) =>
      /\.join\(\s*(["'`]),\1\s*\)[\s)\]]*(?:\.join\(\s*(["'`])(?:\\r)?\\n\2|\+\s*(["'`])(?:\\r)?\\n\3)/.test(
        l,
      ),
  },
  {
    name: "a CSV header written as one string",
    test: (l) => /["'`]([A-Z][A-Za-z0-9_ ()]*,)+[A-Z][A-Za-z0-9_ ()]*["'`]/.test(l),
  },
];

function files(dir: string): string[] {
  const abs = path.join(REPO, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).flatMap((name) => {
    const rel = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) return [];
    if (statSync(path.join(REPO, rel)).isDirectory()) return files(rel);
    return EXTS.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [rel] : [];
  });
}

/** Writes or downloads a file whose name ends in .csv. */
const WRITES_CSV =
  /(?:writeFileSync|appendFileSync|writeFile|download\w*)\s*\([^;]*?\.csv\b|\bdownload\s*[:=]\s*[^;,]*?\.csv\b/;
/** Imports the CSV module, by alias or by a relative path from scripts. */
const USES_HOME = /from\s+["'](?:@\/lib\/csv|(?:\.\.\/)+(?:src\/)?lib\/csv)["']/;

function offenders(rel: string, text: string): string[] {
  const flat = text.replace(/\n\s*/g, " ");
  if (WRITES_CSV.test(flat) && !USES_HOME.test(text))
    return [`${rel} writes a .csv file without importing src/lib/csv.ts`];
  // A chained call that prettier broke over lines (`.map(cell)` / `.join(",")`)
  // is read as one line, so line numbers after it can run a little early.
  return text
    .replace(/\n\s*\./g, ".")
    .split("\n")
    .flatMap((line, i) =>
      RULES.filter((r) => r.test(line)).map((r) => `${rel}:${i + 1} ${r.name}: ${line.trim()}`),
    );
}

describe("CSV has one home", () => {
  it(`no module outside ${HOME} builds CSV text or a CSV download`, () => {
    const found = ROOTS.flatMap(files)
      .filter((rel) => rel !== HOME)
      .flatMap((rel) => offenders(rel, readFileSync(path.join(REPO, rel), "utf8")));
    expect(found).toEqual([]);
  });

  it("the CSV module itself is what the rules see", () => {
    const own = offenders(HOME, readFileSync(path.join(REPO, HOME), "utf8"));
    expect(own.length).toBeGreaterThan(0);
  });

  // Each line is from a writer this goal replaced, as it was written.
  it.each([
    `const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });`,
    `  return /[",\n]/.test(s) ? \`"\${s.replace(/"/g, '""')}"\` : s;`,
    `    const csv = [headers.join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");`,
    `    head.join(","),`,
    `  const lines = [CSV_COLUMNS.join(",")];`,
    `      ]\n        .map(cell)\n        .join(","),`,
    `            tab === "byDay" ? "Date,Views,Likes,Comments,Shares,Saves" : "Date,Videos Uploaded",`,
    `const csv = [cols.join(","), ...rows.map((r) => r.join(","))].join("\\n");`,
    `out.push(r.map((c) => c ?? "").join(",") + "\\n");`,
    `const q = (s: string) => \`"\${s.replaceAll('"', '""')}"\`;`,
    `writeFileSync(join(out, "pairs.csv"), lines.join("\\n"));`,
    `const a = Object.assign(document.createElement("a"), { href, download: \`\${user}-metrics.csv\` });`,
  ])("catches %s", (line) => {
    expect(offenders("x.ts", line)).not.toEqual([]);
  });

  it("leaves a file picker and a query's field list alone", () => {
    expect(offenders("x.tsx", `accept=".csv,text/csv,text/plain"`)).toEqual([]);
    expect(offenders("x.ts", `const F = "id,timestamp,shortcode,permalink";`)).toEqual([]);
    expect(offenders("x.ts", `q.set(k, v.join(","));`)).toEqual([]);
    expect(offenders("x.ts", `readFileSync(join(dive, "imported-videos.csv"), "utf8")`)).toEqual(
      [],
    );
    expect(
      offenders(
        "x.ts",
        `import { toCsv } from "../../../src/lib/csv";\nwriteFileSync(join(out, "pairs.csv"), toCsv(rows, cols, g));`,
      ),
    ).toEqual([]);
  });
});
