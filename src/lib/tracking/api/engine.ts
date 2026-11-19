// The tracking data API: every /api/v1 endpoint, computed from a
// TrackingSource with the formulas in ../metrics.ts. Routes in
// src/routes/api/v1 call these after checking workspace membership.

import { addDays } from "../../shared/day-math";
import { NotFound } from "../../shared/not-found";
import * as M from "../metrics";
import { BadRequest, compareBy, inScope, singleGroupId, type SortKey } from "./scope";
import type {
  AccountMeta,
  AccountRow,
  Day30Reading,
  Day30Unknown,
  DayRow,
  Platform,
  Range,
  ReadsAsOf,
  RunInfo,
  Scope,
  TrackingSource,
  Values,
  VideoMeta,
  VideoRow,
} from "./types";
import { allowedThumbnailUrl } from "../thumbnails";
import {
  describeCadence,
  isStale,
  isTrackedVideo,
  lastGoodStarts,
  leastRecentRead,
  nextRunAt,
} from "../cadence";

/**
 * The thumbnail a row shows: our stored copy, else the platform's link, but
 * only from an allowed image host (thumbnail_source_url is member-editable).
 */
export function thumbnailFor(
  storedLink: string | null | undefined,
  sourceUrl: string | null | undefined,
): string | null {
  if (storedLink) return storedLink;
  return sourceUrl && allowedThumbnailUrl(sourceUrl) ? sourceUrl : null;
}

const key = (id: string, day: string) => `${id}|${day}`;

/** The counts every row sums and sorts on (viewsIgOnly rides along). */
type Metric = Exclude<keyof Values, "viewsIgOnly">;

const emptyValues = (platform: Platform): Values => ({
  views: 0,
  likes: 0,
  comments: 0,
  shares: platform === "instagram" ? null : 0,
  saves: platform === "instagram" ? null : 0,
});

function toValues(row: DayRow | undefined, platform: Platform): Values {
  if (!row) return emptyValues(platform);
  const { views, likes, comments, shares, saves, viewsIgOnly } = row;
  return {
    views,
    likes,
    comments,
    shares,
    saves,
    ...(viewsIgOnly !== undefined ? { viewsIgOnly } : {}),
  };
}

/**
 * Views never come back down on the platform, so a fall within 1% of the
 * start is read-to-read noise (TikTok's public page shows 14,137 as 14.1K;
 * two sources a few views apart) and reads 0.
 */
export const VIEWS_NOISE = 0.01;

/**
 * Likes, comments, shares and saves do fall (unlikes, deleted comments), so
 * only the public page's rounding is noise: 0.1K steps from 10K.
 */
const roundingStep = (n: number) => (n >= 10_000 ? 100 : 0);

/**
 * row(to) - row(from - 1) per metric; unknown on either side stays
 * unknown. A fall within read noise (VIEWS_NOISE, roundingStep) reads 0; a
 * larger one is the platform's count falling and stays negative.
 */
export function rangeOf(to: Values, before: DayRow | undefined): Values {
  const sub = (a: number | null, b: number | null | undefined, noise: (b: number) => number) => {
    if (a == null) return null;
    if (!before) return a;
    if (b == null) return null;
    const d = a - b;
    return d < 0 && -d <= noise(b) ? 0 : d;
  };
  return {
    views: sub(to.views, before?.views ?? 0, (b) => b * VIEWS_NOISE)!,
    likes: sub(to.likes, before?.likes, roundingStep),
    comments: sub(to.comments, before?.comments, roundingStep),
    shares: sub(to.shares, before?.shares, roundingStep),
    saves: sub(to.saves, before?.saves, roundingStep),
  };
}

/** likes + comments + shares + saves; a metric the platform does not give adds nothing. */
export function engagementOf(v: Values): number {
  return (v.likes ?? 0) + (v.comments ?? 0) + (v.shares ?? 0) + (v.saves ?? 0);
}

export function engagementRateOf(v: Values): number {
  return v.views ? (engagementOf(v) / v.views) * 100 : 0;
}

/**
 * The Viral Performance label: the multiplier rounded to one decimal, "usual"
 * at exactly 1.0x and "1x above usual" at 2.0x.
 */
export function viralLabel(multiplier: number): string {
  const r = Number(multiplier.toFixed(1));
  if (r < 1) return "Below the usual views";
  if (r === 1) return "Around the usual views";
  const more = (r - 1).toFixed(1);
  return `${more.endsWith(".0") ? more.slice(0, -2) : more}x above usual`;
}

