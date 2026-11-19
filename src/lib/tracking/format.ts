// Global display rules, built on the formula
// module's formatters so every screen formats a number the same way.

import { formatCompact, formatInteger, formatRate, formatRateStripped } from "./metrics";

export { formatCompact, formatInteger, formatRate, formatRateStripped };

/** An empty cell: the U+2014 dash glyph. */
export const EMPTY = "\u2014";

/** Counts in tooltips, detail panes and breakdowns: "36,140", "1,482,306". */
export function formatFull(n: number | null | undefined): string {
  return n == null ? EMPTY : formatInteger(n);
}

/**
 * formatFull for a count under a date lens. A range only goes below 0 when
 * the platform's own count fell by more than read-to-read noise,
 * so a negative one says so.
 */
export function formatLensFull(n: number | null | undefined): string {
  return n != null && n < 0
    ? `${formatFull(n)}: the count fell on the platform in this range`
    : formatFull(n);
}

/** Compact, or the empty glyph for a value the platform does not give. */
export function formatCompactOrEmpty(n: number | null | undefined): string {
  return n == null ? EMPTY : formatCompact(n);
}

/** Gains: "+417,236" (full) or "+7K" (compact). Negative keeps its minus. */
export function formatGain(n: number, compact = false): string {
  const body = compact ? formatCompact(Math.abs(n)) : formatInteger(Math.abs(n));
  return `${n < 0 ? "-" : "+"}${body}`;
}

/** Day-over-day change in the chart tooltip: "+28.3% vs yesterday". */
export function formatVsYesterday(today: number, yesterday: number): string | null {
  if (!yesterday) return null;
  const pct = ((today - yesterday) / yesterday) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% vs yesterday`;
}

/** Engagement rate: one decimal in tables, two in viral cards, the grid and sounds. */
export function formatEr(pct: number, where: "table" | "card" = "table"): string {
  return where === "card" ? `${pct.toFixed(2)}%` : formatRate(pct);
}

/**
 * Blue ER pill at 12% and over: a fixed bar, not the account's usual rate
 * (set from 400 rows). The second argument is ignored; it
 * stays so existing callers compile.
 */
export function isErHigh(videoEr: number, _accountEr?: number | null): boolean {
  return videoEr >= 12;
}

/**
 * Purple pills on Views and Viral Performance together, at 11x the account's
 * median and over (label "10x above usual": on at 11.58, off at 10.86).
 */
export function isViralHigh(multiplier: number): boolean {
  return multiplier >= 11;
}

// ---- dates -------------------------------------------------------------------
// Days are UTC ("YYYY-MM-DD"), the default organisation timezone. Formatting a
// day never shifts it into the viewer's local zone.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function dayParts(day: string): [string, string, string] {
  const [y, m, d] = day.slice(0, 10).split("-");
  return [y, m, d];
}

/** Tables, pickers and cards: "10/22/2026". */
export function formatDate(day: string | null | undefined): string {
  if (!day) return EMPTY;
  const [y, m, d] = dayParts(day);
  return `${m}/${d}/${y}`;
}

/** Chart axis: "10/22". */
export function formatAxisDate(day: string): string {
  const [, m, d] = dayParts(day);
  return `${m}/${d}`;
}

/** Chart tooltip: "Thursday, 10/22/2026". */
export function formatTooltipDate(day: string): string {
  const wd = WEEKDAYS[new Date(`${day.slice(0, 10)}T00:00:00Z`).getUTCDay()];
  return `${wd}, ${formatDate(day)}`;
}

/** A Date as its UTC day. */
export function toDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** A range's end as a UTC instant: "2026-10-28T23:59:59.999Z". */
export function rangeEndUtc(day: string): string {
  return `${day}T23:59:59.999Z`;
}

/** "17 minutes ago", "1 hour ago", "2 days ago"; "just now" under a minute. */
export function formatRelative(at: string | Date, now: Date = new Date()): string {
  const ms = now.getTime() - new Date(at).getTime();
  const units: [number, string][] = [
    [365 * 86_400_000, "year"],
    [30 * 86_400_000, "month"],
    [86_400_000, "day"],
    [3_600_000, "hour"],
    [60_000, "minute"],
  ];
  for (const [size, name] of units) {
    const n = Math.floor(ms / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

/** The grid card's corner: "Posted 18 hours ago". */
export function formatPosted(at: string | Date, now?: Date): string {
  return `Posted ${formatRelative(at, now)}`;
}

// ---- money ---------------------------------------------------------------------

/** "$1,955.00"; null is the empty glyph. */
export function formatMoney(dollars: number | null | undefined): string {
  if (dollars == null) return EMPTY;
  return dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

// ---- platforms -----------------------------------------------------------------

export type Platform = "tiktok" | "instagram" | "youtube" | "facebook" | "snapchat" | "x";

/** Toggle and icon order everywhere. */
export const PLATFORM_ORDER: readonly Platform[] = [
  "tiktok",
  "instagram",
  "youtube",
  "facebook",
  "snapchat",
  "x",
];

export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  snapchat: "Snapchat",
  x: "X",
};

/** The multi-select lists them alphabetically, with X as "Twitter / X". */
export const PLATFORM_MULTISELECT: readonly { value: Platform; label: string }[] = [
  { value: "facebook", label: "Facebook" },
  { value: "instagram", label: "Instagram" },
  { value: "snapchat", label: "Snapchat" },
  { value: "tiktok", label: "TikTok" },
  { value: "x", label: "Twitter / X" },
  { value: "youtube", label: "YouTube" },
];

/**
 * The Viral Performance text our screens show: "usual" at exactly 1.0x after
 * rounding to one decimal.
 */
export function viralLabel(multiplier: number): string {
  const r = Number(multiplier.toFixed(1));
  if (r < 1) return "Below the usual views";
  if (r === 1) return "Around the usual views";
  return `${Number((r - 1).toFixed(1))}x above usual`;
}

/** Cell tooltip: "69% fewer views than this account's median video". */
export function viralTooltip(multiplier: number): string {
  const pct = Math.round(Math.abs(multiplier - 1) * 100);
  const dir = multiplier < 1 ? "fewer" : "more";
  return `${pct}% ${dir} views than this account's median video`;
}
