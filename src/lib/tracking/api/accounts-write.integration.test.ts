// @vitest-environment node
// the active Instagram and Facebook cap and the
// member guards on creator_accounts, against a real local stack through
// PostgREST. Skipped unless LOCAL_SUPABASE_TESTS=1:
//   supabase start -x studio,imgproxy,inbucket,vector,logflare,supavisor,edge-runtime,realtime,storage-api
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/api/accounts-write.integration.test.ts
import { execFileSync } from "child_process";
import { createHmac, randomUUID } from "crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_ACTIVE, trackAccounts } from "./accounts-write.server";
import { localDbContainer } from "./__tests__/local-stack";

const enabled = process.env.LOCAL_SUPABASE_TESTS === "1";
// Override for a stack started with another project id or ports.
const API_URL = process.env.LOCAL_API_URL || "http://127.0.0.1:54321";
const DB_CONTAINER = localDbContainer();

// The local stack's well-known demo JWT secret; not a real credential.
function localJwt(claims: object) {
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${b({ alg: "HS256", typ: "JWT" })}.${b({ iss: "supabase-demo", exp: 1983812996, ...claims })}`;
  return `${head}.${createHmac("sha256", "super-secret-jwt-token-with-at-least-32-characters-long").update(head).digest("base64url")}`;
}

function sql(text: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { input: text, encoding: "utf8" },
  ).trim();
}

const client = (key: string): SupabaseClient =>
  createClient(API_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });

const tag = randomUUID().slice(0, 8);
const member = randomUUID();
let ws: string;

describe.skipIf(!enabled)("creator_accounts cap and member guards on a local stack", () => {
  const server = () => client(localJwt({ role: "service_role" }));
  const asMember = () => client(localJwt({ role: "authenticated", sub: member }));

  beforeAll(() => {
    ws = sql(`
      insert into public.workspaces (name, created_by) values ('cap ${tag}', '${member}') returning id;
    `).split("\n")[0];
    sql(`insert into public.workspace_members (workspace_id, user_id, role)
         values ('${ws}', '${member}', 'owner') on conflict do nothing;`);
  });

  const activeIg = () =>
    Number(
      sql(`select count(*) from tracking.creator_accounts
           where workspace_id = '${ws}' and platform = 'instagram' and status = 'active'`),
    );

  it("4 parallel Track Accounts presses of 50 Instagram handles each stay within the cap", async () => {
    const press = (n: number) =>
      trackAccounts(
        server(),
        ws,
        Array.from({ length: 50 }, (_, i) => `https://www.instagram.com/p${n}_${tag}_${i}`),
      ).then(
        (rows) => ({ ok: true as const, rows }),
        (e: Error) => ({ ok: false as const, message: e.message }),
      );
    const results = await Promise.all([1, 2, 3, 4].map(press));
    expect(activeIg()).toBe(MAX_ACTIVE.instagram);
    for (const r of results)
      if (!r.ok) expect(r.message).toMatch(/already has 50 active instagram accounts/i);
    expect(results.filter((r) => r.ok).length).toBeGreaterThanOrEqual(1);
  });

  it("a member cannot turn a TikTok row into an active Instagram one through PostgREST", async () => {
    const tt = sql(`
      insert into tracking.creator_accounts (workspace_id, platform, handle, status)
      values ('${ws}', 'tiktok', 'tt_${tag}', 'paused') returning id;
    `).split("\n")[0];
    const res = await asMember()
      .schema("tracking")
      .from("creator_accounts")
      .update({ platform: "instagram", status: "active" })
      .eq("id", tt)
      .select("id");
    expect(res.error?.code).toBe("42501");
    expect(
      sql(`select platform || ':' || status from tracking.creator_accounts where id = '${tt}'`),
    ).toBe("tiktok:paused");
  });

  it("a member still edits the other columns through PostgREST", async () => {
    const res = await asMember()
      .schema("tracking")
      .from("creator_accounts")
      .update({ creator_id: null })
      .eq("handle", `tt_${tag}`)
      .select("id");
    expect(res.error).toBeNull();
    expect(res.data).toHaveLength(1);
  });
});
