// @vitest-environment node
// Scripts find their workspace from WORKSPACE_ID, or the oldest one there is.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceId } from "./workspace";

type Row = { id: string; name: string; created_at: string };

/** A client whose workspaces table holds `rows`; records the filters it was asked for. */
function fakeClient(rows: Row[], error: string | null = null) {
  const calls: string[] = [];
  const client = {
    from(table: string) {
      calls.push(`from ${table}`);
      let out = rows;
      const chain = {
        select: () => chain,
        eq: (col: keyof Row, value: string) => {
          calls.push(`eq ${col} ${value}`);
          out = out.filter((r) => r[col] === value);
          return chain;
        },
        order: (col: keyof Row) => {
          calls.push(`order ${col}`);
          out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0));
          return chain;
        },
        limit: (n: number) => {
          out = out.slice(0, n);
          return chain;
        },
        then: (resolve: (v: unknown) => void) =>
          resolve(error ? { data: null, error: { message: error } } : { data: out, error: null }),
      };
      return chain;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const A = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Alpha",
  created_at: "2026-01-01T00:00:00Z",
};
const B = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Beta",
  created_at: "2026-02-01T00:00:00Z",
};

describe("resolveWorkspaceId", () => {
  it("takes WORKSPACE_ID when it names a workspace", async () => {
    const { client, calls } = fakeClient([A, B]);
    expect(await resolveWorkspaceId(client, { WORKSPACE_ID: B.id })).toBe(B.id);
    expect(calls).toContain(`eq id ${B.id}`);
  });

  it("refuses a WORKSPACE_ID that does not exist", async () => {
    const { client } = fakeClient([A]);
    await expect(resolveWorkspaceId(client, { WORKSPACE_ID: B.id })).rejects.toThrow(
      /no such workspace/,
    );
  });

  it("uses the only workspace when WORKSPACE_ID is unset or blank, with no warning", async () => {
    const warned: string[] = [];
    const warn = (l: string) => warned.push(l);
    expect(await resolveWorkspaceId(fakeClient([A]).client, {}, warn)).toBe(A.id);
    expect(await resolveWorkspaceId(fakeClient([A]).client, { WORKSPACE_ID: " " }, warn)).toBe(
      A.id,
    );
    expect(warned).toEqual([]);
  });

  it("uses the oldest of several workspaces and warns once, naming it", async () => {
    const warned: string[] = [];
    const { client, calls } = fakeClient([B, A]);
    expect(await resolveWorkspaceId(client, {}, (l) => warned.push(l))).toBe(A.id);
    expect(calls).toEqual(["from workspaces", "order created_at", "order id"]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(`"Alpha" (${A.id})`);
    expect(warned[0]).toContain("Set WORKSPACE_ID");
  });

  it("breaks a created_at tie by id", async () => {
    const twin = { ...B, created_at: A.created_at };
    expect(await resolveWorkspaceId(fakeClient([twin, A]).client, {}, () => {})).toBe(A.id);
  });

  it("points at the bootstrap when there is none", async () => {
    await expect(resolveWorkspaceId(fakeClient([]).client, {})).rejects.toThrow(/bootstrap/);
  });

  it("passes a lookup error through", async () => {
    await expect(resolveWorkspaceId(fakeClient([], "boom").client, {})).rejects.toThrow(/boom/);
  });
});
