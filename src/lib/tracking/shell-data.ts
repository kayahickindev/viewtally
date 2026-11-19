// Reads the shell needs on every signed-in page: the workspace's collections, its creator groups
// and its member count (the tracked-videos meter reads /api/v1/freshness). RLS scopes each read to
// workspaces the signed-in user belongs to.

import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

/** The tracking schema, untyped: the generated types cover `public` only. */
export function trackingDb() {
  return (supabase as unknown as SupabaseClient).schema("tracking");
}

export interface CollectionRow {
  id: string;
  name: string;
  createdAt: string;
}

export const COLLECTION_SORTS = [
  { key: "name-asc", label: "Name (A to Z)" },
  { key: "name-desc", label: "Name (Z to A)" },
  { key: "created-desc", label: "Created (newest first)" },
  { key: "created-asc", label: "Created (oldest first)" },
] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number]["key"];

/** Sidebar order and search; pinned names stay on top in their own order. */
export function arrangeCollections(
  rows: readonly CollectionRow[],
  sort: CollectionSort,
  query = "",
  pinned: readonly string[] = [],
): CollectionRow[] {
  const q = query.trim().toLowerCase();
  const out = rows.filter((r) => !q || r.name.toLowerCase().includes(q));
  const cmp: Record<CollectionSort, (a: CollectionRow, b: CollectionRow) => number> = {
    "name-asc": (a, b) => a.name.localeCompare(b.name),
    "name-desc": (a, b) => b.name.localeCompare(a.name),
    "created-desc": (a, b) => b.createdAt.localeCompare(a.createdAt),
    "created-asc": (a, b) => a.createdAt.localeCompare(b.createdAt),
  };
  out.sort(cmp[sort]);
  const pinRank = (r: CollectionRow) => {
    const i = pinned.indexOf(r.id);
    return i < 0 ? Infinity : i;
  };
  return out.sort((a, b) => pinRank(a) - pinRank(b));
}

export function useCollections(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["tracking", "collections", workspaceId],
    enabled: !!workspaceId,
    queryFn: async (): Promise<CollectionRow[]> => {
      const { data, error } = await trackingDb()
        .from("collections")
        .select("id, name, created_at")
        .eq("workspace_id", workspaceId!)
        .is("deleted_at", null);
      if (error) throw error;
      return ((data ?? []) as { id: string; name: string; created_at: string }[]).map((r) => ({
        id: r.id,
        name: r.name,
        createdAt: r.created_at,
      }));
    },
  });
}

export function useMemberCount(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["workspace", "member-count", workspaceId],
    enabled: !!workspaceId,
    queryFn: async (): Promise<number | null> => {
      // A plain GET of the ids: the HEAD count was aborted on every page load
      //, and a workspace has a handful of members.
      const { data, error } = await supabase
        .from("workspace_members")
        .select("user_id")
        .eq("workspace_id", workspaceId!);
      return error ? null : data.length;
    },
  });
}

export interface CreatorGroupRow {
  id: string;
  name: string;
}

/**
 * The workspace's creator groups for the sidebar, oldest first: the
 * oldest is the bonus program the Creators page reads.
 */
export function useCreatorGroups(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["tracking", "creator-groups", workspaceId],
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<CreatorGroupRow[]> => {
      const { data, error } = await trackingDb()
        .from("creator_groups")
        .select("id, name")
        .eq("workspace_id", workspaceId!)
        .order("created_at");
      if (error) throw error;
      return (data ?? []) as CreatorGroupRow[];
    },
  });
}
