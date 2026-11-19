// Creator bonus rules.
//
// Pure: calendar months, milestones and one creator's lines for a month, from
// the program's terms and each post's payout reading. Nothing here pays anyone.
// The terms (window, start day, milestones) are data on each creator group.
//
// The rules:
// * A post earns the single highest milestone its views reached by day 30,
//   never stacked.
// * "Views" is the day-30 lens: the daily row dated upload day + 30, the
//   count at the end of that UTC day, with Instagram's combined count where
//   the account uses it. The reading comes from tracking.payout_views_at.
// * A post belongs to the calendar month it was posted in; month X pays on the
//   1st of X+2, once every window has closed.

import { addDays } from "../../shared/day-math";

export interface Milestone {
  views: number;
  cents: number;
}

export interface ProgramTerms {
  /** Only posts uploaded on or after this day earn. */
  postedOnOrAfter: string | null;
  bonusWindowDays: number;
  milestones: Milestone[];
}

export interface Month {
  /** "2026-08". */
  month: string;
  start: string;
  end: string;
  /** "August 2026". */
  name: string;
  /** "Aug 1 - Aug 31". */
  range: string;
  /** The 1st of the month after next, when its bonuses are paid. */
  paysOn: string;
}

const fmt = (day: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const shortDay = (day: string) => fmt(day, { month: "short", day: "numeric" });

function addMonths(monthStart: string, n: number): string {
  const d = new Date(`${monthStart}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

/** The calendar month holding `day`. */
export function monthOf(day: string): Month {
  const start = `${day.slice(0, 7)}-01`;
  const end = addDays(addMonths(start, 1), -1);
  return {
    month: day.slice(0, 7),
    start,
    end,
    name: fmt(start, { month: "long", year: "numeric" }),
    range: `${shortDay(start)} - ${shortDay(end)}`,
    paysOn: addMonths(start, 2),
  };
}

/** Every month from `from`'s to `to`'s, newest first. */
export function monthsBetween(from: string, to: string): Month[] {
  const out: Month[] = [];
  for (let m = `${from.slice(0, 7)}-01`; m <= to; m = addMonths(m, 1)) out.push(monthOf(m));
  return out.reverse();
}

const dow = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday 0
/** A Monday inside the month, for the `?week=` that opens it. */
export const monthMonday = (m: Month) => addDays(m.start, (7 - dow(m.start)) % 7);

/** The highest milestone reached, or null. */
export function milestoneFor(
  views: number | null,
  milestones: readonly Milestone[],
): Milestone | null {
  if (views == null) return null;
  let best: Milestone | null = null;
  for (const m of milestones) if (views >= m.views && (!best || m.views > best.views)) best = m;
  return best;
}

/** Cents a post earns: its single highest tier, never stacked. */
export const milestoneCents = (views: number | null, milestones: readonly Milestone[]) =>
  milestoneFor(views, milestones)?.cents ?? 0;

// ---- one creator, one month --------------------------------------------------------

export interface Reading {
  views: number | null;
  method: string;
  source: string | null;
  /** The snapshot the reading came from; null when interpolated or missing. */
  capturedAt?: string | null;
}

/**
 * Readings that are not a count at the end of day 30: no read came after it
 * (carried), none came before it (backfill) or there is none (missing). A
 * closed window read this way is unconfirmed.
 */
const UNCONFIRMED_METHODS: ReadonlySet<string> = new Set(["carried", "backfill", "missing"]);

export interface PostInput {
  videoId: string;
  platform: string;
  handle: string;
  caption: string | null;
  url: string;
  uploadDay: string;
  /** The reading on min(upload day + window, today). */
  reading: Reading;
}

export interface PostLine {
  videoId: string;
  platform: string;
  handle: string;
  caption: string | null;
  url: string;
  uploadDay: string;
  /** upload day + the window: the day whose end fixes the reading. */
  windowEnd: string;
  windowOpen: boolean;
  views: number | null;
  method: string;
  source: string | null;
  capturedAt: string | null;
  /** A closed window whose reading is carried, backfilled or missing. */
  unconfirmed: boolean;
  milestone: Milestone | null;
  milestoneCents: number;
  /** Before posted_on_or_after: shown, never paid. */
  eligible: boolean;
}

interface CreatorMonth {
  posts: number;
  earningPosts: number;
  bonusCents: number;
  /** Day-30 (or to-date) views of the month's posts. */
  views: number;
  openWindows: number;
  unconfirmed: number;
  lines: PostLine[];
}

/** Lines and totals for one creator's posts uploaded in a month. */
export function creatorMonth(
  terms: ProgramTerms,
  posts: readonly PostInput[],
  today: string,
): CreatorMonth {
  const lines = posts
    .map((p): PostLine => {
      const windowEnd = addDays(p.uploadDay, terms.bonusWindowDays);
      const eligible = !terms.postedOnOrAfter || p.uploadDay >= terms.postedOnOrAfter;
      const views = p.reading.views;
      return {
        videoId: p.videoId,
        platform: p.platform,
        handle: p.handle,
        caption: p.caption,
        url: p.url,
        uploadDay: p.uploadDay,
        windowEnd,
        windowOpen: windowEnd >= today,
        views,
        method: p.reading.method,
        source: p.reading.source,
        capturedAt: p.reading.capturedAt ?? null,
        unconfirmed: eligible && windowEnd < today && UNCONFIRMED_METHODS.has(p.reading.method),
        milestone: milestoneFor(views, terms.milestones),
        milestoneCents: eligible ? milestoneCents(views, terms.milestones) : 0,
        eligible,
      };
    })
    .sort(
      (a, b) =>
        b.milestoneCents - a.milestoneCents ||
        (b.views ?? -1) - (a.views ?? -1) ||
        (a.videoId < b.videoId ? -1 : 1),
    );
  return {
    posts: lines.length,
    earningPosts: lines.filter((l) => l.milestoneCents > 0).length,
    bonusCents: lines.reduce((n, l) => n + l.milestoneCents, 0),
    views: lines.reduce((n, l) => n + (l.views ?? 0), 0),
    openWindows: lines.filter((l) => l.eligible && l.windowOpen).length,
    unconfirmed: lines.filter((l) => l.unconfirmed).length,
    lines,
  };
}
