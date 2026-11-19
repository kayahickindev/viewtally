// Routing state for the tracking screens.
//
// What lives in the URL (so Back restores it): the metrics lens `from`/`to`,
// `platforms`, `sort`, `display` on Videos and Accounts; the collection `tab`;
// the creator `week`; the settings `tab`. Everything else (search text,
// advanced filters, the multi-level sort, every Overview filter) is in memory
// and resets on reload.

import { addDays } from "../shared/day-math";
import { PLATFORM_ORDER, toDay, type Platform } from "./format";

/** Every tracking screen lives under this prefix; `/` is the marketing site. */
export const TRACKING_BASE = "/tracking";

/** Where a signed-in member lands: the Overview. */
export const LANDING_PATH = TRACKING_BASE;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): v is string => typeof v === "string" && DAY_RE.test(v);

// ---- search schemas ------------------------------------------------------------

export interface LensSearch {
  from?: string;
  to?: string;
}

export interface VideosSearch extends LensSearch {
  platforms?: string;
  sort?: string;
  display?: "grid";
}

const VIDEO_SORT_IDS = [
  "account",
  "caption",
  "views",
  "likes",
  "comments",
  "engagementRate",
  "viralPerformance",
  "uploadDay",
] as const;

function lens(raw: Record<string, unknown>): LensSearch {
  // A lens needs both ends; a half lens is dropped rather than guessed.
  if (isDay(raw.from) && isDay(raw.to) && raw.from <= raw.to) return { from: raw.from, to: raw.to };
  return {};
}

export function validateLensSearch(raw: Record<string, unknown>): LensSearch {
  return lens(raw);
}

export function validateVideosSearch(raw: Record<string, unknown>): VideosSearch {
  const out: VideosSearch = lens(raw);
  const platforms = parsePlatforms(raw.platforms);
  if (platforms.length) out.platforms = platforms.join(",");
  if (typeof raw.sort === "string" && (VIDEO_SORT_IDS as readonly string[]).includes(raw.sort))
    out.sort = raw.sort;
  if (raw.display === "grid") out.display = "grid";
  return out;
}

/** "instagram,tiktok" (URL-decoded) to the known platforms, in the order written. */
export function parsePlatforms(raw: unknown): Platform[] {
  if (typeof raw !== "string" || !raw) return [];
  const known = new Set<string>(PLATFORM_ORDER);
  const out: Platform[] = [];
  for (const s of raw.split(",")) {
    const p = s.trim().toLowerCase();
    if (known.has(p) && !out.includes(p as Platform)) out.push(p as Platform);
  }
  return out;
}

export function formatPlatforms(platforms: readonly Platform[]): string | undefined {
  const known = platforms.filter((p) => PLATFORM_ORDER.includes(p));
  return known.length ? [...new Set(known)].join(",") : undefined;
}

const COLLECTION_TABS = ["collections_videos", "collections_accounts"] as const;
export type CollectionTab = (typeof COLLECTION_TABS)[number];

/** The tab, plus the Videos and Accounts tables' own URL state. */
export interface CollectionSearch extends VideosSearch {
  tab?: CollectionTab;
}

export function validateCollectionSearch(raw: Record<string, unknown>): CollectionSearch {
  const out: CollectionSearch = validateVideosSearch(raw);
  if ((COLLECTION_TABS as readonly unknown[]).includes(raw.tab)) out.tab = raw.tab as CollectionTab;
  return out;
}