function sumNullable(xs: (number | null)[]): number | null {
  return xs.some((x) => x != null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null;
}

const minIso = (xs: (string | null)[]) =>
  xs.reduce<string | null>((m, x) => (x && (!m || Date.parse(x) < Date.parse(m)) ? x : m), null);

const VIDEO_SORT_FIELDS = [
  "views",
  "likes",
  "comments",
  "shares",
  "saves",
  "engagement",
  "engagementRate",
  "uploadDay",
  "lastRefreshedAt",
  "firstSeenAt",
  "lengthSec",
  "outlierMultiplier",
  "username",
  "platform",
  "caption",
] as const;
export const videoSortFields: readonly string[] = VIDEO_SORT_FIELDS;
export const defaultVideoSort: SortKey[] = [{ field: "uploadDay", desc: true }];

const ACCOUNT_SORT_FIELDS = [
  "views",
  "likes",
  "comments",
  "shares",
  "saves",
  "engagement",
  "engagementRate",
  "videosTracked",
  "avgViewsPerVideo",
  "meanViews",
  "medianViews",
  "mostViewed",
  "percentOutperform10x",
  "percentOutperform25x",
  "followers",
  "lastRefreshedAt",
  "username",
  "platform",
] as const;
export const accountSortFields: readonly string[] = ACCOUNT_SORT_FIELDS;
export const defaultAccountSort: SortKey[] = [{ field: "lastRefreshedAt", desc: true }];

interface Lensed {
  meta: VideoMeta;
  values: Values;
  lifetimeViews: number;
  multiplier: number;
}

/**
 * Why a day-30 reading is not a count at the end of day 30, or
 * null when it is one. Only a reading taken after day 30 with none before it
 * (backfill), or no reading at all, is unknown: `carried` and `interpolated`
 * rest on a read on or before day 30.
 */
export function day30Unknown(r: Day30Reading | undefined): Day30Unknown | null {
  if (r?.method === "backfill")
    return { reason: "first_read_after_day_30", firstReadAt: r.firstReadAt ?? null };
  if (r?.method === "missing") return { reason: "no_reading", firstReadAt: null };
  return null;
}

export type TrackingApi = ReturnType<typeof createTrackingApi>;

export function createTrackingApi(source: TrackingSource) {
  const { today } = source;
  const catalogs = new Map<string, ReturnType<TrackingSource["catalog"]>>();
  const catalog = (range?: Range) => {
    const k = range ? `${range.from}|${range.to}` : "";
    if (!catalogs.has(k)) catalogs.set(k, source.catalog(range));
    return catalogs.get(k)!;
  };

  let lifetimeP: Promise<Map<string, Values>> | undefined;
  /** Every video's lifetime counts: its daily row for today. */
  const lifetime = () =>
    (lifetimeP ??= catalog().then(async ({ videos }) => {
      const rows = await source.rowsAt(videos.map((v) => [v.id, today] as const));
      return new Map(videos.map((v) => [v.id, toValues(rows.get(key(v.id, today)), v.platform)]));
    }));

  /**
   * Counts as of each video's day 30, on the payouts' basis:
   * views are source.day30's reading, the one the Views at Day 30
   * column and the payouts show, so the lens, its sort and its filters never
   * disagree with them. The other counts are the daily row of that reading's
   * day. A video whose window is still open reads today's row. A video with
   * no count at day 30 (a reading taken after it, none, or no upload day to
   * count from) goes in `unknown` and is never shown its lifetime views as
   * day 30.
   */
  async function day30Lens(
    videos: VideoMeta[],
  ): Promise<{ values: Map<string, Values>; unknown: Map<string, Day30Unknown> }> {
    const readings = await source.day30(videos.map((v) => v.id));
    const target = (v: VideoMeta) => {
      const r = readings.get(v.id);
      return r && r.method !== "pending" ? r.targetDay : today;
    };
    const rows = await source.rowsAt(videos.map((v) => [v.id, target(v)] as const));
    const unknown = new Map<string, Day30Unknown>();
    const values = new Map<string, Values>();
    for (const v of videos) {
      const r = readings.get(v.id);
      // No reading at all: no upload day, so no day 30.
      const why = r ? day30Unknown(r) : { reason: "no_reading" as const, firstReadAt: null };
      if (why) unknown.set(v.id, why);
      const row = toValues(rows.get(key(v.id, target(v))), v.platform);
      values.set(
        v.id,
        r && r.method !== "pending" && r.views !== null ? { ...row, views: r.views } : row,
      );
    }
    return { values, unknown };
  }

  /** Counts under the lens: lifetime, or row(to) - row(from - 1) for a range. */
  async function lens(videos: VideoMeta[], range?: Range): Promise<Map<string, Values>> {
    if (!range) {
      const life = await lifetime();
      return new Map(videos.map((v) => [v.id, life.get(v.id)!]));
    }
    const before = addDays(range.from, -1);
    // Both ends on the platform's basis.
    const pairs = videos.flatMap((v) => [[v.id, range.to] as const, [v.id, before] as const]);
    const rows = await (source.lensRowsAt ? source.lensRowsAt(pairs) : source.rowsAt(pairs));
    return new Map(
      videos.map((v) => [
        v.id,
        rangeOf(toValues(rows.get(key(v.id, range.to)), v.platform), rows.get(key(v.id, before))),
      ]),
    );
  }

  /** The multiplier's base: the account's median views, or for single videos the median of the same handle's singles. */
  const groupOf = (v: VideoMeta) => v.accountId ?? singleGroupId(v);
  let mediansP: Promise<Map<string, number>> | undefined;
  const medians = () =>
    (mediansP ??= Promise.all([catalog(), lifetime()]).then(([{ videos }, life]) => {
      const groups = new Map<string, number[]>();
      for (const v of videos) {
        const g = groupOf(v);
        groups.set(g, [...(groups.get(g) ?? []), life.get(v.id)!.views]);
      }
      return new Map([...groups].map(([g, xs]) => [g, M.median(xs)]));
    }));

  async function scoped(scope: Scope): Promise<VideoMeta[]> {
    const { videos } = await catalog();
    return videos.filter((v) => inScope(v, scope));
  }

  async function lensed(
    videos: VideoMeta[],
    range?: Range,
    lensValues: Promise<Map<string, Values>> = lens(videos, range),
  ): Promise<Lensed[]> {
    const [values, life, med] = await Promise.all([lensValues, lifetime(), medians()]);
    return videos.map((meta) => {
      const lifetimeViews = life.get(meta.id)!.views;
      return {
        meta,
        values: values.get(meta.id)!,
        lifetimeViews,
        multiplier: M.outlierMultiplier(lifetimeViews, med.get(groupOf(meta)) ?? 0),
      };
    });
  }

  /** Full rows for a page: adds increase_Nd and day 30 (the payouts reading). */
  async function videoRows(items: Lensed[], range?: Range): Promise<VideoRow[]> {
    const pairs: [string, string][] = [];
    for (const { meta } of items) {
      const refreshDay = meta.lastRefreshedAt?.slice(0, 10);
      if (refreshDay)
        for (const n of [1, 7, 14, 30]) pairs.push([meta.id, addDays(refreshDay, -n)]);
      // A range's lens rows carry no Instagram-only count: its daily rows do.
      if (range && meta.platform === "instagram")
        pairs.push([meta.id, range.to], [meta.id, addDays(range.from, -1)]);
    }
    const paths = items.flatMap((i) => (i.meta.thumbnailPath ? [i.meta.thumbnailPath] : []));
    const [rows, d30s, links] = await Promise.all([
      source.rowsAt(pairs),
      source.day30(items.map((i) => i.meta.id)),
      paths.length && source.thumbnailLinks
        ? source.thumbnailLinks(paths)
        : Promise.resolve(new Map<string, string>()),
    ]);
    // A stored copy that cannot be signed falls back to the video's link,
    // read now: the catalog's may be older for such a video.
    const unsigned = items.flatMap(({ meta }) =>
      meta.thumbnailPath && !links.get(meta.thumbnailPath) ? [meta.id] : [],
    );
    const sources =
      unsigned.length && source.thumbnailSources ? await source.thumbnailSources(unsigned) : null;
    return items.map(({ meta, values, lifetimeViews, multiplier }) => {
      const refreshDay = meta.lastRefreshedAt?.slice(0, 10);
      const inc = (n: number) =>
        refreshDay
          ? M.percentIncrease(
              lifetimeViews,
              rows.get(key(meta.id, addDays(refreshDay, -n)))?.views ?? 0,
            )
          : 0;
      const shown: Values = { ...values, likes: meta.flags.hiddenStats ? null : values.likes };
      // Instagram's own count of the reading shown; under a range,
      // row(to) - row(from - 1) as rangeOf takes views.
      const igOnly = (): number | null => {
        if (meta.platform !== "instagram") return null;
        if (!range) return values.viewsIgOnly ?? null;
        const to = rows.get(key(meta.id, range.to))?.viewsIgOnly ?? null;
        const before = rows.get(key(meta.id, addDays(range.from, -1)));
        if (to === null || !before) return to;
        if (before.viewsIgOnly == null) return null;
        const d = to - before.viewsIgOnly;
        return d < 0 && -d <= before.viewsIgOnly * VIEWS_NOISE ? 0 : d;
      };
      return {
        id: meta.id,
        platform: meta.platform,
        url: meta.url,
        caption: meta.caption,
        account: { id: meta.accountId, username: meta.username },
        uploadDay: meta.uploadDay,
        firstSeenAt: meta.firstSeenAt,
        lastRefreshedAt: meta.lastRefreshedAt,
        lengthSec: meta.lengthSec,
        sound: meta.sound,
        trackingMode: meta.trackingMode,
        flags: meta.flags,
        views: shown.views,
        viewsIgOnly: igOnly(),
        likes: shown.likes,
        comments: shown.comments ?? 0,
        shares: shown.shares,
        saves: shown.saves,
        engagement: engagementOf(shown),
        engagementRate: engagementRateOf(shown),
        metricsFrom: range?.from ?? null,
        metricsTo: range?.to ?? null,
        outlierMultiplier: multiplier,
        viralLabel: viralLabel(multiplier),
        increase: { "1d": inc(1), "7d": inc(7), "14d": inc(14), "30d": inc(30) },
        // A reading taken after day 30 is the lifetime count, not day 30's.
        day30: day30Unknown(d30s.get(meta.id)) ? null : (d30s.get(meta.id)?.views ?? null),
        day30Unknown: day30Unknown(d30s.get(meta.id)),
        thumbnailUrl: thumbnailFor(
          meta.thumbnailPath ? links.get(meta.thumbnailPath) : null,
          sources?.has(meta.id) ? sources.get(meta.id) : meta.thumbnailSourceUrl,
        ),
        collectionIds: meta.collectionIds,
      };
    });
  }

  const videoField = (i: Lensed, f: string): unknown => {
    switch (f) {
      case "engagement":
        return engagementOf(i.values);
      case "engagementRate":
        return engagementRateOf(i.values);
      case "outlierMultiplier":
        return i.multiplier;
      case "username":
        return i.meta.username.toLowerCase();
      case "caption":
        // Empty captions sort last either way, like nulls.
        return i.meta.caption?.trim().toLowerCase() || null;
      case "uploadedAt":
        return i.meta.uploadedAt ?? null;
      case "id":
      case "uploadDay":
      case "lastRefreshedAt":
      case "firstSeenAt":
      case "lengthSec":
      case "platform":
        return i.meta[f];
      default:
        return i.values[f as Metric];
    }
  };

  // ---- overview ----------------------------------------------------------------

  /** GET /overview/series: cumulative rows from the day before the range to its end. */
  async function series(scope: Scope) {
    const videos = await scoped(scope);
    const uploads = new Map<string, number>();
    for (const v of videos)
      if (v.uploadDay) uploads.set(v.uploadDay, (uploads.get(v.uploadDay) ?? 0) + 1);
    const earliest = [...uploads.keys()].sort()[0] ?? today;
    const from = scope.range?.from ?? earliest;
    const to = scope.range?.to ?? today;
    const first = addDays(from, -1);
    const ids = videos.map((v) => v.id);
    // A range of any length reads on the platform's basis; all
    // time stays as stored. Since the lens store a long range costs
    // about what stored totals cost (365 days, 2.2 s against 2.0 s).
    const onLens = scope.range && source.lensTotals;
    const totals = await (onLens
      ? source.lensTotals!(ids, first, to)
      : source.totals(ids, first, to));
    let tracked = videos.filter((v) => v.uploadDay && v.uploadDay < first).length;
    return totals.map((t) => {
      const up = uploads.get(t.day) ?? 0;
      tracked += up;
      return { ...t, engagement: engagementOf(t), uploads: up, tracked };
    });
  }

  const CARD_KEYS = ["views", "likes", "comments", "shares", "saves", "engagement"] as const;

  /** GET /overview/summary: KPI cards and Metrics Breakdown. */
  async function summary(scope: Scope) {
    const rows = await series(scope);
    const first = rows[0],
      last = rows[rows.length - 1];
    const days = rows.length - 1;
    const gain = (k: (typeof CARD_KEYS)[number]) =>
      last[k] == null ? null : (last[k] as number) - ((first[k] as number | null) ?? 0);
    const cards = Object.fromEntries(
      CARD_KEYS.map((k) => {
        const g = gain(k);
        return [k, { value: g, display: g == null ? "–" : M.formatCompact(g) }];
      }),
    );
    const per = (mult: number) =>
      Object.fromEntries(
        CARD_KEYS.map((k) => {
          const g = gain(k);
          const v = g == null || !days ? null : (g / days) * mult;
          return [k, { value: v, display: v == null ? "–" : M.formatInteger(v) }];
        }),
      );
    const uploads = rows.slice(1).reduce((a, r) => a + r.uploads, 0);
    return {
      from: addDays(first.day, 1),
      to: last.day,
      days,
      cards,
      breakdown: { daily: per(1), weekly: per(7) },
      uploads: {
        total: uploads,
        perDay: days ? uploads / days : 0,
        perWeek: days ? (uploads / days) * 7 : 0,
        display: {
          perDay: (days ? uploads / days : 0).toFixed(1),
          perWeek: (days ? (uploads / days) * 7 : 0).toFixed(1),
        },
      },
    };
  }

  /** GET /overview/duration, for the scope requested (the range does not apply here). */
  async function duration(scope: Scope) {
    const items = await lensed(await scoped(scope), scope.range);
    const analysis = M.durationAnalysis(
      items
        .filter((i) => i.meta.lengthSec)
        .map((i) => ({ lengthSec: i.meta.lengthSec!, views: i.values.views })),
    );
    return { ...analysis, videosCount: items.length };
  }

  /** GET /overview/virality. */
  async function virality(scope: Scope) {
    const items = await lensed(await scoped(scope), scope.range);
    return { bands: M.viralityBands(items.map((i) => i.multiplier)), videosCount: items.length };
  }

  /** GET /overview/top-videos: by range views (gains) or lifetime views (total). */
  async function topVideos(scope: Scope, mode: "gains" | "total", limit: number) {
    const range = mode === "gains" ? scope.range : undefined;
    const items = await lensed(await scoped(scope), range);
    items.sort(
      compareBy(
        [
          { field: "views", desc: true },
          { field: "id", desc: false },
        ],
        videoField,
      ),
    );
    return videoRows(items.slice(0, limit), range);
  }

  // ---- videos ----------------------------------------------------------------

  /** GET /videos: one page, sorted, the sort always ending with id. */
  async function videos(
    scope: Scope,
    opts: {
      search?: string;
      sort: SortKey[];
      offset: number;
      limit: number;
      metrics?: MetricRule[];
      asOf?: "day30";
    },
  ) {
    let metas = (await scoped(scope)).filter((v) => matchesSearch(v, opts.search));
    const range = opts.asOf ? undefined : scope.range;
    // The day-30 lens lists only videos with a day-30 count; the rest are
    // named in day30Unknown with the reason, never shown lifetime as day 30.
    let unknown = new Map<string, Day30Unknown>();
    let lensValues: Promise<Map<string, Values>> | undefined;
    if (opts.asOf === "day30") {
      const d30 = await day30Lens(metas);
      unknown = d30.unknown;
      metas = metas.filter((v) => !unknown.has(v.id));
      lensValues = Promise.resolve(d30.values);
    }
    let items = await lensed(metas, range, lensValues);
    if (opts.metrics?.length)
      items = items.filter((i) => opts.metrics!.every((r) => passes(r, metricOf(i, r.metric))));
    items.sort(compareBy(opts.sort, videoField));
    return {
      rows: await videoRows(items.slice(opts.offset, opts.offset + opts.limit), range),
      total: items.length,
      ...(opts.asOf === "day30"
        ? { day30Unknown: [...unknown].map(([videoId, why]) => ({ videoId, ...why })) }
        : {}),
    };
  }

  /** GET /videos/:id/daily: the stored daily rows with their method. */
  async function videoDaily(id: string, from?: string, to?: string) {
    const { videos } = await catalog();
    const v = videos.find((x) => x.id === id);
    if (!v) throw new NotFound("video not found");
    const start = from ?? v.uploadDay ?? v.firstSeenAt.slice(0, 10);
    return source.history(id, start, to ?? today);
  }

  /**
   * GET /videos/day30: each video's day-30 views as payouts read them
   * (payout_views_at at the ledger's upload day + 30), so the route, the
   * Creators page and verify-day30 share one basis. The upload day
   * is the imported one where there is one, which can sit days from the UTC one, so
   * every scoped video is read and the range applies to the ledger's day.
   */
  async function day30(scope: Scope, uploadedFrom: string, uploadedTo: string) {
    const readings = await source.day30((await scoped(scope)).map((v) => v.id));
    return [...readings]
      .filter(([, r]) => r.uploadDay >= uploadedFrom && r.uploadDay <= uploadedTo)
      .sort(([a, x], [b, y]) => (x.uploadDay + a < y.uploadDay + b ? -1 : 1))
      .map(([videoId, r]) => ({
        videoId,
        uploadDay: r.uploadDay,
        targetDay: r.targetDay,
        day30: r.views,
        method: r.method,
      }));
  }

  // ---- accounts --------------------------------------------------------------

  async function accountRows(scope: Scope): Promise<AccountRow[]> {
    const [{ videos, accounts }, life] = await Promise.all([catalog(scope.range), lifetime()]);
    const metas = accounts.filter(
      (a) =>
        (!scope.platforms?.length || scope.platforms.includes(a.platform)) &&
        (!scope.accountIds?.length || scope.accountIds.includes(a.id)),
    );
    const group = (s: Scope) => {
      const by = new Map<string, VideoMeta[]>();
      for (const v of videos)
        if (v.accountId && inScope(v, { ...s, accountIds: undefined }))
          by.set(v.accountId, [...(by.get(v.accountId) ?? []), v]);
      return by;
    };
    const byAccount = group(scope);
    // The uploaded-in-range switch scopes the metrics only; the account's own fields (last
    // refresh, first and last video, empty) still read every video.
    const scoped = !!scope.range && !!scope.onlyUploadedInRange;
    const everyVideo = scoped ? group({ ...scope, onlyUploadedInRange: undefined }) : byAccount;
    const values = await lens(
      metas.flatMap((a) => byAccount.get(a.id) ?? []),
      scope.range,
    );
    const posting = scope.range ?? M.lastWeek(today);
    return (
      metas
        // A collection filter keeps the accounts it holds and the accounts with videos in it.
        .filter((a) => !scope.collectionIds?.length || everyVideo.has(a.id) || holds(a, scope))
        .map((a) =>
          accountRow(
            a,
            byAccount.get(a.id) ?? [],
            values,
            life,
            posting,
            scope.range,
            scoped,
            everyVideo.get(a.id) ?? [],
          ),
        )
    );
  }

  function accountRow(
    a: AccountMeta,
    vids: VideoMeta[],
    values: Map<string, Values>,
    life: Map<string, Values>,
    posting: Range,
    range?: Range,
    uploadedInRange = false,
    all = vids,
  ): AccountRow {
    const vs = vids.map((v) => values.get(v.id)!);
    const sum = (k: Metric) => sumNullable(vs.map((v) => v[k]));
    const totals: Values = {
      views: sum("views") ?? 0,
      likes: sum("likes"),
      comments: sum("comments"),
      shares: sum("shares"),
      saves: sum("saves"),
    };
    const engagement = engagementOf(totals);
    // With a lens, the account keeps its lifetime engagement rate, like the
    // mean, median and outperform rates (the same rate all time, month to date
    // and 30 days). A rate over range gains swings and
    // goes negative when counts dip.
    // With "Base account stats only on videos uploaded within the selected dates",
    // every video is new in the range, so the rate, mean, median
    // and most viewed come from the range values.
    const scoped = uploadedInRange;
    const lifeVals = vids.map((v) => life.get(v.id)!);
    const lifeSum = (k: Metric) => sumNullable(lifeVals.map((v) => v[k]));
    const rateBasis: Values =
      range && !scoped
        ? {
            views: lifeSum("views") ?? 0,
            likes: lifeSum("likes"),
            comments: lifeSum("comments"),
            shares: lifeSum("shares"),
            saves: lifeSum("saves"),
          }
        : totals;
    const stats = M.accountStats((scoped ? vs : lifeVals).map((v) => v.views));
    const fr = a.followersInRange;
    // As fresh as its least recently read video by our own reads; the profile
    // read stands in only for an account with no videos yet. A removed video
    // is not read by the collectors (collectorsRead), so it never holds the
    // refresh back, as on /freshness's account tile. A paused account's row
    // reads "Paused", so the pause half of that rule is not applied here.
    const lastRefreshed = all.length
      ? leastRecentRead(
          all.filter((v) => !v.flags.removed).map((v) => v.lastRefreshedAt),
          new Date(source.now),
        )
      : a.lastRefreshedAt;
    const uploads = all.flatMap((v) => (v.uploadDay ? [v.uploadDay] : [])).sort();
    return {
      id: a.id,
      platform: a.platform,
      username: a.username,
      url: a.url,
      trackingWindow: a.trackingWindow,
      videosTracked: vids.length,
      videosOnPlatform: a.videosOnPlatform,
      views: totals.views,
      likes: totals.likes ?? 0,
      comments: totals.comments ?? 0,
      shares: totals.shares,
      saves: totals.saves,
      engagement,
      engagementRate: M.accountEngagementRate(engagementOf(rateBasis), rateBasis.views),
      avgViewsPerVideo: vids.length ? totals.views / vids.length : 0,
      posting: {
        ...posting,
        ...M.postingActivity(
          vids.flatMap((v) => (v.uploadDay ? [v.uploadDay] : [])),
          posting.from,
          posting.to,
        ),
      },
      meanViews: stats.meanViews,
      medianViews: stats.medianViews,
      mostViewed: stats.mostViewed,
      percentOutperform10x: stats.percentOutperform10x,
      percentOutperform25x: stats.percentOutperform25x,
      viralVideos: stats.viralVideos,
      followers: a.followers,
      following: a.following,
      followersChange:
        range && fr?.from != null && fr.to != null
          ? { from: fr.from, to: fr.to, change: fr.to - fr.from }
          : null,
      lastRefreshedAt: lastRefreshed,
      paused: a.paused === true,
      firstTrackedAt: minIso(all.map((v) => v.firstSeenAt)) ?? a.addedAt ?? null,
      firstVideoDay: uploads[0] ?? null,
      lastVideoDay: uploads.at(-1) ?? null,
      pendingFirstRefresh: !lastRefreshed,
      flags: { ...a.flags, empty: all.length === 0 },
    };
  }

  /** GET /accounts. Range mode sums the videos' range values; the lifetime stats stay lifetime. */
  /**
   * GET /overview/accounts: the Overview's account filter. Every tracked
   * account, plus one entry per handle whose videos are tracked one by one
   * (the "[n videos]" groups; their id filters through accountIds).
   */
  async function filterAccounts(scope: Scope) {
    const { videos, accounts } = await catalog();
    const platformOk = (p: Platform) => !scope.platforms?.length || scope.platforms.includes(p);
    const counts = new Map<string, number>();
    const singles = new Map<string, { platform: Platform; username: string }>();
    for (const v of videos) {
      const id = v.accountId ?? singleGroupId(v);
      counts.set(id, (counts.get(id) ?? 0) + 1);
      if (!v.accountId && !singles.has(id))
        singles.set(id, { platform: v.platform, username: v.username });
    }
    const rows = [
      ...accounts.map((a) => ({
        id: a.id,
        kind: "account" as const,
        platform: a.platform,
        username: a.username,
        videos: counts.get(a.id) ?? 0,
      })),
      ...[...singles].map(([id, s]) => ({
        id,
        kind: "single" as const,
        ...s,
        videos: counts.get(id)!,
      })),
    ].filter((r) => platformOk(r.platform));
    return rows.sort(
      (a, b) =>
        a.username.toLowerCase().localeCompare(b.username.toLowerCase()) ||
        a.platform.localeCompare(b.platform) ||
        a.kind.localeCompare(b.kind),
    );
  }

  async function accountsList(scope: Scope, sort: SortKey[]) {
    const rows = await accountRows(scope);
    return rows.sort(
      compareBy(sort, (r, f) =>
        f === "username" ? r.username.toLowerCase() : r[f as keyof AccountRow],
      ),
    );
  }

  /** GET /accounts/:id: the row plus the account panel's stats. */
  async function account(id: string, scope: Scope) {
    const [row] = await accountRows({ ...scope, accountIds: [id] });
    if (!row) throw new NotFound("account not found");
    const viralRate = row.videosTracked ? (row.viralVideos / row.videosTracked) * 100 : 0;
    return {
      ...row,
      panel: {
        viralVideos: row.viralVideos,
        viralRate,
        display: {
          viralVideos: String(row.viralVideos),
          viralRate: `${viralRate.toFixed(2)}%`,
          avgViews: M.formatInteger(row.meanViews),
          medianViews: M.formatInteger(row.medianViews, true),
          mostViewed: M.formatInteger(row.mostViewed),
        },
      },
    };
  }

  // ---- sounds and freshness ----------------------------------------------------

  /** GET /sounds: grouped by name + link. */
  async function sounds(scope: Scope) {
    const items = await lensed(await scoped(scope), scope.range);
    const groups = new Map<string, Lensed[]>();
    for (const i of items) {
      const { name, link } = i.meta.sound;
      if (!name && !link) continue;
      const k = `${name ?? ""}::${link ?? ""}`;
      groups.set(k, [...(groups.get(k) ?? []), i]);
    }
    const out = [...groups].map(([soundKey, list]) => {
      const sum = (k: Metric) => sumNullable(list.map((i) => i.values[k]));
      const totals: Values = {
        views: sum("views") ?? 0,
        likes: sum("likes"),
        comments: sum("comments"),
        shares: sum("shares"),
        saves: sum("saves"),
      };
      return {
        soundKey,
        name: list[0].meta.sound.name,
        link: list[0].meta.sound.link,
        platforms: [...new Set(list.map((i) => i.meta.platform))].sort(),
        videoCount: list.length,
        ...totals,
        engagement: engagementOf(totals),
        avgViews: Math.round(totals.views / list.length),
        avgEngagementRate: list.reduce((a, i) => a + engagementRateOf(i.values), 0) / list.length,
        videoIds: list.map((i) => i.meta.id).sort(),
      };
    });
    return out.sort((a, b) => b.views - a.views || (a.soundKey < b.soundKey ? -1 : 1));
  }

  /** GET /freshness, from its clock-free input (freshnessInput) and the source's clock. */
  async function freshness() {
    return freshnessFrom(await freshnessInput(), source.now);
  }

  /** Everything /freshness reads that the clock does not change: shared per data version. */
  async function freshnessInput(): Promise<FreshnessInput> {
    const [{ videos, accounts, readsAsOf }, runs] = await Promise.all([catalog(), source.runs()]);
    return {
      // The reads its last refreshes come from: GET /freshness
      // names them (READS_AS_OF_HEADER, READS_VERSION_HEADER), so a check
      // reads the same ones, and knows they are the current version's.
      ...(readsAsOf ? { readsAsOf } : {}),
      videos: videos.map((v) => ({
        platform: v.platform,
        uploadDay: v.uploadDay,
        lastRefreshedAt: v.lastRefreshedAt,
        accountId: v.accountId,
        trackingMode: v.trackingMode,
        removed: v.flags.removed,
      })),
      accounts: accounts.map((a) => ({
        id: a.id,
        platform: a.platform,
        username: a.username,
        paused: a.paused === true,
      })),
      runs,
    };
  }

  return {
    freshnessInput,
    series,
    summary,
    duration,
    virality,
    topVideos,
    filterAccounts,
    videos,
    videoDaily,
    day30,
    accounts: accountsList,
    account,
    sounds,
    freshness,
  };
}

/**
 * Search Videos: caption, @account, link or ID. "@lima"
 * matches handles only; anything else matches the caption, the handle, the
 * link (which holds the platform's id) or our id.
 */
export function matchesSearch(v: VideoMeta, search: string | undefined): boolean {
  const q = search?.trim().toLowerCase();
  if (!q) return true;
  if (q.startsWith("@")) return v.username.toLowerCase().includes(q.slice(1));
  return [v.caption, v.username, v.url, v.id].some((s) => s?.toLowerCase().includes(q));
}

/** Advanced > Metrics rules, applied before paging so totals and pages agree. */
export const FILTER_METRICS = [
  "views",
  "likes",
  "comments",
  "shares",
  "saves",
  "engagement",
  "lengthSec",
] as const;
export type FilterMetric = (typeof FILTER_METRICS)[number];
export const FILTER_OPS = ["eq", "gt", "gte", "lt", "lte"] as const;
export type MetricRule = { metric: FilterMetric; op: (typeof FILTER_OPS)[number]; value: number };

function metricOf(i: Lensed, m: FilterMetric): number | null {
  if (m === "engagement") return engagementOf(i.values);
  if (m === "lengthSec") return i.meta.lengthSec;
  return i.values[m];
}

/** A metric the platform does not give (null) never passes a rule. */
function passes(r: MetricRule, v: number | null): boolean {
  if (v == null) return false;
  switch (r.op) {
    case "eq":
      return v === r.value;
    case "gt":
      return v > r.value;
    case "gte":
      return v >= r.value;
    case "lt":
      return v < r.value;
    case "lte":
      return v <= r.value;
  }
}

/** "views:gte:1000,likes:lt:50" into rules. */
export function parseMetricRules(value: string | null): MetricRule[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [metric, op, raw] = s.split(":");
      if (!(FILTER_METRICS as readonly string[]).includes(metric))
        throw new BadRequest(`cannot filter by ${metric}`);
      if (!(FILTER_OPS as readonly string[]).includes(op))
        throw new BadRequest(`filter operator ${op}`);
      const n = Number(raw);
      if (raw === undefined || raw === "" || !Number.isFinite(n))
        throw new BadRequest(`filter ${metric} needs a number`);
      return { metric: metric as FilterMetric, op: op as MetricRule["op"], value: n };
    });
}

