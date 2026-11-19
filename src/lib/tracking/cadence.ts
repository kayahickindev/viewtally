// How often each video is read, by platform and age: the one definition the
// collector run (scripts/tracking/collect.ts), its schedule and the freshness
// tile all read.
//
// TikTok and Instagram videos of every age are read about every 12 hours and
// young videos, where the views move, more often, with one exception:
// Instagram reels past day 35 are read every 72 hours. Their views barely
// move, payouts read only day 30, which stays in the 12 h band
// (PAYOUT_READ_MAX_AGE_DAYS), and those reads were most of Instagram's credits.
//
// The collector is meant to run every 3 hours at :20 (COLLECT_HOURS, New York
// time). Every day boundary (video_daily, payouts, the day-30 read) is UTC.
// Each platform's tiers run at fixed hours so the day stays predictable:
// - 17:20 is light (TikTok's free full listing, Facebook's 35 days);
//   Instagram's 35 days and its full listing run at 02:20 and 14:20, the
//   full one every third day.
// - A tier whose last good run is overdue (a failed or missed slot) runs at
//   the next collect instead of waiting a whole cycle.
// - A scheduled slot is skipped when the same tier, or a wider one, read
//   recently and the tier's next slot still keeps its promise. So a tier with
//   fewer slots than its hours allow (every 72 h at 02:20 and 14:20) runs only
//   when its promise comes due.

import { CREDIT_FLOOR, LOW_CREDITS } from "./scrapecreators";
import { BRAND } from "../brand";

export type CadencePlatform = "tiktok" | "instagram" | "facebook";

interface CadenceTier {
  /** sync_runs.job of a run that reads this tier. */
  job: string;
  /** Videos uploaded within this many days; null reads every video. */
  windowDays: number | null;
  /** The longest gap between reads this tier promises. */
  everyHours: number;
  /** New York hours of the collect runs that read this tier. */
  atHours: number[];
  /** Hours an overdue tier never catches up in (it waits for the next slot instead). */
  noCatchUpAt?: number[];
}

const CADENCE_TZ = "America/New_York";
export const COLLECT_MINUTE = 20;
export const COLLECT_HOURS = [2, 5, 8, 11, 14, 17, 20, 23];

/** Narrowest tier first. A run reads the widest tier that is due. */
export const CADENCE: Record<CadencePlatform, CadenceTier[]> = {
  tiktok: [
    { job: "tiktok-young", windowDays: 7, everyHours: 3, atHours: COLLECT_HOURS },
    { job: "tiktok-full", windowDays: null, everyHours: 12, atHours: [5, 17] },
  ],
  instagram: [
    { job: "instagram-young", windowDays: 7, everyHours: 6, atHours: [8, 20] },
    // Day 30, which payouts read, stays on 12 h. Never at 17:20: that slot
    // is kept light (the young band only), so its run ends quickly.
    {
      job: "instagram-window",
      windowDays: 35,
      everyHours: 12,
      atHours: [2, 14],
      noCatchUpAt: [17],
    },
    // About 48 minutes. Its slots are the window's; repeatsRead skips all but
    // every third day's.
    {
      job: "instagram-full",
      windowDays: null,
      everyHours: 72,
      atHours: [2, 14],
      noCatchUpAt: [17],
    },
  ],
  facebook: [
    { job: "facebook-young", windowDays: 7, everyHours: 6, atHours: [11, 23] },
    { job: "facebook-window", windowDays: 35, everyHours: 12, atHours: [17] },
    { job: "facebook-full", windowDays: null, everyHours: 24, atHours: [5] },
  ],
};

/**
 * The oldest a video can be, in days since its upload time, at the end of
 * the day whose reading a payout fixes: upload day + 30 (the
 * program's window), where the upload day payouts use can fall up to 2 days
 * after uploaded_at's UTC day (vendor_upload_day), plus the
 * day itself. Each platform reads videos this old at least every 12 hours.
 */
export const PAYOUT_READ_MAX_AGE_DAYS = 30 + 2 + 1;

/** A tier this many hours past its promise runs at the next collect. */
export const CATCH_UP_SLACK_HOURS = 1.5;

/** Hours between collect slots. */
const SLOT_HOURS = 24 / COLLECT_HOURS.length;

