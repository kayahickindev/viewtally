// TikTok public reads for the tracking collector. Pure: no I/O, no clock.
//
// Two sources, both logged out:
// - The page's embedded JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__`): profile
//   counts on a profile page, full counts on a video page. A profile page does
//   not embed its video list.
// - yt-dlp's flat profile listing (`--flat-playlist -J`), newest first, with
//   all five counts per video. Pinned videos come first regardless of age.

export interface TikTokProfile {
  userId: string;
  handle: string;
  followers: number | null;
  following: number | null;
  likesTotal: number | null;
  videoCount: number | null;
}

export interface TikTokVideo {
  externalId: string;
  handle: string | null;
  url: string;
  uploadedAt: string | null;
  caption: string | null;
  durationSeconds: number | null;
  sound: string | null;
  /** The cover link as read. Signed and short-lived (x-expires): thumbnails.ts copies it. */
  thumbnailUrl?: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
}

type PageResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "no_json" | "not_found" | "blocked" | "unexpected"; statusCode?: number };

const REHYDRATION = /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/;

// TikTok's statusCode for a removed, private or unknown item or user.
const NOT_FOUND_CODES = new Set([10202, 10204, 10216, 10221, 10222]);

function rehydrationScope(html: string): Record<string, unknown> | null {
  const m = REHYDRATION.exec(html);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1]) as { __DEFAULT_SCOPE__?: Record<string, unknown> };
    return parsed.__DEFAULT_SCOPE__ ?? null;
  } catch {
    return null;
  }
}

/** Counts arrive as numbers in `stats` and as exact strings in `statsV2`. */
export function toCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function pick(
  v2: Record<string, unknown> | undefined,
  v1: Record<string, unknown> | undefined,
  key: string,
) {
  return toCount(v2?.[key]) ?? toCount(v1?.[key]);
}