/** The collection filter matches the account's own membership (any, or all with matchAllCollections). */
export function holds(a: Pick<AccountMeta, "collectionIds">, s: Scope): boolean {
  const ids = s.collectionIds ?? [];
  const own = a.collectionIds ?? [];
  if (!ids.length || !own.length) return false;
  return s.matchAllCollections
    ? ids.every((c) => own.includes(c))
    : ids.some((c) => own.includes(c));
}

/**
 * /freshness's input: only the fields it reads, so a body cached
 * per data version holds all of it, and the answer still takes the clock of
 * the request. Typed by Pick: reading another field is a type error, never a
 * silent undefined from the cache.
 */
export interface FreshnessInput {
  videos: Array<
    Pick<VideoMeta, "platform" | "uploadDay" | "lastRefreshedAt" | "accountId" | "trackingMode"> & {
      /** VideoMeta's flags.removed: the collectors' queries leave a removed video out. */
      removed: boolean;
    }
  >;
  accounts: Array<Pick<AccountMeta, "id" | "platform" | "username"> & { paused: boolean }>;
  runs: RunInfo[];
  /** The snapshot and version the videos' lastRefreshedAt were read in. */
  readsAsOf?: ReadsAsOf;
}

/**
 * Whether the collectors read a catalog video: the tracked videos rule
 * (cadence.ts isTrackedVideo) on a video their queries keep
 * (is_removed = false). health's healthInput applies the same two, and the
 * hourly check's "freshness = newest reads" reads healthInput, so the tile and
 * the check judge one set of videos. A catalog single carries no accountId;
 * the rule reads every single whatever its account.
 */