/**
 * The default for the ScrapeCreators credits all collector runs may spend in
 * any 24 hours (SC_DAILY_CREDIT_BUDGET overrides it in the collector). At this
 * the collectors stop paid reads and log an ERROR, and the stopped run does
 * not count as a read (lastRunStarts), so a bug cannot drain the pack.
 */
export const DAILY_CREDIT_BUDGET = 2_500;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** The New York hour of `at`. */
export function localHour(at: Date): number {
  const h = new Intl.DateTimeFormat("en-US", {
    timeZone: CADENCE_TZ,
    hour: "numeric",
    hourCycle: "h23",
  }).format(at);
  return Number(h);
}

/** Every job a platform's runs use. */
export const platformJobs = (platform: CadencePlatform) => CADENCE[platform].map((t) => t.job);

const covers = (wide: CadenceTier, narrow: CadenceTier) =>
  wide.windowDays === null || (narrow.windowDays !== null && wide.windowDays >= narrow.windowDays);

/** The latest start among `tier` and the wider tiers that read it too, or null. */
function lastCovering(
  tiers: CadenceTier[],
  tier: CadenceTier,
  lastRuns: Partial<Record<string, Date | null>>,
): number | null {
  return tiers
    .filter((t) => covers(t, tier))
    .map((t) => lastRuns[t.job]?.getTime() ?? null)
    .reduce<number | null>((a, b) => (b === null ? a : a === null ? b : Math.max(a, b)), null);
}

/** Hours from `from` to the tier's next scheduled slot, if one comes within `limit` hours. */
function hoursToNextSlot(tier: CadenceTier, from: Date, limit: number): number | null {
  for (let h = SLOT_HOURS; h <= limit; h += SLOT_HOURS)
    if (tier.atHours.includes(localHour(new Date(from.getTime() + h * HOUR_MS)))) return h;
  return null;
}

/**
 * Whether the scheduled slot at `slotAt` would repeat a read: the
 * tier, or a wider one, started less than its hours ago (less the catch-up
 * slack, so a slot a few minutes early still runs), and the tier's next slot
 * still keeps the promise. The next slot comes no later than the overdue
 * catch-up would, so a skip never moves the tier off its hours.
 */
function repeatsRead(tier: CadenceTier, slotAt: Date, last: number | null): boolean {
  if (last === null) return false;
  const since = (slotAt.getTime() - last) / HOUR_MS;
  if (since >= tier.everyHours - CATCH_UP_SLACK_HOURS) return false;
  const limit = tier.everyHours + CATCH_UP_SLACK_HOURS + SLOT_HOURS - since;
  return hoursToNextSlot(tier, slotAt, limit) !== null;
}

/**
 * The tier a collect run starting at `slotAt` reads for this platform, or null
 * when none is due. `lastRuns` holds each job's last ok or partial start that
 * read all it planned; a wider run counts as a read of every narrower tier.
 * A tier runs at its hours unless that repeats a read (repeatsRead), and at
 * any other hour once overdue (except its noCatchUpAt hours).
 */
export function planTier(
  platform: CadencePlatform,
  slotAt: Date,
  lastRuns: Partial<Record<string, Date | null>>,
): CadenceTier | null {
  const tiers = CADENCE[platform];
  const hour = localHour(slotAt);
  // TikTok's day-30 pass runs inside a TikTok run at the UTC day's last
  // collect, so that slot never skips TikTok.
  const mustRun = platform === "tiktok" && lastCollectOfUtcDay(slotAt);
  for (const tier of [...tiers].reverse()) {
    const last = lastCovering(tiers, tier, lastRuns);
    if (tier.atHours.includes(hour)) {
      if (!mustRun && repeatsRead(tier, slotAt, last)) continue;
      return tier;
    }
    if (tier.noCatchUpAt?.includes(hour)) continue;
    if (
      last === null ||
      slotAt.getTime() - last > (tier.everyHours + CATCH_UP_SLACK_HOURS) * HOUR_MS
    )
      return tier;
  }
  return null;
}

/** The promised hours between reads for a video of this platform uploaded at `uploadedAt`. */
export function cadenceHours(platform: string, uploadedAt: string | null, now: Date): number {
  const tiers = CADENCE[platform as CadencePlatform];
  // A platform without a collector (YouTube) keeps a 12 hour promise.
  if (!tiers) return UNCOLLECTED_HOURS;
  const t = uploadedAt ? Date.parse(uploadedAt) : NaN;
  const ageDays = Number.isNaN(t) ? Infinity : (now.getTime() - t) / DAY_MS;
  return (
    tiers.find((tier) => tier.windowDays !== null && ageDays <= tier.windowDays)?.everyHours ??
    tiers[tiers.length - 1].everyHours
  );
}

