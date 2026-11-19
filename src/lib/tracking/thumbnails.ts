// Stored copies of video covers.
//
// Platform cover links are signed and expire (TikTok's x-expires is about
// three days out, Instagram's oe= about a week), so a link saved today is
// dead next week. The collectors save the link they just read in
// thumbnail_source_url; this step downloads each one while it still works and
// keeps the image in the private video-thumbnails bucket at
// {workspace}/{video}.{ext}. A cover never changes for a video, so one copy
// is enough; a copy that fails is retried after the next read refreshes the link.

interface PendingThumbnail {
  videoId: string;
  sourceUrl: string;
}

export interface ThumbnailStore {
  /** Videos with a source link and no stored copy, oldest first. */
  pending(limit: number): Promise<PendingThumbnail[]>;
  upload(path: string, body: ArrayBuffer, contentType: string): Promise<void>;
  markCached(videoId: string, path: string): Promise<void>;
}

export type FetchImage = (
  url: string,
) => Promise<{ ok: boolean; status: number; contentType: string | null; body: ArrayBuffer }>;

/**
 * Hosts the collectors read covers from. Anything else is never fetched: the
 * cache step runs on the collector host, so an arbitrary link could reach its
 * files or its LAN.
 */
const THUMBNAIL_HOSTS = [
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "cdninstagram.com",
  "fbcdn.net",
] as const;

export function allowedThumbnailUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  return THUMBNAIL_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** The only types stored; svg (scriptable) and anything else is refused. */
const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/avif": "avif",
};

/** Covers are small; anything bigger is not a cover. */
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

export function thumbnailPath(workspaceId: string, videoId: string, contentType: string): string {
  return `${workspaceId}/${videoId}.${EXT[contentType] ?? "jpg"}`;
}

interface CacheResult {
  cached: number;
  failed: { videoId: string; reason: string }[];
}

export async function cacheThumbnails(
  workspaceId: string,
  store: ThumbnailStore,
  fetchImage: FetchImage,
  opts: { limit?: number; concurrency?: number } = {},
): Promise<CacheResult> {
  const todo = await store.pending(opts.limit ?? 5000);
  const result: CacheResult = { cached: 0, failed: [] };
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const item = todo[next++];
      try {
        if (!allowedThumbnailUrl(item.sourceUrl)) throw new Error("link not allowed");
        const res = await fetchImage(item.sourceUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const type = (res.contentType ?? "").split(";")[0].trim().toLowerCase();
        if (!EXT[type]) throw new Error(`not an allowed image (${type || "no type"})`);
        if (!res.body.byteLength || res.body.byteLength > MAX_THUMBNAIL_BYTES)
          throw new Error(`size ${res.body.byteLength}`);
        const path = thumbnailPath(workspaceId, item.videoId, type);
        await store.upload(path, res.body, type);
        await store.markCached(item.videoId, path);
        result.cached++;
      } catch (e) {
        result.failed.push({
          videoId: item.videoId,
          reason: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }
  await Promise.all(Array.from({ length: opts.concurrency ?? 6 }, worker));
  return result;
}
