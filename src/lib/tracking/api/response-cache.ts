// The /api/v1 response cache every server instance shares, in
// tracking_cache.responses. The in-memory cache
// (./cache) lives in one instance, and Vercel spreads a page's concurrent
// calls over several, each starting empty.
//
// An entry is one read's exact JSON body, keyed by:
// - the workspace (its own column, from the verified membership);
// - tracking.data_version(), read in the same statement as the lookup and
//   before any data a miss reads; api_cache_put stores a body only while its
//   version is still current, so a stored body is exactly that version's;
// - the deployment, so a body is only ever served by the code that computed it
//   (cacheBuild: never a laptop's code against the hosted database);
// - the UTC day (day 30 readings and "today" depend on it);
// - the route, its path params and its query, sorted, without workspaceId.
// Without a deployment id (local dev, tests) nothing is shared.
//
// The previous data version's bodies are kept too: while the
// current version's body is computed, a read is answered the previous one,
// marked stale, so a version change is never a cold page.

import { createHmac, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Larger bodies (a 500-row videos page is about 0.5 MB) are computed, not kept. */
export const MAX_CACHED_BODY = 1_000_000;

/**
 * The running deployment, or null where responses must not be shared. Off
 * Vercel, API_CACHE_BUILD names a local build, and never against a hosted
 * database: code running on a laptop never writes what prod serves.
 */
export function cacheBuild(): string | null {
  if (process.env.VERCEL === "1") return process.env.VERCEL_DEPLOYMENT_ID || null;
  const hosted = /\.supabase\.co(:|\/|$)/.test(process.env.SUPABASE_URL ?? "");
  const build = (!hosted && process.env.API_CACHE_BUILD) || null;
  // "~" starts the shared reads' keys; a build never does.
  return build?.startsWith("~") ? null : build;
}

/**
 * The bearer token for POST /api/v1/warm, granting only warm: derived from
 * TRACKING_WARM_SECRET, a secret of its own that the web host and the
 * collector host both hold. The service role key is not used for this, so a
 * leaked warm token grants nothing else.
 */
export function warmToken(warmSecret: string): string {
  return createHmac("sha256", warmSecret).update("tracking-api-warm").digest("hex");
}

export function responseKey(
  build: string,
  today: string,
  route: string,
  params: Record<string, string>,
  query: URLSearchParams,
): string {
  const q = new URLSearchParams(query);
  q.delete("workspaceId");
  q.sort();
  const p = new URLSearchParams(Object.entries(params));
  p.sort();
  // URLSearchParams encodes "|", so the parts cannot run into each other.
  return `${build}|${today}|${route}|${p}|${q}`;
}

export interface CacheLookup {
  version: string;
  body: string | null;
}

/** The current data version and the stored body, or null when the cache cannot be read. */
export async function cacheGet(
  client: SupabaseClient,
  workspaceId: string,
  key: string,
): Promise<CacheLookup | null> {
  const { data, error } = await client
    .schema("tracking")
    .rpc("api_cache_get", { p_workspace_id: workspaceId, p_key: key });
  const row = (data as Array<{ version: number | string | null; body: string | null }> | null)?.[0];
  if (error || row?.version == null) {
    if (error) console.warn(`tracking api_cache_get: ${error.message}`);
    return null;
  }
  return { version: String(row.version), body: row.body };
}

export interface StaleLookup extends CacheLookup {
  /**
   * When the version has no body: the previous version's, or while
   * a collector run's marks are pending, the newest from the run's base
   * version up. Never older than either.
   */
  stale: { version: string; body: string } | null;
}

/**
 * cacheGet, plus an older data version's body when the current one has none
 * (api_cache_lookup). Before that migration it is cacheGet.
 */
export async function cacheLookup(
  client: SupabaseClient,
  workspaceId: string,
  key: string,
): Promise<StaleLookup | null> {
  const { data, error } = await client
    .schema("tracking")
    .rpc("api_cache_lookup", { p_workspace_id: workspaceId, p_key: key });
  if (error?.code === "PGRST202") {
    const hit = await cacheGet(client, workspaceId, key);
    return hit && { ...hit, stale: null };
  }
  const row = (
    data as Array<{
      version: number | string | null;
      body: string | null;
      stale_version: number | string | null;
      stale_body: string | null;
    }> | null
  )?.[0];
  if (error || row?.version == null) {
    if (error) console.warn(`tracking api_cache_lookup: ${error.message}`);
    return null;
  }
  const version = String(row.version);
  const stale =
    row.body == null && row.stale_body != null && row.stale_version != null
      ? { version: String(row.stale_version), body: row.stale_body }
      : null;
  return { version, body: row.body, stale };
}

export async function cachePut(
  client: SupabaseClient,
  workspaceId: string,
  version: string,
  key: string,
  body: string,
): Promise<void> {
  const { error } = await client.schema("tracking").rpc("api_cache_put", {
    p_workspace_id: workspaceId,
    p_version: version,
    p_key: key,
    p_body: body,
  });
  if (error) console.warn(`tracking api_cache_put: ${error.message}`);
}

/**
 * Claims `claimKey` at `version` for this caller: the first claim
 * stored wins (api_cache_put inserts on conflict do nothing), and every caller
 * reads back who holds it and since when (epoch ms), or null when the
 * version has moved, the version's 5,000 bodies are stored, or the cache
 * cannot be used: the caller then works alone.
 *
 * claimKey(): build|day|~page|group. Its third part is where a response key
 * has its route, and no route starts with "~", so a claim is never served as
 * a body. It does not start with "~" itself, so it counts against the
 * response cap, not the shared reads' 1,000, and is freed with its version.
 */
export function claimKey(build: string, today: string, group: string): string {
  return `${build}|${today}|~page|${group}`;
}

export async function cacheClaim(
  client: SupabaseClient,
  workspaceId: string,
  version: string,
  claimKey: string,
): Promise<{ mine: boolean; at: number; nonce: string } | null> {
  if (claimKey.split("|")[2] !== "~page") throw new Error("not a claim key");
  const nonce = `${Date.now()}|${randomUUID()}`;
  const { data, error } = await client.schema("tracking").rpc("api_cache_put", {
    p_workspace_id: workspaceId,
    p_version: version,
    p_key: claimKey,
    p_body: nonce,
  });
  if (error || data !== true) return null;
  const held = await cacheGet(client, workspaceId, claimKey);
  if (held?.version !== version || held.body == null) return null;
  const at = Number(held.body.split("|")[0]);
  return Number.isFinite(at) ? { mine: held.body === nonce, at, nonce } : null;
}
