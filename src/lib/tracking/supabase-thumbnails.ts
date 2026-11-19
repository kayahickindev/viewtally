// ThumbnailStore on tracking.videos and the private video-thumbnails bucket,
// written with the service role for one workspace.

import type { SupabaseClient } from "@supabase/supabase-js";
import { THUMBNAIL_BUCKET } from "./api/supabase-source";
import { allowedThumbnailUrl, type FetchImage, type ThumbnailStore } from "./thumbnails";

export function supabaseThumbnailStore(
  client: SupabaseClient,
  workspaceId: string,
): ThumbnailStore {
  const db = client.schema("tracking");
  return {
    async pending(limit) {
      // PostgREST answers at most 1,000 rows a read; page up to the limit.
      const out: { videoId: string; sourceUrl: string }[] = [];
      while (out.length < limit) {
        const { data, error } = await db
          .from("videos")
          .select("id, thumbnail_source_url")
          .eq("workspace_id", workspaceId)
          .not("thumbnail_source_url", "is", null)
          .is("thumbnail_path", null)
          .order("first_seen_at")
          .order("id")
          .range(out.length, Math.min(out.length + 1000, limit) - 1);
        if (error) throw new Error(`pending thumbnails: ${error.message}`);
        out.push(
          ...(data ?? []).map((r) => ({
            videoId: r.id as string,
            sourceUrl: r.thumbnail_source_url as string,
          })),
        );
        if ((data ?? []).length < 1000) break;
      }
      return out;
    },
    async upload(path, body, contentType) {
      const { error } = await client.storage
        .from(THUMBNAIL_BUCKET)
        .upload(path, body, { contentType, upsert: true, cacheControl: "31536000" });
      if (error) throw new Error(`upload: ${error.message}`);
    },
    async markCached(videoId, path) {
      const { error } = await db
        .from("videos")
        .update({ thumbnail_path: path, thumbnail_cached_at: new Date().toISOString() })
        .eq("workspace_id", workspaceId)
        .eq("id", videoId);
      if (error) throw new Error(`mark cached: ${error.message}`);
    },
  };
}

/** Callers check allowedThumbnailUrl first; this refuses anything else as well. */
export const fetchImage: FetchImage = async (url) => {
  if (!allowedThumbnailUrl(url)) throw new Error("link not allowed");
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
      Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
    },
    // A redirect could leave the allowed CDN hosts, so none is followed.
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  return {
    ok: res.ok,
    status: res.status,
    contentType: res.headers.get("content-type"),
    body: res.ok ? await res.arrayBuffer() : new ArrayBuffer(0),
  };
};
