// Caption backfill planning. Pure: no I/O. The caller reads the sources and
// writes the fills.
//
// A caption is '' when the video was posted with no caption and NULL only
// when it has not been read. A fill only ever replaces a NULL.

export type CaptionSource = "tiktok-listing" | "imported" | "tiktok-page" | "instagram-page";

export interface NullCaptionRow {
  id: string;
  platform: string;
  externalId: string;
  handle: string | null;
}

export interface CaptionRead {
  caption: string;
  source: CaptionSource;
}

export const captionKey = (platform: string, externalId: string) => `${platform}:${externalId}`;

/**
 * Adds reads to `into`, keeping the first read of each video: callers add the
 * freshest source first (the listing read today before the import).
 */
export function addReads(
  into: Map<string, CaptionRead>,
  reads: Iterable<{ platform: string; externalId: string; caption: string | null }>,
  source: CaptionSource,
): number {
  let added = 0;
  for (const r of reads) {
    if (r.caption === null) continue;
    const k = captionKey(r.platform, r.externalId);
    if (into.has(k)) continue;
    into.set(k, { caption: r.caption, source });
    added++;
  }
  return added;
}

export interface CaptionFill {
  id: string;
  caption: string;
  source: CaptionSource;
}

/** The fill for each NULL row that some source read, and the rows still unread. */
export function planCaptionFills(
  rows: NullCaptionRow[],
  reads: ReadonlyMap<string, CaptionRead>,
): { fills: CaptionFill[]; unread: NullCaptionRow[] } {
  const fills: CaptionFill[] = [];
  const unread: NullCaptionRow[] = [];
  for (const r of rows) {
    const read = reads.get(captionKey(r.platform, r.externalId));
    if (read) fills.push({ id: r.id, caption: read.caption, source: read.source });
    else unread.push(r);
  }
  return { fills, unread };
}

const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/**
 * Instagram's public reel page (as served to link previews) describes a reel
 * as `N likes, N comments - <handle> on <Month D, YYYY>`, followed by
 * `: "<caption>".` only when there is a caption. Returns '' for a reel with no
 * caption by `handle`, and null otherwise: a caption here can be cut short, so
 * a reel with one is left for a full read.
 */
export function igPageEmptyCaption(html: string, handle: string): "" | null {
  const m = /<meta name="description" content="([^"]*)"/.exec(html);
  if (!m) return null;
  const d = decode(m[1]).trim();
  const head =
    /^[\d.,KkMm]+ likes?, [\d.,KkMm]+ comments? - ([\w.]+) on [A-Z][a-z]+ \d{1,2}, \d{4}(.*)$/.exec(
      d,
    );
  if (!head || head[1].toLowerCase() !== handle.toLowerCase()) return null;
  return head[2].trim() === "" ? "" : null;
}
