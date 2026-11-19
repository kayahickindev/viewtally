// Writes behind All Videos: Track Videos and Add
// to Collections. A tracked link becomes a tracking.videos row with
// tracking_mode 'single'. The read-tracked job reads it within seconds
// (Instagram and Facebook only when credits allow), and the
// collectors on their next run; until then the row shows
// "Pending first refresh". A link's handle is only what was pasted (TikTok
// resolves a video by id under any handle), so it never makes the video an
// account's, which payouts count: read-tracked does that once the read's
// author is an active account, and the collectors once the account's listing
// returns it. Nothing here calls a platform. History is
// never deleted.
//
// A link to a video of a stopped (archived) account is answered "stopped"
//: that video is one of the account's, and a stopped account's
// videos are on no page, so "already" would point at nothing.
// Nothing is written for it: switching it to a single would put a stopped
// creator's views back in every total and send the collectors to read it.
// Restoring the account from All Accounts brings all its videos back.

import type { SupabaseClient } from "@supabase/supabase-js";
import { parseLines } from "../links";
import { checkCollectionName } from "../collection-rules";
import { BadRequest } from "./scope";

type TrackStatus = "added" | "already" | "account" | "stopped" | "invalid";

interface TrackResult {
  line: string;
  status: TrackStatus;
  videoId?: string;
  reason?: string;
}

const MAX_LINES = 1000;

/** Collection ids that belong to the workspace, plus the inline "+ New" one (created or reused by name). */
async function resolveCollections(
  db: ReturnType<SupabaseClient["schema"]>,
  workspaceId: string,
  ids: readonly string[],
  newName?: string,
): Promise<string[]> {
  const out: string[] = [];
  if (ids.length) {
    const { data, error } = await db
      .from("collections")
      .select("id")
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null)
      .in("id", [...ids]);
    if (error) throw new Error(`collections: ${error.message}`);
    if ((data ?? []).length !== new Set(ids).size) throw new BadRequest("unknown collection");
    out.push(...(data ?? []).map((r) => r.id as string));
  }
  const name = newName?.trim();
  if (name) {
    // Names are unique among live collections, ignoring case (a unique index).
    const { data: live, error: le } = await db
      .from("collections")
      .select("id, name")
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null);
    if (le) throw new Error(`collections: ${le.message}`);
    const hit = (live ?? []).find((c) => (c.name as string).toLowerCase() === name.toLowerCase());
    if (hit) out.push(hit.id as string);
    else {
      const check = checkCollectionName(name, (live ?? []) as { id: string; name: string }[]);
      if (!check.ok) throw new BadRequest(check.error ?? "collection name required");
      const { data, error } = await db
        .from("collections")
        .insert({ workspace_id: workspaceId, name: check.name })
        .select("id")
        .single();
      if (error) throw new Error(`new collection: ${error.message}`);
      out.push(data.id as string);
    }
  }
  return [...new Set(out)];
}

export async function addToCollections(
  client: SupabaseClient,
  workspaceId: string,
  videoIds: readonly string[],
  collectionIds: readonly string[],
  newCollection?: string,
): Promise<{ added: number; collectionIds: string[] }> {
  const db = client.schema("tracking");
  const cols = await resolveCollections(db, workspaceId, collectionIds, newCollection);
  if (!videoIds.length || !cols.length) return { added: 0, collectionIds: cols };
  const { data: owned, error } = await db
    .from("videos")
    .select("id")
    .eq("workspace_id", workspaceId)
    .in("id", [...videoIds]);
  if (error) throw new Error(`videos: ${error.message}`);
  if ((owned ?? []).length !== new Set(videoIds).size) throw new BadRequest("unknown video");
  // A video removed earlier (removed_at set) comes back: the conflict updates
  // the kept row instead of leaving it removed.
  const rows = cols.flatMap((c) =>
    videoIds.map((v) => ({
      workspace_id: workspaceId,
      collection_id: c,
      video_id: v,
      removed_at: null,
    })),
  );
  const { error: e2 } = await db
    .from("collection_items")
    .upsert(rows, { onConflict: "collection_id,video_id" });
  if (e2) throw new Error(`collection items: ${e2.message}`);
  return { added: rows.length, collectionIds: cols };
}

