// @vitest-environment node
// The bootstrap reuses only a workspace its own owner created: a signed-in
// user can create workspaces too, so a same-named one made by someone else is
// never adopted.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeClient, createFakeState, type Op } from "../src/test/fake-supabase";
import { bootstrap } from "./bootstrap";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function fakeProject(workspaces: Array<{ id: string; name: string; created_by: string }>) {
  const state = createFakeState();
  const rows = [...workspaces];
  const members: Array<Record<string, unknown>> = [];
  state.resolve = (op: Op) => {
    if (op.table === "workspaces" && op.action === "select")
      return {
        data: rows
          .filter((r) =>
            op.filters.every(
              (f) => f.kind !== "eq" || r[f.column as keyof typeof r] === (f.value as string),
            ),
          )
          .map((r) => ({ id: r.id })),
      };
    if (op.table === "workspaces" && op.action === "insert") {
      const row = {
        id: `ws-${rows.length + 1}`,
        ...(op.payload as { name: string; created_by: string }),
      };
      rows.push(row);
      return { data: { id: row.id } };
    }
    if (op.table === "workspace_members") {
      members.push(op.payload as Record<string, unknown>);
      return { data: null };
    }
    return undefined;
  };
  const client = {
    ...createFakeClient(state),
    auth: {
      admin: {
        listUsers: async () => ({
          data: { users: [{ id: OWNER, email: "owner@example.test" }] },
          error: null,
        }),
      },
    },
  } as unknown as SupabaseClient;
  return { client, rows, members };
}

describe("bootstrap's workspace", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not adopt a workspace of the same name that another user created", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const p = fakeProject([{ id: "theirs", name: "Team", created_by: OTHER }]);

    const ids = await bootstrap(p.client, { email: "owner@example.test", workspace: "Team" });

    expect(ids.workspaceId).not.toBe("theirs");
    expect(p.rows.find((r) => r.id === ids.workspaceId)).toMatchObject({
      name: "Team",
      created_by: OWNER,
    });
    expect(p.members).toEqual([{ workspace_id: ids.workspaceId, user_id: OWNER, role: "owner" }]);
  });

  it("reuses the workspace its owner created, on any later run", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const p = fakeProject([
      { id: "theirs", name: "Team", created_by: OTHER },
      { id: "mine", name: "Team", created_by: OWNER },
    ]);

    const ids = await bootstrap(p.client, { email: "owner@example.test", workspace: "Team" });

    expect(ids.workspaceId).toBe("mine");
    expect(p.rows).toHaveLength(2);
  });
});
