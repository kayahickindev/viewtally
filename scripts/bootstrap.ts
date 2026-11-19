#!/usr/bin/env bun
// First-time setup of a fresh Viewtally database: the owner's auth user
// and the first workspace with the owner as its owner member. Safe to run
// again: an existing user, a workspace of that name the same user created,
// and a membership are reused.
//
//   bun scripts/bootstrap.ts --email=<owner email> --workspace=<workspace name> [--invite]
//
// By default the owner's user is created confirmed, so they sign in right away
// with an emailed magic link from the app's sign-in page. With --invite, the
// user gets Supabase's invite email instead (the project's SMTP settings and
// redirect URLs must be set up for that).
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the environment (bun
// loads .env); the key is never logged. `bun run setup` calls bootstrap()
// directly with the project it just configured.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { serviceClient, serviceRoleKey } from "./tracking/service-client";

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return (
    process.argv
      .find((a) => a.startsWith(prefix))
      ?.slice(prefix.length)
      .trim() || undefined
  );
}

async function findUser(client: SupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; ; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`list users: ${error.message}`);
    const found = data.users.find((u) => u.email?.toLowerCase() === email);
    if (found) return found.id;
    if (data.users.length < 200) return null;
  }
}

async function ownerId(client: SupabaseClient, email: string, invite: boolean): Promise<string> {
  const existing = await findUser(client, email);
  if (existing) {
    console.log(`user ${email} exists`);
    return existing;
  }
  if (invite) {
    const { data, error } = await client.auth.admin.inviteUserByEmail(email);
    if (error) throw new Error(`invite user: ${error.message}`);
    console.log(`invited ${email}`);
    return data.user.id;
  }
  const { data, error } = await client.auth.admin.createUser({ email, email_confirm: true });
  if (error) throw new Error(`create user: ${error.message}`);
  console.log(`created user ${email}`);
  return data.user.id;
}

async function workspaceId(client: SupabaseClient, name: string, owner: string): Promise<string> {
  // Only a workspace this owner created is reused. A signed-in user can
  // create workspaces too, so one of the same name made by someone else is
  // never adopted (that would make the bootstrap owner an owner of it).
  const { data: rows, error } = await client
    .from("workspaces")
    .select("id")
    .eq("name", name)
    .eq("created_by", owner);
  if (error) throw new Error(`workspaces: ${error.message}`);
  if ((rows?.length ?? 0) > 1) throw new Error(`you created more than one workspace named ${name}`);
  let id = rows?.[0]?.id as string | undefined;
  if (id) console.log(`workspace ${name} exists`);
  else {
    const created = await client
      .from("workspaces")
      .insert({ name, created_by: owner })
      .select("id")
      .single();
    if (created.error) throw new Error(`insert workspace: ${created.error.message}`);
    id = created.data.id as string;
    console.log(`created workspace ${name}`);
  }
  const member = await client
    .from("workspace_members")
    .upsert(
      { workspace_id: id, user_id: owner, role: "owner" },
      { onConflict: "workspace_id,user_id" },
    );
  if (member.error) throw new Error(`owner membership: ${member.error.message}`);
  return id;
}

/**
 * Creates (or finds) the owner's user and the workspace, and makes the user its
 * owner. Returns the two ids the app and the scripts need.
 */
export async function bootstrap(
  client: SupabaseClient,
  input: { email: string; workspace: string; invite?: boolean },
): Promise<{ userId: string; workspaceId: string }> {
  const email = input.email.trim().toLowerCase();
  const name = input.workspace.trim();
  if (!email.includes("@")) throw new Error(`not an email address: ${input.email}`);
  if (!name) throw new Error("the workspace name is empty");
  const userId = await ownerId(client, email, input.invite ?? false);
  return { userId, workspaceId: await workspaceId(client, name, userId) };
}

async function main() {
  const email = arg("email")?.toLowerCase();
  const name = arg("workspace");
  if (!email || !name || !email.includes("@"))
    throw new Error(
      "usage: bun scripts/bootstrap.ts --email=<owner email> --workspace=<workspace name> [--invite]",
    );
  const client = serviceClient(await serviceRoleKey());
  const { userId: owner, workspaceId: id } = await bootstrap(client, {
    email,
    workspace: name,
    invite: process.argv.includes("--invite"),
  });
  console.log(`done: ${email} owns workspace "${name}" (${id})`);
  console.log(
    `set WORKSPACE_ID=${id} for the collector; unset, the scripts use the oldest workspace`,
  );
  console.log(
    `set PLATFORM_OPERATOR_USER_IDS=${owner} on the web host so this workspace can invite teammates`,
  );
}

/** True when this file is the command being run, not a module someone imported. */
function isEntryPoint(): boolean {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// Runs only as a command, not when `bun run setup` imports bootstrap().
if (isEntryPoint()) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
