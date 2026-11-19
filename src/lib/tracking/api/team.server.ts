// Settings > Team: members with their role, invite by email, change
// role, remove. Only an owner may write, checked here and again by the
// workspace_members policies and guard trigger, so a direct
// PostgREST call fails the same way. The workspace roles are owner
// (Admin), member (Member) and viewer (Viewer, read-only).

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { authenticateAndScope, jsonError } from "@/lib/api-auth.server";
import { WriteError } from "./accounts-write.server";
import type { Team, TeamMember, TeamRole } from "./team.types";
import { must } from "../../shared/supabase-result";

/** The slice of supabase.auth.admin the team uses; tests pass a fake. */
export interface AuthAdmin {
  getUserById(id: string): Promise<{
    data: { user: { id: string; email?: string | null; last_sign_in_at?: string | null } | null };
    error: { message: string } | null;
  }>;
  inviteUserByEmail(
    email: string,
    options?: { redirectTo?: string },
  ): Promise<{
    data: { user: { id: string } | null };
    error: { message: string; status?: number; code?: string } | null;
  }>;
  listUsers(params: { page: number; perPage: number }): Promise<{
    data: { users: { id: string; email?: string | null }[] };
    error: { message: string } | null;
  }>;
  /** The emailed sign-in link /auth sends, for an address that already has an account. */
  sendSignInLink(
    email: string,
    redirectTo?: string,
  ): Promise<{ error: { message: string } | null }>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseRole(role: unknown): TeamRole {
  if (role !== "owner" && role !== "member" && role !== "viewer")
    throw new WriteError("role must be owner (Admin), member (Member) or viewer (Viewer)");
  return role;
}

async function callerRole(client: SupabaseClient, workspaceId: string, userId: string) {
  const { data } = await client
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .maybeSingle();
  return (data?.role as TeamRole | undefined) ?? null;
}

/**
 * Invites run as service_role and create or read auth accounts, so they are not
 * open to every workspace owner: any signed-in user can own a fresh workspace
 * (create_workspace_with_owner). Only a workspace a platform operator created
 * (PLATFORM_OPERATOR_USER_IDS) may invite; unset, nothing may.
 */
async function isOperatorWorkspace(client: SupabaseClient, workspaceId: string) {
  const operators = (process.env.PLATFORM_OPERATOR_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (!operators.length) return false;
  const { data } = await client
    .from("workspaces")
    .select("created_by")
    .eq("id", workspaceId)
    .maybeSingle();
  return !!data?.created_by && operators.includes(data.created_by as string);
}

async function requireOwner(client: SupabaseClient, workspaceId: string, userId: string) {
  if ((await callerRole(client, workspaceId, userId)) !== "owner")
    throw new WriteError("Only a workspace admin can change the team", 403);
}

export async function listTeam(
  client: SupabaseClient,
  admin: AuthAdmin,
  workspaceId: string,
  userId: string,
): Promise<Team> {
  const rows = must(
    await client
      .from("workspace_members")
      .select("user_id, role, created_at")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: true }),
    "members",
  ) as { user_id: string; role: TeamRole; created_at: string }[];
  const members = await Promise.all(
    rows.map(async (r): Promise<TeamMember> => {
      const { data } = await admin.getUserById(r.user_id);
      return {
        userId: r.user_id,
        email: data.user?.email ?? "(no email)",
        role: r.role,
        status: data.user?.last_sign_in_at ? "active" : "invited",
        joinedAt: r.created_at,
      };
    }),
  );
  const canManage = rows.some((r) => r.user_id === userId && r.role === "owner");
  return {
    members,
    me: {
      userId,
      canManage,
      canInvite: canManage && (await isOperatorWorkspace(client, workspaceId)),
    },
  };
}

/**
 * Invites `email` into the workspace. A new address gets the Supabase auth
 * invite email; an address that already has an account gets the sign-in link
 * instead, so nobody is seated without being told.
 */