const UNCOLLECTED_HOURS = 12;

/** A video counts as stale on the freshness tile past its band's promise plus this. */
const STALE_SLACK_HOURS = 1;

export function isStale(
  platform: string,
  uploadedAt: string | null,
  lastReadAt: string | null,
  now: Date,
): boolean {
  if (!lastReadAt) return true;
  const limit = (cadenceHours(platform, uploadedAt, now) + STALE_SLACK_HOURS) * HOUR_MS;
  return now.getTime() - Date.parse(lastReadAt) > limit;
}

/**
 * Whether the collect run starting at `slotAt` is its UTC day's last: payouts
 * read the day's last read at day 30, so that run reads day 30.
 * 17:20 New York in summer and winter time.
 */
export function lastCollectOfUtcDay(slotAt: Date): boolean {
  const day = slotAt.toISOString().slice(0, 10);
  const minute = HOUR_MS / 60;
  // The slot this run belongs to may have started a few minutes before slotAt.
  for (let t = Math.ceil((slotAt.getTime() + 30 * minute) / minute) * minute; ; t += minute) {
    const at = new Date(t);
    if (at.toISOString().slice(0, 10) !== day) return true;
    if (at.getUTCMinutes() === COLLECT_MINUTE && COLLECT_HOURS.includes(localHour(at)))
      return false;
  }
}

/**
 * The next collect run at or after `after` that reads `job`: its next slot
 * that does not repeat a read (repeatsRead), given each job's last good start.
 */
export function nextRunAt(
  job: string,
  after: Date,
  lastRuns: Partial<Record<string, Date | null>> = {},
): Date | null {
  const platform = (Object.keys(CADENCE) as CadencePlatform[]).find((p) =>
    CADENCE[p].some((t) => t.job === job),
  );
  if (!platform) return null;
  const tiers = CADENCE[platform];
  const tier = tiers.find((t) => t.job === job)!;
  const last = lastCovering(tiers, tier, lastRuns);
  const start = Math.ceil(after.getTime() / (HOUR_MS / 60)) * (HOUR_MS / 60);
  // Minute steps across the tier's hours and two days cover every slot, DST shifts included.
  for (let t = start; t < start + tier.everyHours * HOUR_MS + 2 * DAY_MS; t += HOUR_MS / 60) {
    const at = new Date(t);
    if (
      at.getUTCMinutes() === COLLECT_MINUTE &&
      tier.atHours.includes(localHour(at)) &&
      !repeatsRead(tier, at, last)
    )
      return at;
  }
  return null;
}

/**
 * Each job's latest run, when it ended ok or partial, as nextRunAt's
 * `lastRuns` (the freshness tile: `runs` holds each job's latest run).
 */
export function lastGoodStarts(
  runs: ReadonlyArray<{ job: string; status: string; startedAt: string }>,
): Record<string, Date> {
  const out: Record<string, Date> = {};
  for (const r of runs)
    if (r.status === "ok" || r.status === "partial") out[r.job] = new Date(r.startedAt);
  return out;
}

/** "TikTok: every 3 h to day 7, then every 12 h" and so on, for the tile. */
export function describeCadence(): string {
  const name: Record<CadencePlatform, string> = {
    tiktok: "TikTok",
    instagram: "Instagram",
    facebook: "Facebook",
  };
  return (Object.keys(CADENCE) as CadencePlatform[])
    .map((p) => {
      const parts = CADENCE[p].map((t, i, all) =>
        t.windowDays === null
          ? `${i ? "then " : ""}every ${t.everyHours} h`
          : `every ${t.everyHours} h to day ${t.windowDays}${i < all.length - 1 ? "," : ""}`,
      );
      return `${name[p]}: ${parts.join(" ")}`;
    })
    .join("; ");
}

// ---- Collector health ---------------------------------------------
//
// After every collect, each tracked account is checked against its cadence:
// an account is as fresh as its least recently read video, so "read at" means
// every video was read since. A failed or partial run, or a video past its
// band's promise plus CATCH_UP_SLACK_HOURS, is an ERROR on the run's
// collector-health row. When data is more than a day late and it is daytime in
// New York, the row also records one ALERT line a day (and the log prints it).

