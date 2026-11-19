// Collections on tracking.collections, collection_accounts and
// collection_items. Every write goes through the signed-in member's RLS
// session. Nothing is ever deleted: a deleted collection gets deleted_at,
// removed content removed_at.

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { trackingDb, type CollectionRow } from "./shell-data";

export * from "./collection-rules";

// ---- writes --------------------------------------------------------------------

function fail(error: { message: string; code?: string } | null, what: string): void {
  if (!error) return;
  if (error.code === "23505") throw new Error("A collection with this name already exists.");
  throw new Error(`${what}: ${error.message}`);
}

export async function createCollection(workspaceId: string, name: string): Promise<CollectionRow> {
  const { data, error } = await trackingDb()
    .from("collections")
    .insert({ workspace_id: workspaceId, name })
    .select("id, name, created_at")
    .single();
  fail(error, "Couldn't create the collection");
  const r = data as { id: string; name: string; created_at: string };
  return { id: r.id, name: r.name, createdAt: r.created_at };
}

export async function renameCollection(id: string, name: string): Promise<void> {
  const { error } = await trackingDb().from("collections").update({ name }).eq("id", id);
  fail(error, "Couldn't rename the collection");
}

/** Removes the collection from the sidebar; its videos and accounts stay tracked. */
export async function deleteCollection(id: string): Promise<void> {
  const { error } = await trackingDb().rpc("delete_collection", { p_collection_id: id });
  fail(error, "Couldn't delete the collection");
}

export interface MembershipChange {
  addAccounts: string[];
  removeAccounts: string[];
  addVideos: string[];
  removeVideos: string[];
}

export const changeCount = (c: MembershipChange) =>
  c.addAccounts.length + c.removeAccounts.length + c.addVideos.length + c.removeVideos.length;

/** Apply Changes: adds (or re-adds) and removes accounts and videos. Removal keeps the row. */
export async function applyMembership(
  workspaceId: string,
  collectionId: string,
  c: MembershipChange,
): Promise<void> {
  const db = trackingDb();
  const now = new Date().toISOString();
  const jobs: PromiseLike<{ error: { message: string } | null }>[] = [];
  if (c.addAccounts.length)
    jobs.push(
      db.from("collection_accounts").upsert(
        c.addAccounts.map((account_id) => ({
          workspace_id: workspaceId,
          collection_id: collectionId,
          account_id,
          removed_at: null,
        })),
        { onConflict: "collection_id,account_id" },
      ),
    );
  if (c.removeAccounts.length)
    jobs.push(
      db
        .from("collection_accounts")
        .update({ removed_at: now })
        .eq("collection_id", collectionId)
        .in("account_id", c.removeAccounts),
    );
  if (c.addVideos.length)
    jobs.push(
      db.from("collection_items").upsert(
        c.addVideos.map((video_id) => ({
          workspace_id: workspaceId,
          collection_id: collectionId,
          video_id,
          removed_at: null,
        })),
        { onConflict: "collection_id,video_id" },
      ),
    );
  if (c.removeVideos.length)
    jobs.push(
      db
        .from("collection_items")
        .update({ removed_at: now })
        .eq("collection_id", collectionId)
        .in("video_id", c.removeVideos),
    );
  for (const r of await Promise.all(jobs)) fail(r.error, "Couldn't apply the changes");
}

// ---- reads ---------------------------------------------------------------------

/**
 * Re-reads everything a collection write can change. In-flight reads are
 * cancelled first: React Query hands an invalidated query its pending promise
 * when it has no data yet, and a read that started before the write would
 * show the old membership (or a mix, since the catalog is read in pages).
 */
export async function refreshCollectionReads(qc: QueryClient, workspaceId: string | undefined) {
  const keys = [
    ["tracking", "collections", workspaceId],
    ["tracking", "collection-members"],
    ["tracking-api"],
  ];
  await Promise.all(keys.map((queryKey) => qc.cancelQueries({ queryKey })));
  await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
}

interface CollectionMembers {
  accountIds: string[];
  videoIds: string[];
}

/** The accounts and single videos a collection holds now. */
export function useCollectionMembers(collectionId: string | undefined) {
  return useQuery({
    queryKey: ["tracking", "collection-members", collectionId],
    enabled: !!collectionId,
    queryFn: async (): Promise<CollectionMembers> => {
      const db = trackingDb();
      const [a, v] = await Promise.all([
        db
          .from("collection_accounts")
          .select("account_id")
          .eq("collection_id", collectionId!)
          .is("removed_at", null),
        db
          .from("collection_items")
          .select("video_id")
          .eq("collection_id", collectionId!)
          .is("removed_at", null),
      ]);
      fail(a.error, "Couldn't load the collection");
      fail(v.error, "Couldn't load the collection");
      return {
        accountIds: ((a.data ?? []) as { account_id: string }[]).map((r) => r.account_id),
        videoIds: ((v.data ?? []) as { video_id: string }[]).map((r) => r.video_id),
      };
    },
  });
}
