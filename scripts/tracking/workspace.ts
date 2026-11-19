// How every script under scripts/tracking finds its workspace: WORKSPACE_ID
// from the environment when it is set, else the oldest workspace in the
// database. Any signed-in member can create another workspace in the app, so
// with more than one the scripts keep working on the oldest and print one
// warning line asking the operator to set WORKSPACE_ID.

import type { SupabaseClient } from "@supabase/supabase-js";

export const WORKSPACE_ENV = "WORKSPACE_ID";

/**
 * The workspace id a script works on: WORKSPACE_ID when set (it must exist),
 * else the oldest workspace (created_at, then id). Throws when there is none.
 */
export async function resolveWorkspaceId(
  client: SupabaseClient,
  env: Record<string, string | undefined> = process.env,
  warn: (line: string) => void = (line) => console.warn(line),
): Promise<string> {
  const wanted = env[WORKSPACE_ENV]?.trim();
  if (wanted) {
    const { data, error } = await client.from("workspaces").select("id").eq("id", wanted);
    if (error) throw new Error(`workspace lookup (${wanted}): ${error.message}`);
    if (data?.length !== 1) throw new Error(`${WORKSPACE_ENV}=${wanted}: no such workspace`);
    return data[0].id as string;
  }
  const { data, error } = await client
    .from("workspaces")
    .select("id, name")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(2);
  if (error) throw new Error(`workspace lookup: ${error.message}`);
  if (!data?.length)
    throw new Error("no workspace exists yet: run `bun scripts/bootstrap.ts` first (see README)");
  const chosen = data[0] as { id: string; name: string | null };
  if (data.length > 1)
    warn(
      `WARN more than one workspace exists; using the oldest, "${chosen.name ?? ""}" (${chosen.id}). Set ${WORKSPACE_ENV} to choose one.`,
    );
  return chosen.id;
}