export const HEALTH_JOB = "collector-health";

/**
 * Whether the collectors must read a video, given the active account ids: every
 * single video, and the videos of an active account. A paused or archived
 * account's own videos are not read; a single video is, whatever its account's status.
 */
export const isTrackedVideo = (
  v: { tracking_mode: string; account_id: string | null },
  activeAccounts: Set<string>,
) => v.tracking_mode === "single" || Boolean(v.account_id && activeAccounts.has(v.account_id));

/** The day's alert is raised only when a video is more than this many hours past its promise. */
const ALERT_LATE_HOURS = 24;
/**
 * A video our collectors have not read for this long is reported as unread,
 * not late: the collectors never mark a deleted, private or archived video
 * removed, so it would otherwise alert every day for good. A broken
 * collector has alerted long before this.
 */
const UNREADABLE_HOURS = 7 * 24;
/** New York hours with no alert: from 22:00 to 08:00. */
const QUIET_FROM_HOUR = 22;
const QUIET_TO_HOUR = 8;
export interface HealthVideo {
  /** The video's id, when the caller has it. */
  id?: string;
  platform: string;
  /** null: a video tracked on its own (a single). */
  accountId: string | null;
  uploadedAt: string | null;
  firstSeenAt: string;
  /** Our collectors' last read (public or ScrapeCreators, any count); null if never. */
  lastReadAt: string | null;
  /** Set while the platform refuses our reads of it. */
  restricted?: {
    reason: string;
    /** The first refusal of this episode. */
    since: string;
    external: string;
    /** The latest read of each source that read it at all: own collectors, ig_graph, imported. */
    reads: Array<{ source: string; at: string }>;
  } | null;
}

/**
 * The longest gap between reads each fallback for a restricted video
 * promises. An imported history read (source imported, present only
 * where a workspace loads one daily) gets 24 hours plus 2 of slack. Our own
 * sources keep the video's cadence band.
 */
const FALLBACK_PROMISE_HOURS: Record<string, number> = { imported: 26 };

/** A restricted video's health: the read that keeps its promise, or none. */
interface RestrictedHealth {
  external: string;
  reason: string;
  since: string;
  /** The latest read within its source's promise; null when no source kept its promise. */
  readBy: { source: string; at: string } | null;
  /** The latest read of any source, for the ERROR line; null when nothing ever read it. */
  lastRead: { source: string; at: string } | null;
}

/** The promise of `source` for this video, in hours, slack included. */
function sourcePromiseHours(source: string, v: HealthVideo, now: Date): number {
  return (
    FALLBACK_PROMISE_HOURS[source] ??
    cadenceHours(v.platform, v.uploadedAt, now) + CATCH_UP_SLACK_HOURS
  );
}

/** Which read, if any, keeps a restricted video within its promise. */
function restrictedHealth(v: HealthVideo, now: Date): RestrictedHealth | null {
  const r = v.restricted;
  if (!r) return null;
  const reads = [...r.reads].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const readBy =
    reads.find(
      (x) => (now.getTime() - Date.parse(x.at)) / HOUR_MS <= sourcePromiseHours(x.source, v, now),
    ) ?? null;
  return {
    external: r.external,
    reason: r.reason,
    since: r.since,
    readBy,
    lastRead: reads[0] ?? null,
  };
}

export interface HealthAccount {
  id: string;
  handle: string;
  platform: string;
}

interface AccountHealth {
  platform: string;
  /** "@handle", or "singles" for the videos tracked one by one. */
  name: string;
  videos: number;
  /** The least recent read of any of its videos: every video was read since. */
  readAt: string | null;
  /** Videos past their band's promise plus CATCH_UP_SLACK_HOURS. */
  overdue: number;
  /** Hours the latest video is past its promise; 0 when none is. */
  lateHours: number;
  /** Videos our collectors have never read (restricted, or gone before tracking); not counted above. */
  neverRead: number;
  /** Videos unread for UNREADABLE_HOURS or more (likely deleted or private); not counted above. */
  unreadable: number;
  /**
   * Videos the platform refuses us, each with the read that keeps
   * it within a promise or none. Not counted in overdue, neverRead or
   * unreadable: healthReport gives each its own WARN or ERROR line.
   */
  restricted: RestrictedHealth[];
}