function failure(detail: { statusCode?: unknown } | undefined): PageResult<never> {
  const code = typeof detail?.statusCode === "number" ? detail.statusCode : undefined;
  if (code !== undefined && NOT_FOUND_CODES.has(code))
    return { ok: false, reason: "not_found", statusCode: code };
  return { ok: false, reason: "unexpected", statusCode: code };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined;
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * A caption as the platform sent it: '' for a video posted with no caption,
 * null only when the read did not carry the field.
 */
export const captionText = (v: unknown): string | null => (typeof v === "string" ? v : null);

// Yt-dlp's title for a TikTok with no caption; never a caption.
const PLACEHOLDER_TITLE = /^TikTok video #\d+$/;

export function parseProfilePage(html: string): PageResult<TikTokProfile> {
  const scope = rehydrationScope(html);
  if (!scope) return { ok: false, reason: html.length < 2000 ? "blocked" : "no_json" };
  const detail = obj(scope["webapp.user-detail"]);
  const info = obj(detail?.userInfo);
  const user = obj(info?.user);
  if (!detail || detail.statusCode !== 0 || !user || !str(user.id)) return failure(detail);
  const stats = obj(info?.stats);
  const v2 = obj(info?.statsV2);
  return {
    ok: true,
    value: {
      userId: str(user.id)!,
      handle: str(user.uniqueId) ?? "",
      followers: pick(v2, stats, "followerCount"),
      following: pick(v2, stats, "followingCount"),
      likesTotal: pick(v2, stats, "heartCount") ?? pick(v2, stats, "heart"),
      videoCount: pick(v2, stats, "videoCount"),
    },
  };
}

function videoUrl(handle: string | null, externalId: string): string {
  return handle
    ? `https://www.tiktok.com/@${handle}/video/${externalId}`
    : `https://www.tiktok.com/video/${externalId}`;
}

function epochToIso(seconds: unknown): string | null {
  const n = typeof seconds === "string" ? Number(seconds) : seconds;
  return typeof n === "number" && Number.isFinite(n) && n > 0
    ? new Date(n * 1000).toISOString()
    : null;
}

export function parseVideoPage(html: string): PageResult<TikTokVideo> {
  const scope = rehydrationScope(html);
  if (!scope) return { ok: false, reason: html.length < 2000 ? "blocked" : "no_json" };
  const detail = obj(scope["webapp.video-detail"]);
  const item = obj(obj(detail?.itemInfo)?.itemStruct);
  if (!detail || detail.statusCode !== 0 || !item || !str(item.id)) return failure(detail);
  const stats = obj(item.stats);
  const v2 = obj(item.statsV2);
  const handle = str(obj(item.author)?.uniqueId);
  const id = str(item.id)!;
  return {
    ok: true,
    value: {
      externalId: id,
      handle,
      url: videoUrl(handle, id),
      uploadedAt: epochToIso(item.createTime),
      caption: captionText(item.desc),
      durationSeconds: toCount(obj(item.video)?.duration),
      sound: str(obj(item.music)?.title),
      thumbnailUrl: str(obj(item.video)?.cover) ?? str(obj(item.video)?.originCover),
      views: pick(v2, stats, "playCount"),
      likes: pick(v2, stats, "diggCount"),
      comments: pick(v2, stats, "commentCount"),
      shares: pick(v2, stats, "shareCount"),
      saves: pick(v2, stats, "collectCount"),
    },
  };
}

/** One entry of `yt-dlp --flat-playlist -J <profile>`. */
export function parseListingEntry(entry: unknown): TikTokVideo | null {
  const e = obj(entry);
  const id = str(e?.id);
  if (!e || !id || !/^\d+$/.test(id)) return null;
  const handle = str(e.uploader);
  return {
    externalId: id,
    handle,
    url: videoUrl(handle, id),
    uploadedAt: epochToIso(e.timestamp),
    caption:
      captionText(e.description) ??
      (typeof e.title === "string" && !PLACEHOLDER_TITLE.test(e.title) ? e.title : null),
    durationSeconds: toCount(e.duration),
    sound: str(e.track),
    thumbnailUrl: listingCover(e.thumbnails),
    views: toCount(e.view_count),
    likes: toCount(e.like_count),
    comments: toCount(e.comment_count),
    // Yt-dlp maps TikTok's shareCount to repost_count.
    shares: toCount(e.repost_count),
    saves: toCount(e.save_count),
  };
}

/** yt-dlp lists cover, dynamicCover and originCover; the static cover is the row thumbnail. */
function listingCover(thumbnails: unknown): string | null {
  if (!Array.isArray(thumbnails)) return null;
  const list = thumbnails.map(obj).filter((x): x is Record<string, unknown> => !!x);
  const pickId = (id: string) => str(list.find((x) => x.id === id)?.url);
  return pickId("cover") ?? pickId("originCover") ?? str(list[0]?.url);
}

export function parseListing(json: string): TikTokVideo[] {
  const parsed = obj(JSON.parse(json));
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const out: TikTokVideo[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const v = parseListingEntry(entry);
    if (v && !seen.has(v.externalId)) {
      seen.add(v.externalId);
      out.push(v);
    }
  }
  return out;
}

// Up to three pinned videos sit above the newest-first order.
const PINNED_SLOTS = 3;

/**
 * Whether a listing of `requested` items already reaches past `cutoff`: the
 * profile ended (fewer items than asked for), or the last PINNED_SLOTS items
 * are all older than the cutoff, so nothing newer can follow.
 */
export function listingReachesCutoff(
  videos: TikTokVideo[],
  requested: number,
  cutoff: Date,
): boolean {
  if (videos.length < requested) return true;
  const tail = videos.slice(-PINNED_SLOTS);
  return (
    videos.length > PINNED_SLOTS &&
    tail.every((v) => v.uploadedAt !== null && new Date(v.uploadedAt) < cutoff)
  );
}

/** Stable hash input for a snapshot, so identical refreshes can be spotted. */
export function snapshotKey(v: TikTokVideo): string {
  return [v.views, v.likes, v.comments, v.shares, v.saves].map((n) => n ?? "").join("|");
}
