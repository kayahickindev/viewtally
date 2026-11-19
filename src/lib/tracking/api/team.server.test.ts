import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const adminRpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: adminRpc, auth: { admin: {} } },
}));
vi.mock("@/lib/api-auth.server", () => ({ authenticateAndScope: vi.fn(), jsonError: vi.fn() }));

import { authenticateAndScope } from "@/lib/api-auth.server";
import {
  changeRole,
  inviteMember,
  listTeam,
  removeMember,
  teamHandler,
  type AuthAdmin,
} from "./team.server";
import type { TeamRole } from "./team.types";

type Row = { workspace_id: string; user_id: string; role: TeamRole; created_at: string };

// A workspace_members table with the guard trigger's last-owner rule.
function fakeClient(rows: Row[], createdBy = "u-owner") {
  let table = "workspace_members";
  const filters: Record<string, string> = {};
  let op: "select" | "insert" | "update" | "delete" = "select";
  let patch: Partial<Row> = {};
  const match = () =>
    rows.filter((r) => Object.entries(filters).every(([k, v]) => String(r[k as keyof Row]) === v));
  const run = () => {
    if (op === "update" || op === "delete") {
      const hit = match();
      for (const r of hit) {
        const lastOwner =
          r.role === "owner" &&
          (op === "delete" || patch.role === "member") &&
          !rows.some((o) => o !== r && o.role === "owner");
        if (lastOwner) return { data: null, error: { code: "23514", message: "last owner" } };
      }
      if (op === "update") hit.forEach((r) => Object.assign(r, patch));
      else hit.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return { data: hit.map((r) => ({ user_id: r.user_id })), error: null };
    }
    return { data: match(), error: null };
  };
  const q: any = {
    select: () => q,
    eq: (k: string, v: string) => ((filters[k] = v), q),
    order: () => q,
    maybeSingle: async () => ({
      data: table === "workspaces" ? { created_by: createdBy } : (match()[0] ?? null),
      error: null,
    }),
    insert: async (row: Omit<Row, "created_at">) => {
      if (rows.some((r) => r.user_id === row.user_id))
        return { error: { code: "23505", message: "dup" } };
      rows.push({ ...row, created_at: "2026-10-30T00:00:00Z" });
      return { error: null };
    },
    update: (p: Partial<Row>) => ((op = "update"), (patch = p), q),
    delete: () => ((op = "delete"), q),
    then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
  };
  return {
    from: (t: string) => (
      (table = t),
      (op = "select"),
      Object.keys(filters).forEach((k) => delete filters[k]),
      q
    ),
  } as unknown as SupabaseClient;
}

const WS = "ws1";
const row = (user_id: string, role: Row["role"]): Row => ({
  workspace_id: WS,
  user_id,
  role,
  created_at: "2026-10-01T00:00:00Z",
});

function fakeAdmin(existing: Record<string, string> = {}) {
  const invite = vi.fn(async (email: string) =>
    existing[email]
      ? {
          data: { user: null },
          error: {
            message: "A user with this email address has already been registered",
            status: 422,
          },
        }
      : { data: { user: { id: `new-${email}` } }, error: null },
  );
  const signIn = vi.fn(async (_email: string, _redirectTo?: string) => ({ error: null }));
  const admin: AuthAdmin = {
    getUserById: async (id) => ({
      data: {
        user: {
          id,
          email: `${id}@x.com`,
          last_sign_in_at: id === "u-invited" ? null : "2026-10-02",
        },
      },
      error: null,
    }),
    inviteUserByEmail: invite,
    sendSignInLink: signIn,
    listUsers: async () => ({
      data: { users: Object.entries(existing).map(([email, id]) => ({ id, email })) },
      error: null,
    }),
  };
  return { admin, invite, signIn };
}

// Invites are limited to a workspace a platform operator created (PLATFORM_OPERATOR_USER_IDS).
beforeEach(() => {
  process.env.PLATFORM_OPERATOR_USER_IDS = "u-owner";
});
afterEach(() => {
  delete process.env.PLATFORM_OPERATOR_USER_IDS;
});