export const SETTINGS_TABS = ["General", "Team"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/** A missing or unknown tab reads as General; links may leave `tab` out. */
export function validateSettingsSearch(raw: Record<string, unknown>): { tab?: SettingsTab } {
  return (SETTINGS_TABS as readonly unknown[]).includes(raw.tab)
    ? { tab: raw.tab as SettingsTab }
    : {};
}

// ---- ISO weeks (creators) ------------------------------------------------------

/** "2026-W44" for the UTC week holding `day`. */
export function isoWeek(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const thursday = new Date(d.getTime() + (3 - dow) * 86_400_000);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Monday of an ISO week, or null for a malformed value. */
export function isoWeekMonday(week: string): string | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const year = Number(m[1]);
  const n = Number(m[2]);
  if (n < 1 || n > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week1Monday = addDays(toDay(jan4), -((jan4.getUTCDay() + 6) % 7));
  const monday = addDays(week1Monday, (n - 1) * 7);
  return isoWeek(monday) === week ? monday : null;
}

/** "Week 44 · Oct 26 - Nov 1". */
export function weekLabel(week: string): string | null {
  const monday = isoWeekMonday(week);
  if (!monday) return null;
  const fmt = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  return `Week ${Number(week.slice(6))} · ${fmt(monday)} - ${fmt(addDays(monday, 6))}`;
}

/** Creators carry `week`; a bad one is dropped, and the page fills today's week on load. */
export function validateCreatorsSearch(raw: Record<string, unknown>): { week?: string } {
  return typeof raw.week === "string" && isoWeekMonday(raw.week) ? { week: raw.week } : {};
}

/** The week a creators page shows: the URL's, else today's. */
export function creatorsWeek(search: { week?: string }, today: string = toDay(new Date())): string {
  return search.week ?? isoWeek(today);
}

// ---- date presets --------------------------------------------------------------

export const RELATIVE_PRESETS = [
  "today",
  "yesterday",
  "last7",
  "last30",
  "lastMonth",
  "monthToDate",
  "yearToDate",
  "lastYear",
  "allTime",
] as const;
export type RelativePreset = (typeof RELATIVE_PRESETS)[number];

export const PRESET_LABEL: Record<RelativePreset, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last7: "Last 7 days",
  last30: "Last 30 days",
  lastMonth: "Last Month",
  monthToDate: "Month to Date",
  yearToDate: "Year to Date",
  lastYear: "Last Year",
  allTime: "All Time",
};

/** The KPI cards' range label ("Last 7 Days"). */
export const PRESET_CARD_LABEL: Record<RelativePreset, string> = {
  ...PRESET_LABEL,
  last7: "Last 7 Days",
  last30: "Last 30 Days",
};

/** The Videos calendar's Quick Presets. */
export const QUICK_PRESETS: readonly RelativePreset[] = ["last7", "last30", "yearToDate"];

/** How far back "All Time" reaches: today minus 2 years. */
const ALL_TIME_YEARS = 2;

/** Inclusive UTC day range for a preset, ending today (Last 7 days = 7 days with today). */
export function presetRange(preset: RelativePreset, today: string): { from: string; to: string } {
  const [y, m, d] = today.split("-").map(Number);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const d = addDays(today, -1);
      return { from: d, to: d };
    }
    case "last7":
      return { from: addDays(today, -6), to: today };
    case "last30":
      // Last 30 days starts 30 days back: 09/30 to 10/30.
      return { from: addDays(today, -30), to: today };
    case "lastMonth": {
      const end = addDays(firstOfMonth, -1);
      return { from: `${end.slice(0, 7)}-01`, to: end };
    }
    case "monthToDate":
      return { from: firstOfMonth, to: today };
    case "yearToDate":
      return { from: `${y}-01-01`, to: today };
    case "lastYear":
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case "allTime":
      return { from: toDay(new Date(Date.UTC(y - ALL_TIME_YEARS, m - 1, d))), to: today };
  }
}

/** The preset a range equals today, if any (to keep the select in step with the calendar). */
export function matchPreset(
  range: { from: string; to: string } | null,
  today: string,
): RelativePreset | null {
  if (!range) return null;
  return (
    RELATIVE_PRESETS.find((p) => {
      const r = presetRange(p, today);
      return r.from === range.from && r.to === range.to;
    }) ?? null
  );
}

/** The Overview default: Last 7 days ending today, rebuilt on every visit. */
export function overviewDefaultRange(today: string = toDay(new Date())) {
  return presetRange("last7", today);
}

// ---- browser storage (chart options, per browser) ------------------------------

/** The chart options' localStorage keys, all under the app's "vt." prefix. */
export const CHART_STORAGE_KEYS = {
  showDataLabels: "vt.chart.data-labels",
  forceDaily: "vt.chart.force-daily",
  labelMetrics: "vt.chart.label-metrics",
  showAllLabels: "vt.chart.all-labels",
  hiddenKpiMetrics: "vt.overview.hidden-kpis",
  /** The Videos calendar's "Save as Default", kept in this browser like the rest. */
  videosDefaultLens: "vt.videos.default-lens",
} as const;

export function readStored<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    if (value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full quota: the option just does not persist.
  }
}
