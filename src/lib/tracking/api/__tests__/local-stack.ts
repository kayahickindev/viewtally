// A local Supabase stack for the integration suites: its demo JWTs, psql in its
// database container, and the seed that holds a workspace as tracking.* holds
// it after an import.
import { execFile } from "child_process";
import { createHmac, randomUUID } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { promisify } from "util";
import { createClient } from "@supabase/supabase-js";
import type { Reading } from "../memory-source";
import type { Platform } from "../types";

export const API_URL = process.env.LOCAL_API_URL || "http://127.0.0.1:54321";
/**
 * The local stack's database container: LOCAL_DB_CONTAINER, else
 * `supabase_db_<project_id>` from supabase/config.toml, as `supabase start` names it.
 */
export function localDbContainer(): string {
  if (process.env.LOCAL_DB_CONTAINER) return process.env.LOCAL_DB_CONTAINER;
  const config = readFileSync(join(__dirname, "../../../../../supabase/config.toml"), "utf8");
  const id = /^project_id\s*=\s*"([^"]+)"/m.exec(config)?.[1];
  if (!id) throw new Error("set LOCAL_DB_CONTAINER: no project_id in supabase/config.toml");
  return `supabase_db_${id}`;
}
const DB_CONTAINER = localDbContainer();

// The local stack's well-known demo JWT secret; not a real credential.
export function localJwt(claims: object) {
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${b({ alg: "HS256", typ: "JWT" })}.${b({ iss: "supabase-demo", exp: 1983812996, ...claims })}`;
  return `${head}.${createHmac("sha256", "super-secret-jwt-token-with-at-least-32-characters-long").update(head).digest("base64url")}`;
}

const execFileAsync = promisify(execFile);

// Async, so a long seed never blocks the vitest worker's event loop (its RPC
// heartbeat times out at 60 s on a slow runner). Same args, input and buffer.
export async function sql(text: string): Promise<string> {
  const run = execFileAsync(
    "docker",
    ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  run.child.stdin!.end(text);
  const { stdout } = await run;
  return stdout.trim();
}

export const q = (s: string | null | undefined) =>
  s == null ? "null" : `'${s.replace(/'/g, "''")}'`;
export const n = (x: number | null | undefined) => (x == null ? "null" : String(x));

export const server = () =>
  createClient(API_URL, localJwt({ role: "service_role" }), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

export type SeedAccount = { id: string; platform: Platform; handle: string; status: string };
export type SeedVideo = {
  id: string;
  accountId: string;
  platform: Platform;
  trackingMode: "account" | "single";
  url: string;
  uploadedAt: string;
  vendorUploadDay: string | null;
  firstSeenAt: string;
  lengthSec: number | null;
  sound: string | null;
  hidden: boolean;
  /** Our collectors' last read, stored without counts so the rollup is the import's alone. */
  ownReadAt: string | null;
  readings: readonly Reading[];
};

/** One transaction: the workspace, its accounts and videos, the snapshots, then the rollup. */
export async function seed(
  name: string,
  today: string,
  accts: SeedAccount[],
  vids: SeedVideo[],
  accountReads: { accountId: string; at: string; followers: number; following: number }[] = [],
  ws: string = randomUUID(),
): Promise<string> {
  const snaps: string[] = [];
  for (const v of vids) {
    for (const r of v.readings)
      snaps.push(
        `('${ws}','${v.id}','${r[0]}T12:00:00Z','imported',${n(r[1])},${n(r[2])},${n(r[3])},${n(r[4])},${n(r[5])})`,
      );
    if (v.ownReadAt)
      snaps.push(`('${ws}','${v.id}',${q(v.ownReadAt)},'public',null,null,null,null,null)`);
  }
  await sql(`begin;
insert into public.workspaces (id, name, created_by) values ('${ws}', ${q(name)}, gen_random_uuid());
insert into tracking.creator_accounts (id, workspace_id, platform, handle, status) values
${accts.map((a) => `('${a.id}','${ws}','${a.platform}',${q(a.handle)},'${a.status}')`).join(",\n")};
${
  accountReads.length
    ? `insert into tracking.account_snapshots (workspace_id, account_id, captured_at, source, followers, following) values
${accountReads.map((r) => `('${ws}','${r.accountId}',${q(r.at)},'public',${r.followers},${r.following})`).join(",\n")};`
    : ""
}
insert into tracking.videos (id, workspace_id, account_id, platform, external_id, url, uploaded_at,
  vendor_upload_day, first_seen_at, duration_seconds, sound, is_hidden, tracking_mode) values
${vids
  .map(
    (v) =>
      `('${v.id}','${ws}','${v.accountId}','${v.platform}','${v.id}',${q(v.url)},${q(v.uploadedAt)},${q(v.vendorUploadDay)},${q(v.firstSeenAt)},${n(v.lengthSec)},${q(v.sound)},${v.hidden},'${v.trackingMode}')`,
  )
  .join(",\n")};
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, likes, comments, shares, saves) values
${snaps.join(",\n")};
select count(tracking.rollup_video_daily(id, '${today}')) from tracking.videos where workspace_id = '${ws}';
commit;
-- Planner statistics for the bulk load, as autovacuum would gather them: a
-- cold plan over unanalyzed tables runs the shared totals past the 8 s
-- statement timeout.
analyze tracking.videos, tracking.video_snapshots, tracking.video_daily, tracking.creator_accounts;`);
  return ws;
}