export async function inviteMember(
  client: SupabaseClient,
  admin: AuthAdmin,
  workspaceId: string,
  userId: string,
  body: Record<string, unknown>,
  redirectTo?: string,
): Promise<{ ok: true }> {
  await requireOwner(client, workspaceId, userId);
  if (!(await isOperatorWorkspace(client, workspaceId)))
    throw new WriteError("Invites are limited to platform operators", 403);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email) || email.length > 254) throw new WriteError("Enter a valid email");
  // Least access unless the admin picks more: new seats are Viewers.
  const role = body.role === undefined ? "viewer" : parseRole(body.role);

  let targetId: string | null = null;
  const res = await admin.inviteUserByEmail(email, { redirectTo });
  if (res.error) {
    // Supabase refuses to invite an address that already has an account.
    if (res.error.status !== 422 && !/already|registered/i.test(res.error.message))
      throw new Error(`invite: ${res.error.message}`);
    for (let page = 1; page <= 20 && !targetId; page++) {
      const { data, error } = await admin.listUsers({ page, perPage: 1000 });
      if (error) throw new Error(`users: ${error.message}`);
      targetId = data.users.find((u) => u.email?.toLowerCase() === email)?.id ?? null;
      if (data.users.length < 1000) break;
    }
    if (!targetId) throw new WriteError("That address could not be invited");
  } else {
    targetId = res.data.user?.id ?? null;
  }
  if (!targetId) throw new Error("invite: no user id returned");

  const { error } = await client
    .from("workspace_members")
    .insert({ workspace_id: workspaceId, user_id: targetId, role });
  if (error) {
    if (error.code === "23505") throw new WriteError("Already a member of this workspace", 409);
    throw new Error(`member: ${error.message}`);
  }
  if (res.error) {
    // The seat stands even if the email fails (a rate limit); the person can
    // still sign in from /auth, so the failure is logged, not returned.
    const sent = await admin.sendSignInLink(email, redirectTo);
    if (sent.error) console.error("team invite: sign-in link not sent:", sent.error.message);
  }
  // The same reply either way: it must not say whether the address already had an account.
  return { ok: true };
}

function guardError(e: { code?: string; message: string }, what: string): never {
  if (e.code === "23514") throw new WriteError("A workspace needs at least one admin", 409);
  if (e.code === "42501") throw new WriteError("Only a workspace admin can change the team", 403);
  throw new Error(`${what}: ${e.message}`);
}

export async function changeRole(
  client: SupabaseClient,
  workspaceId: string,
  userId: string,
  targetId: string,
  body: Record<string, unknown>,
): Promise<{ userId: string; role: TeamRole }> {
  await requireOwner(client, workspaceId, userId);
  const role = parseRole(body.role);
  const { data, error } = await client
    .from("workspace_members")
    .update({ role })
    .eq("workspace_id", workspaceId)
    .eq("user_id", targetId)
    .select("user_id");
  if (error) guardError(error, "role");
  if (!data?.length) throw new WriteError("Not a member of this workspace", 404);
  return { userId: targetId, role };
}

export async function removeMember(
  client: SupabaseClient,
  workspaceId: string,
  userId: string,
  targetId: string,
): Promise<{ userId: string }> {
  await requireOwner(client, workspaceId, userId);
  const { data, error } = await client
    .from("workspace_members")
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("user_id", targetId)
    .select("user_id");
  if (error) guardError(error, "remove");
  if (!data?.length) throw new WriteError("Not a member of this workspace", 404);
  return { userId: targetId };
}

function authAdmin(): AuthAdmin {
  const a = supabaseAdmin.auth.admin;
  return {
    getUserById: (id) => a.getUserById(id),
    inviteUserByEmail: (email, options) => a.inviteUserByEmail(email, options),
    listUsers: (params) => a.listUsers(params),
    async sendSignInLink(email, redirectTo) {
      const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error } = await anon.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, emailRedirectTo: redirectTo },
      });
      return { error };
    },
  };
}

/** The route wrapper: session and membership, an optional JSON body, then the team call. */
export function teamHandler(
  run: (ctx: {
    client: SupabaseClient;
    admin: AuthAdmin;
    workspaceId: string;
    userId: string;
    body: Record<string, unknown>;
    params: Record<string, string>;
    origin: string;
  }) => Promise<unknown>,
) {
  return async ({ request, params }: { request: Request; params?: Record<string, string> }) => {
    try {
      const url = new URL(request.url);
      const ctx = await authenticateAndScope(request, url.searchParams.get("workspaceId"));
      const raw = request.method === "GET" ? null : await request.json().catch(() => null);
      if (request.method === "POST" || request.method === "PATCH") {
        if (!raw || typeof raw !== "object") throw new WriteError("body must be JSON");
      }
      const data = await run({
        client: supabaseAdmin as unknown as SupabaseClient,
        admin: authAdmin(),
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        body: (raw ?? {}) as Record<string, unknown>,
        params: params ?? {},
        origin: url.origin,
      });
      return Response.json({ data });
    } catch (e) {
      if (e instanceof WriteError)
        return Response.json({ error: { message: e.message } }, { status: e.status });
      return jsonError(e);
    }
  };
}