export async function trackVideos(
  client: SupabaseClient,
  workspaceId: string,
  body: { links?: unknown; collectionIds?: unknown; newCollection?: unknown },
): Promise<{ results: TrackResult[]; collectionIds: string[] }> {
  if (typeof body.links !== "string" && !Array.isArray(body.links))
    throw new BadRequest("links must be text or a list");
  const text = Array.isArray(body.links) ? body.links.map(String).join("\n") : body.links;
  const lines = parseLines(text);
  if (!lines.length) throw new BadRequest("no links");
  if (lines.length > MAX_LINES) throw new BadRequest(`at most ${MAX_LINES} links at once`);
  const collectionIds = Array.isArray(body.collectionIds) ? body.collectionIds.map(String) : [];
  const newCollection = typeof body.newCollection === "string" ? body.newCollection : undefined;

  const db = client.schema("tracking");
  const videos = lines.flatMap((l) => (l.parsed.ok && l.parsed.kind === "video" ? [l.parsed] : []));

  // A link that names its handle joins that account's name (never its sweep).
  const existing = new Map<string, string>();
  /** An existing video that is one of an account's own (tracking_mode 'account'): its account. */
  const ownedBy = new Map<string, string>();
  for (const platform of new Set(videos.map((v) => v.platform))) {
    const ids = videos.filter((v) => v.platform === platform).map((v) => v.externalId);
    const { data, error } = await db
      .from("videos")
      .select("id, external_id, tracking_mode, account_id")
      .eq("workspace_id", workspaceId)
      .eq("platform", platform)
      .in("external_id", ids);
    if (error) throw new Error(`videos: ${error.message}`);
    for (const r of data ?? []) {
      existing.set(`${platform}:${r.external_id}`, r.id as string);
      if (r.tracking_mode === "account" && r.account_id)
        ownedBy.set(`${platform}:${r.external_id}`, r.account_id as string);
    }
  }

  const handles = [...new Set(videos.flatMap((v) => (v.handle ? [v.handle.toLowerCase()] : [])))];
  const accountOf = new Map<string, string>();
  /** Stopped (archived) accounts, by id, with the handle to name them by. */
  const stoppedAccounts = new Map<string, string>();
  if (handles.length || ownedBy.size) {
    const { data, error } = await db
      .from("creator_accounts")
      .select("id, platform, handle, status")
      .eq("workspace_id", workspaceId);
    if (error) throw new Error(`accounts: ${error.message}`);
    for (const a of data ?? []) {
      accountOf.set(`${a.platform}:${(a.handle as string).toLowerCase()}`, a.id as string);
      if (a.status === "archived") stoppedAccounts.set(a.id as string, a.handle as string);
    }
  }

  const fresh = videos.filter((v) => !existing.has(`${v.platform}:${v.externalId}`));
  if (fresh.length) {
    const { data, error } = await db
      .from("videos")
      .upsert(
        fresh.map((v) => {
          const accountId = v.handle && accountOf.get(`${v.platform}:${v.handle.toLowerCase()}`);
          return {
            workspace_id: workspaceId,
            platform: v.platform,
            external_id: v.externalId,
            url: v.url,
            tracking_mode: "single",
            ...(accountId ? { account_id: accountId } : {}),
          };
        }),
        { onConflict: "workspace_id,platform,external_id", ignoreDuplicates: true },
      )
      .select("id, platform, external_id");
    if (error) throw new Error(`track videos: ${error.message}`);
    for (const r of data ?? []) existing.set(`${r.platform}:${r.external_id}`, r.id as string);
  }
  const added = new Set(fresh.map((v) => `${v.platform}:${v.externalId}`));

  const results: TrackResult[] = lines.map(({ line, parsed }) => {
    if (!parsed.ok) return { line, status: "invalid", reason: parsed.reason };
    if (parsed.kind === "account")
      return { line, status: "account", reason: "Account link: track it from All Accounts" };
    const k = `${parsed.platform}:${parsed.externalId}`;
    const owner = ownedBy.get(k);
    const stopped = owner !== undefined ? stoppedAccounts.get(owner) : undefined;
    // No videoId: it joins no collection, where it would show nowhere either.
    if (stopped !== undefined)
      return {
        line,
        status: "stopped",
        reason: `A video of @${stopped}, a stopped account: restore it from All Accounts to see its videos`,
      };
    return { line, status: added.has(k) ? "added" : "already", videoId: existing.get(k) };
  });

  const ids = results.flatMap((r) => (r.videoId ? [r.videoId] : []));
  const cols =
    collectionIds.length || newCollection
      ? (await addToCollections(client, workspaceId, ids, collectionIds, newCollection))
          .collectionIds
      : [];
  return { results, collectionIds: cols };
}