export interface RunOutcome {
  job: string;
  runId?: number;
  status: string;
  errors: string[];
}

/** Each tracked account's freshness against cadence.ts, most late first. */
export function accountHealth(
  accounts: HealthAccount[],
  videos: HealthVideo[],
  now: Date,
): AccountHealth[] {
  const name = new Map(accounts.map((a) => [a.id, `@${a.handle}`]));
  const groups = new Map<string, AccountHealth>();
  for (const v of videos) {
    if (!CADENCE[v.platform as CadencePlatform]) continue;
    const label = v.accountId === null ? "singles" : name.get(v.accountId);
    if (!label) continue;
    const k = `${v.platform}|${label}`;
    const g = groups.get(k) ?? {
      platform: v.platform,
      name: label,
      videos: 0,
      readAt: null,
      overdue: 0,
      lateHours: 0,
      neverRead: 0,
      unreadable: 0,
      restricted: [],
    };
    groups.set(k, g);
    g.videos += 1;
    const restricted = restrictedHealth(v, now);
    if (restricted) {
      g.restricted.push(restricted);
      continue;
    }
    if (!v.lastReadAt) {
      g.neverRead += 1;
      continue;
    }
    const age = (now.getTime() - Date.parse(v.lastReadAt)) / HOUR_MS;
    if (age >= UNREADABLE_HOURS) {
      g.unreadable += 1;
      continue;
    }
    if (!g.readAt || v.lastReadAt < g.readAt) g.readAt = v.lastReadAt;
    const late = age - cadenceHours(v.platform, v.uploadedAt, now);
    if (late > CATCH_UP_SLACK_HOURS) g.overdue += 1;
    g.lateHours = Math.max(g.lateHours, late);
  }
  return [...groups.values()].sort(
    (a, b) => b.lateHours - a.lateHours || (a.platform + a.name < b.platform + b.name ? -1 : 1),
  );
}

/**
 * When an account or tile was last refreshed, by our own reads: as
 * fresh as its least recently read video, the readAt accountHealth logs.
 * Videos never read by us, or unread for UNREADABLE_HOURS (likely deleted),
 * are left out; when that leaves none, the latest read of any. Null: never read.
 */
export function leastRecentRead(lastReads: Array<string | null>, now: Date): string | null {
  let least: string | null = null;
  let latest: string | null = null;
  for (const at of lastReads) {
    if (!at) continue;
    if (!latest || Date.parse(at) > Date.parse(latest)) latest = at;
    if ((now.getTime() - Date.parse(at)) / HOUR_MS >= UNREADABLE_HOURS) continue;
    if (!least || Date.parse(at) < Date.parse(least)) least = at;
  }
  return least ?? latest;
}

const hours = (h: number) => `${Math.round(h)} h`;
const utc = (iso: string) =>
  `${new Date(Date.parse(iso)).toISOString().slice(0, 16).replace("T", " ")}Z`;

/** A run error that means an account's videos went unread: its listing failed or came back short. */
const missedListing = (e: string) =>
  !e.startsWith("crosspost ") && /^@?\S+ listing(: | incomplete: \d+ of \d+)/.test(e);

/**
 * The lines for a collect's health row. ERROR: a failed run, a partial run
 * whose listing failed or came back short, and each account with videos past
 * their promise. Other partial runs (one profile page, one re-read) are a
 * plain note, so the row is red only when data went unread. `alert` is the day's alert, set only
 * outside the quiet hours when a video is more than ALERT_LATE_HOURS late or `credits` is within
 * RUNWAY_ALERT_DAYS of the floor or under it; the credit cause then leads.
 */
