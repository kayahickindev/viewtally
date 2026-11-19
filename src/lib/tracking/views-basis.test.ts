/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { newestBody, readMigrations } from "../../test/sql-bodies";
import { DEFAULT_VIEWS_BASIS, graphOwned, isUnverified } from "./views-basis";

describe("graphOwned", () => {
  it("is combined with no Facebook profile: the Graph collector verified it", () => {
    expect(graphOwned({ viewsBasis: "combined", crosspostProfileId: null })).toBe(true);
    expect(graphOwned({ viewsBasis: "combined", crosspostProfileId: "100" })).toBe(false);
    expect(graphOwned({ viewsBasis: "unverified", crosspostProfileId: null })).toBe(false);
    expect(graphOwned({ viewsBasis: "instagram_only", crosspostProfileId: null })).toBe(false);
    expect(graphOwned({ viewsBasis: null, crosspostProfileId: null })).toBe(false);
  });
});

describe("a missing basis", () => {
  it("reads as unverified", () => {
    expect(DEFAULT_VIEWS_BASIS).toBe("unverified");
    expect(isUnverified(null)).toBe(true);
    expect(isUnverified(undefined)).toBe(true);
    expect(isUnverified("unverified")).toBe(true);
    expect(isUnverified("combined")).toBe(false);
    expect(isUnverified("instagram_only")).toBe(false);
  });

  // Every SQL function that reads an account's basis, and how many defaults it writes.
  const SQL_COPIES: Array<[string, number]> = [
    ["payout_read_context", 1],
    ["rollup_video_daily", 2],
  ];
  const DEFAULTED = /coalesce\(\s*\w+\.views_basis\s*,\s*'([^']*)'\s*\)/gi;
  /**
   * The defaults a body gives the account's views_basis, and every read of
   * the raw column that a missing basis could change. `= 'combined'` and
   * `= 'instagram_only'` are false for a missing basis whatever its default,
   * so they stand; `= 'unverified'`, `<>`, `is null` or `in` do not.
   */
  const basisReads = (body: string) => ({
    defaults: [...body.matchAll(DEFAULTED)].map((m) => m[1]),
    bare: body
      .replace(DEFAULTED, "")
      .replace(/\ba\.views_basis\s*=\s*'(?:combined|instagram_only)'/gi, "")
      .match(/\ba\.views_basis\b[^,)\n]*/gi),
  });

  it.each(SQL_COPIES)("tracking.%s defaults a missing basis the same way", (fn, n) => {
    const { defaults, bare } = basisReads(newestBody(readMigrations(), fn));
    expect(defaults).toEqual(Array(n).fill(DEFAULT_VIEWS_BASIS));
    expect(bare).toBeNull();
  });

  it("catches a copy that drifts", () => {
    expect(basisReads("select coalesce(a.views_basis, 'combined') from x").defaults).toEqual([
      "combined",
    ]);
    expect(basisReads("select a.views_basis = 'unverified' from x").bare).toEqual([
      "a.views_basis = 'unverified' from x",
    ]);
    expect(basisReads("select a.views_basis = 'combined' from x").bare).toBeNull();
  });
});

// The rollup (rollup_video_daily) writes graph-owned in SQL: combined with no
// Facebook profile; and its complement, combined with one. Each clause, read
// back as a rule, must agree with graphOwned on every basis and profile.
describe("graph-owned in SQL", () => {
  const clauses = (body: string) =>
    [
      ...body.matchAll(
        /\b(\w+)\.views_basis\s*=\s*'(\w+)'\s+and\s+\1\.crosspost_profile_id\s+is\s+(not\s+)?null/gi,
      ),
    ].map((m) => ({ basis: m[2], withProfile: !!m[3] }));
  const cases = (["combined", "instagram_only", "unverified", null] as const).flatMap((b) =>
    [null, "100"].map((p) => ({ viewsBasis: b, crosspostProfileId: p })),
  );
  const agrees = (c: { basis: string; withProfile: boolean }) =>
    cases.every((x) => {
      const sql = x.viewsBasis === c.basis && (x.crosspostProfileId != null) === c.withProfile;
      const ts = c.withProfile ? x.viewsBasis === "combined" && !graphOwned(x) : graphOwned(x);
      return sql === ts;
    });

  it("tracking.rollup_video_daily's clauses agree with graphOwned", () => {
    const found = clauses(newestBody(readMigrations(), "rollup_video_daily"));
    expect(found.map((c) => c.withProfile).sort()).toEqual([false, true, true]);
    for (const c of found) expect(agrees(c)).toBe(true);
  });

  it("catches a clause that drifts", () => {
    const [drifted] = clauses(
      "a.views_basis = 'instagram_only' and a.crosspost_profile_id is null",
    );
    expect(agrees(drifted)).toBe(false);
  });
});
