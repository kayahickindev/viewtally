/// <reference types="vitest/globals" />
/* global describe, it, expect */
// Only the active-account cap is a 409; any other check
// violation on insert is a server error.
import type { SupabaseClient } from "@supabase/supabase-js";
import { trackAccounts, WriteError } from "./accounts-write.server";

/** A client whose account list is empty and whose insert fails with `error`. */
function failingInsert(error: { code: string; message: string; hint: string | null }) {
  const page = { data: [], error: null };
  const list = {
    eq: () => list,
    order: () => list,
    range: async () => page,
  };
  const table = {
    select: () => list,
    insert: () => ({ select: async () => ({ data: null, error }) }),
  };
  return { schema: () => ({ from: () => table }) } as unknown as SupabaseClient;
}

describe("trackAccounts write errors", () => {
  it("maps the cap trigger's error to a 409", async () => {
    const err = await trackAccounts(
      failingInsert({
        code: "23514",
        message: "this workspace already has 50 active instagram accounts",
        hint: "active_account_cap",
      }),
      "ws",
      ["https://www.instagram.com/someone"],
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteError);
    expect((err as WriteError).status).toBe(409);
  });

  it("leaves any other check violation a server error", async () => {
    const err = await trackAccounts(
      failingInsert({
        code: "23514",
        message: 'new row violates check constraint "creator_accounts_handle_check"',
        hint: null,
      }),
      "ws",
      ["https://www.instagram.com/someone"],
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(WriteError);
  });
});

// An account the import paused at the cap can be woken by Track
// Accounts within the cap; one a person paused stays paused.
type Row = {
  id: string;
  platform: string;
  handle: string;
  status: string;
  external_id: string | null;
  paused_reason?: string | null;
};

function withAccounts(rows: Row[], updateMatches = true) {
  const updates: { values: Record<string, unknown>; filters: [string, unknown][] }[] = [];
  const list = {
    eq: () => list,
    order: () => list,
    range: async () => ({ data: rows, error: null }),
  };
  const table = {
    select: () => list,
    update: (values: Record<string, unknown>) => {
      const u = { values, filters: [] as [string, unknown][] };
      updates.push(u);
      const chain = {
        eq: (k: string, v: unknown) => {
          u.filters.push([k, v]);
          return chain;
        },
        select: async () => ({ data: updateMatches ? [{ id: "x" }] : [], error: null }),
        then: (ok: (v: unknown) => unknown) => ok({ data: null, error: null }),
      };
      return chain;
    },
    insert: () => ({ select: async () => ({ data: [], error: null }) }),
  };
  const client = { schema: () => ({ from: () => table }) } as unknown as SupabaseClient;
  return { client, updates };
}

const acct = (over: Partial<Row>): Row => ({
  id: "a-1",
  platform: "instagram",
  handle: "someone",
  status: "paused",
  external_id: null,
  paused_reason: null,
  ...over,
});

describe("trackAccounts paused accounts", () => {
  const link = ["https://www.instagram.com/someone"];

  it("reactivates an account the import paused at the cap", async () => {
    const { client, updates } = withAccounts([acct({ paused_reason: "cap" })]);
    const [r] = await trackAccounts(client, "ws", link);
    expect(r.status).toBe("reactivated");
    expect(updates[0].values).toMatchObject({ status: "active", paused_reason: null });
    expect(updates[0].filters).toContainEqual(["status", "paused"]);
    expect(updates[0].filters).toContainEqual(["paused_reason", "cap"]);
  });

  it("does not report reactivated when no row changed (a person paused it meanwhile)", async () => {
    const { client } = withAccounts([acct({ paused_reason: "cap" })], false);
    const [r] = await trackAccounts(client, "ws", link);
    expect(r.status).toBe("paused");
    expect(r.reason).toBe("Paused by a person; it stays paused");
  });

  it("keeps an account a person paused paused, and says so", async () => {
    const { client, updates } = withAccounts([acct({ paused_reason: null })]);
    const [r] = await trackAccounts(client, "ws", link);
    expect(r.status).toBe("paused");
    expect(r.reason).toBe("Paused by a person; it stays paused");
    expect(updates).toHaveLength(0);
  });

  it("leaves a cap-paused account paused when the workspace is still at the cap, and says so", async () => {
    const active = Array.from({ length: 50 }, (_, i) =>
      acct({ id: `x${i}`, handle: `h${i}`, status: "active" }),
    );
    const { client, updates } = withAccounts([...active, acct({ paused_reason: "cap" })]);
    const [r] = await trackAccounts(client, "ws", link);
    expect(r.status).toBe("skipped");
    expect(r.reason).toContain("50 active Instagram accounts");
    expect(updates).toHaveLength(0);
  });
});
