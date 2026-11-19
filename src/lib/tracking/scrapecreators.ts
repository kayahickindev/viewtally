// ScrapeCreators reads for the Instagram and Facebook collectors, plus the
// exact TikTok count for videos the public page rounds. Parsers are pure; the
// client takes an injected fetch and stops at a credit cap.
//
// Measured on 2026-10-28:
// - /v2/instagram/user/posts: 12 a page, newest first, captions, no pinned
//   reels. `play_count` equals `ig_play_count`: Instagram-only views.
// - /v1/facebook/profile/reels: 10 a page. `view_count` is the public badge,
//   exact under 1,000 and rounded above ("1.3K"), with no likes or comments.
// - /v1/facebook/post: the exact views, likes, comments and shares.
// - A Meta-linked cross-post is the Facebook reel created 0 to 120 seconds
//   after the Instagram reel, with the same length (within 0.1 s). Its counts
//   are added to the Instagram reel's; a separate upload (Facebook first) is
//   never added.

import type { TikTokProfile, TikTokVideo } from "./tiktok";
import { captionText, toCount } from "./tiktok";

const SC_BASE = "https://api.scrapecreators.com";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const idStr = (v: unknown): string | null =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : str(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isoFromSeconds = (v: unknown): string | null => {
  const s = num(v);
  return s === null ? null : new Date(s * 1000).toISOString();
};
const iso = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** A collected video. Instagram rows carry the Instagram-only split. */
export interface MetaVideo extends TikTokVideo {
  /** Instagram-only counts; `views`, `likes`, `comments` hold the combined counts. */
  viewsIgOnly?: number | null;
  likesIgOnly?: number | null;
  commentsIgOnly?: number | null;
}

// Client ---------------------------------------------------------------------

export class CreditCapError extends Error {}

/** A call ScrapeCreators answered with an error status. */
export class ScHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The post is gone (or never existed): 404, `"error": "not_found"`. */
export const isNotFound = (e: unknown) => e instanceof ScHttpError && e.status === 404;

/**
 * Why the platform refuses a post to logged-out readers, or null
 * when the error is not a restriction. ScrapeCreators answers 403 with the
 * reason in its message and charges nothing ("Shoot it looks like the post is
 * age restricted :( ...").
 */
export function restrictionOf(e: unknown): string | null {
  if (!(e instanceof ScHttpError) || e.status !== 403) return null;
  const m = e.message.toLowerCase();
  // Only the reel's own restriction, in so many words: an account-level 403
  // (a key, a plan) or a private or deleted post is not one, and stays a run
  // error.
  if (/\bage[- ]restricted\b/.test(m)) return "age restricted";
  if (/not available in your (country|region)|\b(region|geo)[- ]restricted\b/.test(m))
    return "region restricted";
  if (/\b(login|log in|sign in) (is )?required\b|must (log|sign) in to (see|view)/.test(m))
    return "login required";
  return null;
}

export interface ScClient {
  get(route: string, params: Record<string, string | null | undefined>): Promise<Obj>;
  creditsUsed(): number;
  /** The balance ScrapeCreators last reported, or null before the first call. */
  creditsRemaining?(): number | null;
  /** Credits charged per route this run, for the run log. */
  creditsByRoute?(): Record<string, number>;
}

/**
 * The default credits one collector run may spend, per platform. The collector
 * reads overrides from SC_CAP_TIKTOK, SC_CAP_INSTAGRAM, SC_CAP_FACEBOOK and
 * SC_CAP_INSTAGRAM_CATCHUP, and SC_MAX_CREDITS overrides all of them. TikTok
 * needs one exact read per video above 1M views plus the missed videos. The
 * Instagram catch-up re-lists only the accounts a full run missed: one it
 * stops ends catch-ups until the next full run.
 */
export const CREDIT_CAPS = { tiktok: 200, instagram: 1500, facebook: 800, instagramCatchUp: 600 };

/**
 * The default balance below which paid reads stop, so a top-up happens before
 * the account runs dry (SC_CREDIT_FLOOR overrides it in the collector).
 */
export const CREDIT_FLOOR = 5_000;

/** How a run error says the floor stopped paid reads; the health step reads it. */
export const LOW_CREDITS = "LOW CREDITS";

interface ScClientOptions {
  key: string;
  maxCredits: number;
  /** Defaults to CREDIT_FLOOR. */
  minRemaining?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function scrapeCreatorsClient(opts: ScClientOptions): ScClient {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let used = 0;
  let remaining: number | null = null;
  const floor = opts.minRemaining ?? CREDIT_FLOOR;
  const byRoute: Record<string, number> = {};

  async function once(url: URL): Promise<{ status: number; body: Obj }> {
    const res = await doFetch(url, {
      headers: { "x-api-key": opts.key, Accept: "application/json" },
      signal: AbortSignal.timeout(90_000),
    });
    const text = await res.text();
    let body: Obj;
    try {
      body = obj(JSON.parse(text)) ?? {};
    } catch {
      body = {};
    }
    const charged = num(body.credits_charged) ?? 0;
    used += charged;
    if (charged) byRoute[url.pathname] = (byRoute[url.pathname] ?? 0) + charged;
    remaining = num(body.credits_remaining) ?? remaining;
    return { status: res.status, body };
  }

  return {
    creditsUsed: () => used,
    creditsRemaining: () => remaining,
    creditsByRoute: () => ({ ...byRoute }),
    async get(route, params) {
      if (used >= opts.maxCredits) {
        throw new CreditCapError(`ScrapeCreators credit cap ${opts.maxCredits} reached`);
      }
      if (remaining !== null && remaining < floor) {
        throw new CreditCapError(
          `${LOW_CREDITS}: ScrapeCreators balance ${remaining} is below the ${floor} floor; paid reads stopped until it is topped up`,
        );
      }
      const url = new URL(route, SC_BASE);
      for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
      let r = await once(url);
      // One retry on a server error or rate limit; a failed call is not charged.
      if (r.status >= 500 || r.status === 429) {
        await sleep(5_000);
        r = await once(url);
      }
      if (r.status !== 200 || r.body.success === false) {
        const why = str(r.body.message) ?? str(r.body.error) ?? "no message";
        throw new ScHttpError(`${route} HTTP ${r.status}: ${why.slice(0, 200)}`, r.status);
      }
      return r.body;
    },
  };
}

// Instagram ------------------------------------------------------------------

interface IgPage {
  /** Reels only: photos and carousels are skipped. */
  reels: MetaVideo[];
  /** Upload times of every item on the page, reels or not, newest first. */
  uploadedAt: string[];
  nextMaxId: string | null;
}

export const igReelUrl = (code: string) => `https://www.instagram.com/reel/${code}`;

/** Instagram sends `caption: null` for a reel posted with no caption: that is ''. */
function igCaption(item: Obj): string | null {
  if (!("caption" in item)) return null;
  const c = item.caption;
  if (c === null) return "";
  return typeof c === "string" ? c : captionText(obj(c)?.text);
}

function igSound(clips: Obj | undefined): string | null {
  const music = obj(obj(clips?.music_info)?.music_asset_info);
  const title = str(music?.title);
  if (title) return [title, str(music?.display_artist)].filter(Boolean).join(" - ");
  return str(obj(clips?.original_sound_info)?.original_audio_title);
}

export function parseIgPostsPage(body: Obj, handle: string): IgPage {
  const reels: MetaVideo[] = [];
  const uploadedAt: string[] = [];
  for (const raw of arr(body.items)) {
    const item = obj(raw);
    if (!item) continue;
    const at = iso(item.created_at) ?? isoFromSeconds(item.taken_at);
    if (at && arr(item.timeline_pinned_user_ids).length === 0) uploadedAt.push(at);
    const code = str(item.code);
    if (!code || item.product_type !== "clips") continue;
    const views = toCount(item.ig_play_count) ?? toCount(item.play_count);
    const likes = toCount(item.like_count);
    const comments = toCount(item.comment_count);
    reels.push({
      externalId: code,
      handle: str(obj(item.user)?.username) ?? handle,
      url: igReelUrl(code),
      uploadedAt: at,
      caption: igCaption(item),
      durationSeconds: num(item.video_duration),
      thumbnailUrl:
        str(item.display_uri) ?? str(obj(arr(obj(item.image_versions2)?.candidates)[0])?.url),
      sound: igSound(obj(item.clips_metadata)),
      views,
      likes,
      comments,
      shares: null,
      saves: null,
      viewsIgOnly: views,
      likesIgOnly: likes,
      commentsIgOnly: comments,
    });
  }
  const more = body.more_available === true;
  return { reels, uploadedAt, nextMaxId: more ? str(body.next_max_id) : null };
}

/** /v1/instagram/post: one reel by URL. */
export function parseIgPost(body: Obj): MetaVideo | null {
  const m = obj(obj(body.data)?.xdt_shortcode_media);
  const code = str(m?.shortcode);
  if (!m || !code) return null;
  const views = toCount(m.video_play_count);
  const likes = toCount(obj(m.edge_media_preview_like)?.count);
  const comments = toCount(m.comment_count) ?? toCount(obj(m.edge_media_to_parent_comment)?.count);
  // No caption edges is a reel posted with no caption; no edge list is an unread caption.
  const edges = obj(m.edge_media_to_caption)?.edges;
  const caption = !Array.isArray(edges)
    ? null
    : edges.length === 0
      ? ""
      : captionText(obj(obj(edges[0])?.node)?.text);
  return {
    externalId: code,
    handle: str(obj(m.owner)?.username),
    url: igReelUrl(code),
    uploadedAt: isoFromSeconds(m.taken_at_timestamp),
    caption,
    durationSeconds: num(m.video_duration),
    thumbnailUrl: str(m.display_url) ?? str(m.thumbnail_src),
    sound: null,
    views,
    likes,
    comments,
    shares: null,
    saves: null,
    viewsIgOnly: views,
    likesIgOnly: likes,
    commentsIgOnly: comments,
  };
}

export function parseIgProfile(body: Obj): (TikTokProfile & { name: string | null }) | null {
  const u = obj(obj(body.data)?.user);
  const id = idStr(u?.id);
  if (!u || !id) return null;
  return {
    userId: id,
    handle: str(u.username) ?? "",
    name: str(u.full_name),
    followers: toCount(obj(u.edge_followed_by)?.count),
    following: toCount(obj(u.edge_follow)?.count),
    likesTotal: null,
    videoCount: toCount(obj(u.edge_owner_to_timeline_media)?.count),
  };
}

// Facebook -------------------------------------------------------------------

export interface FbReel {
  externalId: string;
  url: string;
  uploadedAt: string | null;
  caption: string | null;
  durationSeconds: number | null;
  /** The public badge: exact under 1,000, rounded above. */
  badgeViews: number | null;
  thumbnailUrl: string | null;
}

interface FbPage {
  reels: FbReel[];
  next: { next_page_id: string; cursor: string } | null;
}

export const fbReelUrl = (id: string) => `https://www.facebook.com/reel/${id}`;
export const fbProfileUrl = (id: string) => `https://www.facebook.com/profile.php?id=${id}`;

export function parseFbReelsPage(body: Obj): FbPage {
  const reels: FbReel[] = [];
  for (const raw of arr(body.reels)) {
    const r = obj(raw);
    if (!r) continue;
    const id = idStr(r.video_id) ?? str(r.url)?.match(/reel\/(\d+)/)?.[1] ?? null;
    if (!id) continue;
    const ms = num(r.play_time_in_ms);
    reels.push({
      externalId: id,
      url: fbReelUrl(id),
      uploadedAt: iso(r.creation_time),
      caption: captionText(r.description),
      durationSeconds: ms === null ? null : ms / 1000,
      badgeViews: toCount(r.view_count),
      thumbnailUrl: str(r.thumbnail),
    });
  }
  const pageId = str(body.next_page_id);
  const cursor = str(body.cursor);
  return { reels, next: pageId && cursor ? { next_page_id: pageId, cursor } : null };
}

/** /v1/facebook/post: exact counts for one reel. */
export function parseFbPost(body: Obj, externalId: string): MetaVideo | null {
  const views = toCount(body.view_count);
  const likes = toCount(body.like_count);
  if (views === null && likes === null) return null;
  return {
    externalId,
    handle: null,
    url: fbReelUrl(externalId),
    uploadedAt: iso(body.creation_time),
    caption: captionText(body.description),
    durationSeconds: num(obj(body.video)?.length_in_second),
    thumbnailUrl: str(obj(body.video)?.thumbnail) ?? str(body.image_url),
    sound: null,
    views,
    likes,
    // The detail call returns null where the reel has no comments.
    comments: toCount(body.comment_count) ?? (likes !== null ? 0 : null),
    shares: toCount(body.share_count),
    saves: null,
  };
}

export function parseFbProfile(body: Obj): (TikTokProfile & { url: string }) | null {
  const id = idStr(body.id);
  if (!id) return null;
  return {
    userId: id,
    handle: str(body.name) ?? "",
    url: str(body.url) ?? fbProfileUrl(id),
    followers: toCount(body.followerCount),
    following: null,
    likesTotal: toCount(body.likeCount),
    videoCount: null,
  };
}

/** Ad Library page search: page ids whose linked Instagram is exactly `handle`. */
export function parseAdLibraryMatches(body: Obj, handle: string): string[] {
  const want = handle.toLowerCase();
  return arr(body.searchResults).flatMap((raw) => {
    const r = obj(raw);
    const page = idStr(r?.page_id);
    return page && str(r?.ig_username)?.toLowerCase() === want && r?.page_is_deleted !== true
      ? [page]
      : [];
  });
}

export const CROSSPOST_MAX_DELAY_S = 120;
// Measured pairs differ by up to about 0.06 s.
const CROSSPOST_LENGTH_TOLERANCE_S = 0.1;

/**
 * The Facebook reel Meta created when the creator shared this Instagram reel:
 * created 0 to 120 seconds after it, with the same length. A Facebook reel
 * made before the Instagram one is a separate upload and never matches. When
 * the creator also re-uploaded the video by hand within those two minutes, the
 * earliest is Meta's (for example, copies at +8 s, +116 s and +232 s: the
 * +8 s one is Meta's).
 */
export function findCrosspost(
  reel: { uploadedAt: string | null; durationSeconds: number | null },
  candidates: FbReel[],
): FbReel | null {
  if (!reel.uploadedAt || reel.durationSeconds === null) return null;
  const at = Date.parse(reel.uploadedAt);
  const hits = candidates.filter((c) => {
    if (!c.uploadedAt || c.durationSeconds === null) return false;
    const delay = (Date.parse(c.uploadedAt) - at) / 1000;
    return (
      delay >= 0 &&
      delay <= CROSSPOST_MAX_DELAY_S &&
      Math.abs(c.durationSeconds - reel.durationSeconds!) <= CROSSPOST_LENGTH_TOLERANCE_S
    );
  });
  return hits.sort((a, b) => Date.parse(a.uploadedAt!) - Date.parse(b.uploadedAt!))[0] ?? null;
}

/** Instagram counts plus the linked Facebook reel's: the combined number stored as `views`. */
export function combine(ig: MetaVideo, fb: MetaVideo | null): MetaVideo {
  if (!fb) return ig;
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  return {
    ...ig,
    views: add(ig.viewsIgOnly ?? ig.views, fb.views),
    likes: add(ig.likesIgOnly ?? ig.likes, fb.likes),
    comments: add(ig.commentsIgOnly ?? ig.comments, fb.comments),
  };
}

// TikTok ---------------------------------------------------------------------

export interface TikTokPaidRead {
  video: TikTokVideo;
  /** What on the video can keep it out of the public listing or page; empty when nothing does. */
  flags: string[];
}

/**
 * /v2/tiktok/video: the full video with exact counts (the public page rounds
 * them to 0.1M above 1M views), plus anything about it that can hide it from
 * the public listing or page.
 */
export function parseTikTokVideo(body: Obj): TikTokPaidRead | null {
  const d = obj(body.aweme_detail);
  const s = obj(d?.statistics);
  const id = idStr(d?.aweme_id);
  if (!d || !s || !id) return null;
  const status = obj(d.status);
  const handle = str(obj(d.author)?.unique_id);
  const ms = num(obj(d.video)?.duration);
  const flags: string[] = [];
  if (num(d.is_top) === 1) flags.push("pinned");
  if (d.image_post_info || num(d.aweme_type) === 150 || d.content_type === "photo")
    flags.push("slideshow");
  if ((num(status?.private_status) ?? 0) !== 0 || status?.self_see === true) flags.push("private");
  if (status?.in_reviewing === true) flags.push("under review");
  if (status?.is_prohibited === true) flags.push("prohibited");
  if (status?.is_delete === true) flags.push("deleted");
  if (arr(d.geofencing_regions).length) flags.push("region-limited");
  if (d.is_ads === true) flags.push("ad");
  return {
    video: {
      externalId: id,
      handle,
      url: `https://www.tiktok.com/@${handle ?? "_"}/video/${id}`,
      uploadedAt: isoFromSeconds(d.create_time),
      caption: captionText(d.desc),
      durationSeconds: ms === null ? null : ms / 1000,
      sound: str(obj(d.music)?.title),
      views: toCount(s.play_count),
      likes: toCount(s.digg_count),
      comments: toCount(s.comment_count),
      shares: toCount(s.share_count),
      saves: toCount(s.collect_count),
    },
    flags,
  };
}