export function collectorsRead(
  v: Pick<VideoMeta, "trackingMode" | "accountId"> & { removed: boolean },
  activeAccounts: Set<string>,
): boolean {
  return (
    !v.removed &&
    isTrackedVideo({ tracking_mode: v.trackingMode, account_id: v.accountId }, activeAccounts)
  );
}

/** GET /freshness: last refresh and stale videos per platform and account, and the next run. */
export function freshnessFrom({ videos, accounts, runs }: FreshnessInput, now: string) {
  type V = FreshnessInput["videos"][number];
  const nowMs = Date.parse(now);
  // Stale: past its platform and age band's promise in cadence.ts.
  const stale = (v: V) => isStale(v.platform, v.uploadDay, v.lastRefreshedAt, new Date(nowMs));
  // A video the collectors do not read (a removed one, or a paused or stopped
  // account's own) is never "stale" and does not set a tile's last refresh.
  // The catalog lists no stopped (archived) account, so the active ones are
  // the listed accounts not paused.
  const active = new Set(accounts.filter((a) => !a.paused).map((a) => a.id));
  const tile = (vs: V[]) => {
    const read = vs.filter((v) => collectorsRead(v, active));
    return {
      // Every video the tile covers, as All Videos lists them ("N Tracked
      // Videos" and the sidebar meter): a paused account's and a removed
      // video count here, and are never behind schedule.
      videos: vs.length,
      staleVideos: read.filter(stale).length,
      lastRefreshedAt: leastRecentRead(
        read.map((v) => v.lastRefreshedAt),
        new Date(nowMs),
      ),
    };
  };
  const latest = new Map<string, RunInfo>();
  for (const r of runs) {
    const seen = latest.get(r.job);
    if (!seen || r.startedAt > seen.startedAt) latest.set(r.job, r);
  }
  const lastReads = lastGoodStarts([...latest.values()]);
  return {
    now,
    cadence: describeCadence(),
    platforms: [...new Set(videos.map((v) => v.platform))].sort().map((platform) => ({
      platform,
      accounts: accounts.filter((a) => a.platform === platform).length,
      ...tile(videos.filter((v) => v.platform === platform)),
    })),
    accounts: accounts.map((a) => ({
      id: a.id,
      platform: a.platform,
      username: a.username,
      paused: a.paused,
      ...tile(videos.filter((v) => v.accountId === a.id)),
    })),
    singles: tile(videos.filter((v) => !v.accountId)),
    runs: [...latest.values()]
      .sort((a, b) => (a.job < b.job ? -1 : 1))
      .map((r) => ({
        ...r,
        nextRunAt: nextRunAt(r.job, new Date(nowMs), lastReads)?.toISOString() ?? null,
      })),
  };
}