describe("team", () => {
  it("lists members with email, role and invite status, and says who may manage", async () => {
    const rows = [row("u-owner", "owner"), row("u-invited", "member")];
    const t = await listTeam(fakeClient(rows), fakeAdmin().admin, WS, "u-invited");
    expect(t.members.map((m) => [m.email, m.role, m.status])).toEqual([
      ["u-owner@x.com", "owner", "active"],
      ["u-invited@x.com", "member", "invited"],
    ]);
    expect(t.me).toEqual({ userId: "u-invited", canManage: false, canInvite: false });
    expect((await listTeam(fakeClient(rows), fakeAdmin().admin, WS, "u-owner")).me.canManage).toBe(
      true,
    );
  });

  it("refuses every write from a member, before any invite goes out", async () => {
    const rows = [row("u-owner", "owner"), row("u-member", "member")];
    const { admin, invite } = fakeAdmin();
    const c = fakeClient(rows);
    await expect(inviteMember(c, admin, WS, "u-member", { email: "a@b.co" })).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(
      changeRole(c, WS, "u-member", "u-member", { role: "owner" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(removeMember(c, WS, "u-member", "u-owner")).rejects.toMatchObject({ status: 403 });
    expect(invite).not.toHaveBeenCalled();
    expect(rows).toHaveLength(2);
  });

  it("an owner invites a new address through the auth invite and adds the member", async () => {
    const rows = [row("u-owner", "owner")];
    const { admin, invite, signIn } = fakeAdmin();
    const r = await inviteMember(
      fakeClient(rows),
      admin,
      WS,
      "u-owner",
      { email: " New@Co.com ", role: "member" },
      "https://app.test",
    );
    expect(invite).toHaveBeenCalledWith("new@co.com", { redirectTo: "https://app.test" });
    expect(signIn).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true });
    expect(rows.at(-1)).toMatchObject({ user_id: "new-new@co.com", role: "member" });
  });

  it("an address that already has an account is added and sent the sign-in link", async () => {
    const rows = [row("u-owner", "owner")];
    const { admin, signIn } = fakeAdmin({ "old@co.com": "u-old" });
    const r = await inviteMember(
      fakeClient(rows),
      admin,
      WS,
      "u-owner",
      { email: "old@co.com", role: "owner" },
      "https://app.test/auth",
    );
    expect(r).toEqual({ ok: true });
    expect(signIn).toHaveBeenCalledWith("old@co.com", "https://app.test/auth");
    expect(rows.at(-1)).toMatchObject({ user_id: "u-old", role: "owner" });
    await expect(
      inviteMember(fakeClient(rows), admin, WS, "u-owner", { email: "old@co.com" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("rejects bad emails and roles", async () => {
    const c = fakeClient([row("u-owner", "owner")]);
    const { admin, invite } = fakeAdmin();
    await expect(inviteMember(c, admin, WS, "u-owner", { email: "nope" })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      inviteMember(c, admin, WS, "u-owner", { email: "a@b.co", role: "root" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(changeRole(c, WS, "u-owner", "u-owner", { role: "editor" })).rejects.toMatchObject(
      { status: 400 },
    );
    expect(invite).not.toHaveBeenCalled();
  });

  it("changes a role, removes a member, and keeps the last admin", async () => {
    const rows = [row("u-owner", "owner"), row("u-member", "member")];
    const c = fakeClient(rows);
    await changeRole(c, WS, "u-owner", "u-member", { role: "owner" });
    expect(rows[1].role).toBe("owner");
    await removeMember(c, WS, "u-owner", "u-member");
    expect(rows.map((r) => r.user_id)).toEqual(["u-owner"]);
    await expect(removeMember(c, WS, "u-owner", "u-owner")).rejects.toMatchObject({ status: 409 });
    await expect(changeRole(c, WS, "u-owner", "u-owner", { role: "member" })).rejects.toMatchObject(
      { status: 409 },
    );
    await expect(removeMember(c, WS, "u-owner", "ghost")).rejects.toMatchObject({ status: 404 });
  });

  it("invites only work in a workspace a platform operator created, and fail closed when the list is unset", async () => {
    // Any signed-in user can create a workspace and own it; that must not buy an invite.
    const rows = [row("u-rando", "owner")];
    const { admin, invite } = fakeAdmin({ "kilo@co.com": "u-kilo" });
    const c = fakeClient(rows, "u-rando");
    await expect(
      inviteMember(c, admin, WS, "u-rando", { email: "kilo@co.com" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      inviteMember(c, admin, WS, "u-rando", { email: "new@co.com" }),
    ).rejects.toMatchObject({ status: 403 });
    delete process.env.PLATFORM_OPERATOR_USER_IDS;
    await expect(
      inviteMember(fakeClient(rows, "u-owner"), admin, WS, "u-owner", { email: "new@co.com" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(invite).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it("the reply never says whether an address already had an account", async () => {
    const mk = () => [row("u-owner", "owner")];
    const fresh = await inviteMember(fakeClient(mk()), fakeAdmin().admin, WS, "u-owner", {
      email: "a@co.com",
    });
    const known = await inviteMember(
      fakeClient(mk()),
      fakeAdmin({ "b@co.com": "u-b" }).admin,
      WS,
      "u-owner",
      { email: "b@co.com" },
    );
    expect(Object.keys(fresh)).toEqual(Object.keys(known));
    expect(fresh).toEqual({ ok: true });
    expect(known).toEqual({ ok: true });
  });

  it("invites a Viewer unless the admin picks another role, and makes and unmakes viewers", async () => {
    const rows = [row("u-owner", "owner"), row("u-member", "member")];
    const c = fakeClient(rows);
    await inviteMember(c, fakeAdmin().admin, WS, "u-owner", { email: "v@co.com" });
    expect(rows.at(-1)).toMatchObject({ user_id: "new-v@co.com", role: "viewer" });
    await changeRole(c, WS, "u-owner", "u-member", { role: "viewer" });
    expect(rows[1].role).toBe("viewer");
    await changeRole(c, WS, "u-owner", "u-member", { role: "member" });
    expect(rows[1].role).toBe("member");
  });

  it("a viewer changes nothing on the team", async () => {
    const rows = [row("u-owner", "owner"), row("u-viewer", "viewer")];
    const { admin, invite } = fakeAdmin();
    const c = fakeClient(rows);
    await expect(inviteMember(c, admin, WS, "u-viewer", { email: "a@b.co" })).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(
      changeRole(c, WS, "u-viewer", "u-viewer", { role: "owner" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(removeMember(c, WS, "u-viewer", "u-owner")).rejects.toMatchObject({ status: 403 });
    expect(invite).not.toHaveBeenCalled();
    const t = await listTeam(c, admin, WS, "u-viewer");
    expect(t.me).toEqual({ userId: "u-viewer", canManage: false, canInvite: false });
  });

  it("tells the page who may invite", async () => {
    const rows = [row("u-owner", "owner")];
    const op = await listTeam(fakeClient(rows), fakeAdmin().admin, WS, "u-owner");
    expect(op.me).toEqual({ userId: "u-owner", canManage: true, canInvite: true });
    const other = await listTeam(fakeClient(rows, "u-rando"), fakeAdmin().admin, WS, "u-owner");
    expect(other.me.canInvite).toBe(false);
  });
});