export function healthReport(
  runs: RunOutcome[],
  health: AccountHealth[],
  now: Date,
  credits: CreditRunway | null = null,
): { errors: string[]; alert: string | null } {
  // First, so the 200-line cap never drops the balance the next collect reads.
  const errors: string[] = credits ? creditLines(credits) : [];
  for (const r of runs) {
    if (r.status === "ok") continue;
    const missed = r.errors.filter(missedListing);
    const serious = r.status === "failed" || missed.length > 0;
    const first = (missed[0] ?? r.errors[0]) ? `; first: ${missed[0] ?? r.errors[0]}` : "";
    errors.push(
      `${serious ? "ERROR" : "note:"} ${r.job}${r.runId ? ` run ${r.runId}` : ""} ${r.status}: ${r.errors.length} errors${first}`.slice(
        0,
        500,
      ),
    );
  }
  for (const a of health) {
    // A restricted video is never dropped: read by a source within that
    // source's promise it is a WARN naming the reel, the source and the time;
    // read by none, an ERROR, however long the restriction lasts.
    for (const r of a.restricted) {
      const head = `${a.platform} ${a.name}: reel ${r.external} ${r.reason} since ${utc(r.since)}`;
      errors.push(
        r.readBy
          ? `WARN ${head}, read by ${r.readBy.source} at ${utc(r.readBy.at)}`
          : `ERROR ${head}, no source read it within its promise (last read: ${
              r.lastRead ? `${r.lastRead.source} at ${utc(r.lastRead.at)}` : "never"
            })`,
      );
    }
    // A video gone for good is a note; a whole account going quiet is not.
    if (a.unreadable && (a.unreadable * 2 >= a.videos || !a.readAt))
      errors.push(
        `ERROR ${a.platform} ${a.name}: ${a.unreadable} of ${a.videos} videos unread for 7 days or more`,
      );
    if (!a.overdue) continue;
    errors.push(
      `ERROR ${a.platform} ${a.name}: ${a.overdue} of ${a.videos} videos past their read promise, the latest ${hours(a.lateHours)} late`,
    );
  }
  const worst = health.filter((a) => a.lateHours > ALERT_LATE_HOURS);
  const hour = localHour(now);
  const quiet = hour >= QUIET_FROM_HOUR || hour < QUIET_TO_HOUR;
  const behind = worst.length
    ? `${BRAND.name} collectors are more than a day behind: ${worst
        .slice(0, 3)
        .map((a) => `${a.platform} ${a.name} (${a.overdue} videos, ${hours(a.lateHours)} late)`)
        .join(
          ", ",
        )}${worst.length > 3 ? ` and ${worst.length - 3} more` : ""}. Check the collector log.`
    : null;
  // The cause leads: reads stopped at the floor, or the floor is near.
  const lead = credits ? creditAlert(credits) : null;
  const alert = quiet ? null : lead && behind ? `${lead}. ${behind}` : (lead ?? behind);
  return { errors, alert };
}

// ---- ScrapeCreators credit runway ----------------------------------
//
// Below CREDIT_FLOOR the collector stops paid reads (scrapecreators.ts), and
// on 2026-11-03 it did so with no warning ahead. Each health row now records
// the latest balance on a line of its own, and the health step reads the
// last days of runs: their credits give the burn, and a LOW CREDITS error or
// a recorded line gives the balance. Seven days or fewer to the floor is a
// WARN on the row; three or fewer, or under it, is the day's alert.

/** Days of runs the health step reads for the burn and the stop's start. */
export const CREDIT_LOOKBACK_DAYS = 8;
/** The burn is measured over this many days of runs. */
const BURN_DAYS = 3;
/** A WARN on the health row at this many days to the floor or fewer. */
const RUNWAY_WARN_DAYS = 7;
/** The day's alert at this many days to the floor or fewer. */
const RUNWAY_ALERT_DAYS = 3;
const TOP_UP = "top up at app.scrapecreators.com/billing";

/** A sync_runs row as the runway reads it (creditRuns, run-planning.ts). */
export interface CreditRun {
  job: string;
  startedAt: string;
  credits: number;
  errors: string[];
}

export interface CreditRunway {
  /** The latest balance read, or null when none is on record. */
  balance: number | null;
  floor: number;
  /**
   * Credits a day: the larger of the average over BURN_DAYS and the last
   * day, so a rising burn counts. Null under a day of runs since a stop ended.
   */
  perDay: number | null;
  /** Days to the floor: 0 under it, null with no balance or no burn. */
  daysLeft: number | null;
  /** When the runs the floor stopped began, while under it. */
  stoppedSince: string | null;
}

const BALANCE = /ScrapeCreators (?:balance|credits) (\d[\d,]*)/;

