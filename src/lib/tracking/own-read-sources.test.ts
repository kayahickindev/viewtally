import { describe, expect, it } from "vitest";
import { newestBody, readMigrations, type Migration } from "../../test/sql-bodies";
import { OWN_READ_SOURCES } from "./own-read-sources";

// Every SQL function that keeps its own copy of the list.
const SQL_COPIES = ["video_own_reads", "own_read_source", "videos_without_own_read"];

/** The quoted list in the newest migration that (re)defines `fn`. */
function sqlSourceList(files: Migration[], fn: string): string[] {
  const body = newestBody(files, fn);
  const lists = [...body.matchAll(/\bin\s*\(\s*('[^)]*')\s*\)/gi)].map((m) =>
    [...m[1].matchAll(/'([^']*)'/g)].map((q) => q[1]),
  );
  if (lists.length !== 1)
    throw new Error(`tracking.${fn}: expected one source list, found ${lists.length}`);
  return lists[0];
}

const migrations = readMigrations();

describe("own read sources", () => {
  it.each(SQL_COPIES)("tracking.%s reads the same sources as OWN_READ_SOURCES", (fn) => {
    expect([...sqlSourceList(migrations, fn)].sort()).toEqual([...OWN_READ_SOURCES].sort());
  });

  it("follows the newest migration that redefines a function", () => {
    const def = (list: string) =>
      `create or replace function tracking.own_read_source(p text) returns boolean language sql as $$ select p in (${list}) $$;`;
    const files = [
      { name: "20260101_a.sql", sql: def("'public', 'ig_graph'") },
      { name: "20260201_b.sql", sql: def("'public'") },
    ];
    expect(sqlSourceList(files, "own_read_source")).toEqual(["public"]);
    // A plain `create function` with quoted names and a named dollar tag counts too.
    files.push({
      name: "20260301_c.sql",
      sql: `create function "tracking"."own_read_source"(p text) returns boolean language sql as $f$ select p in ('ig_graph') $f$;\nselect $$ x in ('a') $$;`,
    });
    expect(sqlSourceList(files, "own_read_source")).toEqual(["ig_graph"]);
    expect([...sqlSourceList(files, "own_read_source")].sort()).not.toEqual(
      [...OWN_READ_SOURCES].sort(),
    );
  });
});
