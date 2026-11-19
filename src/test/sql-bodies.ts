// The SQL-copy tests' parser: the body of the newest
// migration that (re)defines a tracking function, so a test can hold a rule's
// SQL copy against its TypeScript home.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Migration {
  name: string;
  sql: string;
}

export const MIGRATIONS_DIR = join(__dirname, "../../supabase/migrations");

export function readMigrations(dir = MIGRATIONS_DIR): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }));
}

/** The body of `tracking.<fn>` in the newest migration that defines it. */
export function newestBody(files: readonly Migration[], fn: string): string {
  // Any form that defines it: or replace or not, quoted names or not.
  const head = new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?function\\s+"?tracking"?\\."?${fn}"?\\s*\\(`,
    "gi",
  );
  const last = [...files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((f) => new RegExp(head.source, "i").test(f.sql))
    .pop();
  if (!last) throw new Error(`no migration defines tracking.${fn}`);
  const from = [...last.sql.matchAll(head)].pop()!.index!;
  // The body sits between a matching pair of dollar tags ($$ or $tag$).
  const open = /\$(\w*)\$/.exec(last.sql.slice(from));
  if (!open) throw new Error(`tracking.${fn}: no dollar-quoted body`);
  const start = from + open.index + open[0].length;
  const end = last.sql.indexOf(open[0], start);
  if (end < 0) throw new Error(`tracking.${fn}: unterminated body`);
  return last.sql.slice(start, end);
}