/** The lowest balance a row's lines name (a LOW CREDITS error or a runway line), or null. */
export function balanceIn(errors: readonly string[]): number | null {
  let least: number | null = null;
  for (const e of errors) {
    const m = BALANCE.exec(e);
    if (!m) continue;
    const n = Number(m[1].replace(/,/g, ""));
    if (least === null || n < least) least = n;
  }
  return least;
}

const lowCredits = (r: CreditRun) => r.errors.some((e) => e.includes(LOW_CREDITS));

/**
 * The runway from the last CREDIT_LOOKBACK_DAYS of runs. `read` is the
 * balance this collect's own calls reported; without one, the newest row
 * that names a balance gives it. The burn counts only runs after the last
 * run the floor stopped: a stopped run spends next to nothing, so a window
 * holding one would read a top-up as months of runway.
 */
export function creditRunway(opts: {
  runs: readonly CreditRun[];
  read: number | null;
  now: Date;
  floor?: number;
}): CreditRunway {
  const { now, floor = CREDIT_FLOOR } = opts;
  const runs = [...opts.runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  let balance = opts.read;
  for (const r of runs) {
    if (balance !== null) break;
    balance = balanceIn(r.errors);
  }
  const reads = runs.filter((r) => r.job !== HEALTH_JOB);
  const lastStop = reads.find(lowCredits);
  const from = Math.max(
    now.getTime() - BURN_DAYS * DAY_MS,
    lastStop ? Date.parse(lastStop.startedAt) : -Infinity,
  );
  const spent = (since: number) =>
    reads.filter((r) => Date.parse(r.startedAt) > since).reduce((n, r) => n + r.credits, 0);
  const span = (now.getTime() - from) / DAY_MS;
  const perDay = span < 1 ? null : Math.max(spent(from) / span, spent(now.getTime() - DAY_MS));
  const under = balance !== null && balance < floor;
  // Since the first reading under the floor after the last one at or above it.
  // Not the LOW CREDITS errors: a fresh client spends one call before it
  // learns the balance, so a stopped run can carry none (a 404 on 2026-11-07).
  let stoppedSince: string | null = null;
  if (under)
    for (const r of runs) {
      const read = balanceIn(r.errors);
      if (read === null) continue;
      if (read >= floor) break;
      stoppedSince = r.startedAt;
    }
  const daysLeft = balance === null ? null : under ? 0 : perDay ? (balance - floor) / perDay : null;
  return { balance, floor, perDay, daysLeft, stoppedSince };
}

const n0 = (n: number) => Math.round(n).toLocaleString("en-US");
const daysText = (d: number) => `${d.toFixed(1)} days`;

/** The one wording of the stop and the runway: the health row's line and the alert's lead. */
function creditText(c: CreditRunway): string | null {
  if (c.balance === null) return null;
  const head = `ScrapeCreators credits ${n0(c.balance)}`;
  if (c.balance < c.floor)
    return `${head} under the ${n0(c.floor)} floor${
      c.stoppedSince ? ` since ${utc(c.stoppedSince)}` : ""
    }: Instagram and Facebook reads stopped; ${TOP_UP}`;
  if (c.daysLeft !== null && c.perDay !== null && c.daysLeft <= RUNWAY_WARN_DAYS)
    return `${head}: ${daysText(c.daysLeft)} to the ${n0(c.floor)} floor at ${n0(c.perDay)} a day, then Instagram and Facebook reads stop; ${TOP_UP}`;
  return null;
}

/**
 * The health row's credit line: ERROR under the floor, WARN within
 * RUNWAY_WARN_DAYS of it, else a note that records the balance.
 */
export function creditLines(c: CreditRunway): string[] {
  if (c.balance === null) return [];
  const text = creditText(c);
  if (text) return [`${c.balance < c.floor ? "ERROR" : "WARN"} ${text}`];
  const burn =
    c.perDay === null
      ? "the burn is measured after a day of runs since the last stop"
      : `${n0(c.perDay)} a day`;
  const left = c.daysLeft === null ? "" : `, ${daysText(c.daysLeft)} to the ${n0(c.floor)} floor`;
  return [`note: ScrapeCreators credits ${n0(c.balance)}, ${burn}${left}`];
}

/** The alert's lead: under the floor, or RUNWAY_ALERT_DAYS or fewer to it. */
export function creditAlert(c: CreditRunway): string | null {
  if (c.daysLeft === null || c.daysLeft > RUNWAY_ALERT_DAYS) return null;
  return creditText(c);
}
