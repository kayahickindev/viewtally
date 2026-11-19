// Server-only authorization for /api/* routes. Every route verifies the
// caller's Supabase session here; workspace access comes from a verified
// workspace_members row.
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";

export type AuthedUser = { userId: string };

export type AuthedContext = AuthedUser & {
  workspaceId: string;
  role: string;
};

export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function authenticateUser(request: Request): Promise<AuthedUser> {
  const auth = request.headers.get("authorization") || "";
  const token = auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) throw new AuthError(401, "Missing bearer token");

  const userClient = createClient<Database>(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data?.user?.id) throw new AuthError(401, "Invalid token");
  return { userId: data.user.id };
}

async function membershipRole(workspaceId: string, userId: string) {
  const { data: member, error } = await supabaseAdmin
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new AuthError(500, error.message);
  return member?.role ?? null;
}

// The caller's context in `workspaceId`, or null when they are not a member.
export async function memberContext(
  user: AuthedUser,
  workspaceId: string,
): Promise<AuthedContext | null> {
  const role = await membershipRole(workspaceId, user.userId);
  return role ? { userId: user.userId, workspaceId, role } : null;
}

// A viewer reads the workspace and changes nothing, so every
// request from a viewer other than a read is refused here, whichever route it
// reaches. The database refuses the same writes (is_workspace_writer).
const READS = new Set(["GET", "HEAD", "OPTIONS"]);
export const VIEWER_READ_ONLY = "Viewers can look but not change anything. Ask an admin.";

function refuseViewerWrite(ctx: { role: string }, method: string) {
  if (!READS.has(method.toUpperCase()) && ctx.role === "viewer") {
    throw new AuthError(403, VIEWER_READ_ONLY);
  }
}

export async function authenticateAndScope(
  request: Request,
  workspaceId: string | null,
): Promise<AuthedContext> {
  const user = await authenticateUser(request);
  if (!workspaceId) throw new AuthError(400, "workspace_id required");
  const ctx = await memberContext(user, workspaceId);
  if (!ctx) throw new AuthError(403, "Not a member of this workspace");
  refuseViewerWrite(ctx, request.method);
  return ctx;
}

// True when the user is listed in PLATFORM_OPERATOR_USER_IDS.
export function isOperator(userId: string) {
  return (process.env.PLATFORM_OPERATOR_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId);
}

export function jsonError(e: unknown) {
  // A 5xx AuthError can wrap a raw database message: treat it like any other error.
  if (e instanceof AuthError && e.status < 500) {
    return Response.json({ error: { message: e.message } }, { status: e.status });
  }
  // The detail can carry Postgres messages and constraint names: log it, never return it.
  console.error("api error:", e instanceof Error ? (e.stack ?? e.message) : e);
  return Response.json(
    { error: { message: "Something went wrong. Try again later." } },
    { status: e instanceof AuthError ? e.status : 500 },
  );
}
