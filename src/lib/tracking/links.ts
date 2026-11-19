// The Bulk Upload dialog's line parser. It names each line's platform and kind
// (video or account) and says why a line cannot be tracked, before Start
// Tracking, so a bad line never fails silently on the server. Pure: the dialog
// and the track endpoint share it.

import type { Platform } from "./api/types";

type ParsedLink =
  | {
      ok: true;
      kind: "video";
      platform: Platform;
      externalId: string;
      handle: string | null;
      /** The canonical link we store and the collectors read. */
      url: string;
    }
  | { ok: true; kind: "account"; platform: Platform; handle: string; url: string }
  | { ok: false; reason: string };

export interface ParsedLine {
  line: string;
  parsed: ParsedLink;
}

const HANDLE = /^[A-Za-z0-9._-]{1,64}$/;
const IG_APP_PATHS = new Set(["_u", "_n"]);
// Instagram paths that are pages, not profiles.
const IG_RESERVED = new Set([
  "explore",
  "accounts",
  "direct",
  "stories",
  "about",
  "developer",
  "legal",
  "web",
  "emails",
  "challenge",
  "oauth",
  "privacy",
  "terms",
  "session",
]);
// Facebook paths that are pages of the site, not profiles.
const FB_RESERVED = new Set([
  "watch",
  "groups",
  "events",
  "marketplace",
  "gaming",
  "share",
  "people",
  "hashtag",
  "search",
  "friends",
  "notifications",
  "messages",
  "settings",
  "bookmarks",
  "saved",
  "feeds",
  "stories",
  "live",
  "business",
  "ads",
  "help",
  "privacy",
  "policies",
  "login",
  "pages",
  "photo",
  "reels",
]);

function toUrl(raw: string): URL | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
}

export function parseLink(raw: string): ParsedLink {
  const u = toUrl(raw);
  if (!u || !u.hostname.includes(".")) return { ok: false, reason: "Not a link" };
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, "");
  const parts = u.pathname.split("/").filter(Boolean);

  if (host === "tiktok.com") {
    // A handle that fails the rule is dropped, never stored: the link still names the video.
    const raw = parts[0]?.startsWith("@") ? parts[0].slice(1) : null;
    const at = raw && HANDLE.test(raw) ? raw : null;
    const vid = parts.findIndex((p) => p === "video" || p === "photo");
    if (vid >= 0 && /^\d{8,25}$/.test(parts[vid + 1] ?? "")) {
      const id = parts[vid + 1];
      return {
        ok: true,
        kind: "video",
        platform: "tiktok",
        externalId: id,
        handle: at,
        url: at
          ? `https://www.tiktok.com/@${at}/video/${id}`
          : `https://www.tiktok.com/video/${id}`,
      };
    }
    if (at && parts.length === 1)
      return {
        ok: true,
        kind: "account",
        platform: "tiktok",
        handle: at,
        url: `https://www.tiktok.com/@${at}`,
      };
    return { ok: false, reason: "TikTok link without a video or @account" };
  }
  if (host === "vm.tiktok.com" || host === "vt.tiktok.com")
    return { ok: false, reason: "Short TikTok link: open it and paste the full link" };

  if (host === "instagram.com") {
    if (
      ["p", "reel", "reels", "tv"].includes(parts[0]) &&
      /^[A-Za-z0-9_-]{5,40}$/.test(parts[1] ?? "")
    )
      return {
        ok: true,
        kind: "video",
        platform: "instagram",
        externalId: parts[1],
        handle: null,
        url: `https://www.instagram.com/reel/${parts[1]}`,
      };
    // Instagram.com/_u/<name> opens <name>'s profile and /_n/ is an app page;
    // a handle itself may start with "_" (instagram.com/_john_).
    const name = parts[0] === "_u" ? parts[1] : parts[0];
    if (
      name &&
      HANDLE.test(name) &&
      !IG_APP_PATHS.has(name.toLowerCase()) &&
      !IG_RESERVED.has(name.toLowerCase()) &&
      (parts[0] !== "_u" || !!parts[1])
    )
      return {
        ok: true,
        kind: "account",
        platform: "instagram",
        handle: name,
        url: `https://www.instagram.com/${name}`,
      };
    return { ok: false, reason: "Instagram link without a post or account" };
  }

  // No collector reads YouTube yet, so a link would sit at "Pending first refresh" forever.
  if (host === "youtube.com" || host === "youtu.be")
    return { ok: false, reason: "YouTube is not tracked yet" };

  if (host === "facebook.com" || host === "fb.watch") {
    const reel = parts[0] === "reel" ? parts[1] : null;
    const watch = parts[0] === "watch" ? u.searchParams.get("v") : null;
    const vidAt = parts.indexOf("videos");
    const video = reel ?? watch ?? (vidAt >= 0 ? parts[vidAt + 1] : null);
    if (video && /^\d{6,25}$/.test(video))
      return {
        ok: true,
        kind: "video",
        platform: "facebook",
        externalId: video,
        handle: vidAt > 0 ? parts[0] : null,
        url: `https://www.facebook.com/reel/${video}`,
      };
    // Profile.php?id=<id> and /people/<name>/<id> name the profile by its numeric id.
    const id =
      parts[0] === "profile.php"
        ? u.searchParams.get("id")
        : parts[0] === "people"
          ? (parts[2] ?? null)
          : null;
    if (id && /^\d{5,25}$/.test(id))
      return {
        ok: true,
        kind: "account",
        platform: "facebook",
        handle: id,
        url: `https://www.facebook.com/profile.php?id=${id}`,
      };
    if (
      parts.length === 1 &&
      HANDLE.test(parts[0]) &&
      !parts[0].toLowerCase().endsWith(".php") &&
      !FB_RESERVED.has(parts[0].toLowerCase())
    )
      return {
        ok: true,
        kind: "account",
        platform: "facebook",
        handle: parts[0],
        url: `https://www.facebook.com/${parts[0]}`,
      };
    return { ok: false, reason: "Facebook link without a reel or page" };
  }

  if (host.endsWith("snapchat.com") || host === "x.com" || host === "twitter.com")
    return { ok: false, reason: "Snapchat and X are not tracked yet" };
  return { ok: false, reason: "Not a TikTok, Instagram, YouTube or Facebook link" };
}

/** The textarea's lines, trimmed, blank ones dropped, duplicates (same video or account) folded. */
export function parseLines(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/[\r\n]+/).map((l) => l.trim().replace(/,$/, ""))) {
    if (!line) continue;
    const parsed = parseLink(line);
    const key = parsed.ok
      ? parsed.kind === "video"
        ? `v:${parsed.platform}:${parsed.externalId}`
        : `a:${parsed.platform}:${parsed.handle.toLowerCase()}`
      : `x:${line.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ line, parsed });
  }
  return out;
}

/** A CSV's cells that look like links, one per line, for the textarea. */
export function linksFromCsv(csv: string): string {
  return csv
    .split(/[\r\n]+/)
    .flatMap((row) => row.split(/[,;\t]/))
    .map((c) => c.trim().replace(/^"|"$/g, ""))
    .filter((c) => /(tiktok|instagram|youtube|youtu\.be|facebook|fb\.watch)\./i.test(c))
    .join("\n");
}
