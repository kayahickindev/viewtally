// An in-memory TrackingSource over sparse daily readings, filled exactly as
// the video_daily rollup fills them: backfill to the upload day, linear
// rounded down between readings, carried after the last one. The engine and
// route tests read through it.

import { addDays } from "../../shared/day-math";
import { daysBetween } from "../metrics";
import type {
  AccountMeta,
  Day30Reading,
  DayRow,
  RunInfo,
  TotalsRow,
  TrackingSource,
  Values,
  VideoMeta,
} from "./types";

/** [day, views, likes, comments, shares, saves, views_ig_only?] */
export type Reading = [
  string,
  number,
  number | null,
  number | null,
  number | null,
  number | null,
  (number | null)?,
];

const METRICS = ["views", "likes", "comments", "shares", "saves"] as const;

function valuesOf(r: Reading): Values {
  return {
    views: r[1],
    likes: r[2],
    comments: r[3],
    shares: r[4],
    saves: r[5],
    ...(r.length > 6 ? { viewsIgOnly: r[6] ?? null } : {}),
  };
}

/** The rollup's row for `day`, or undefined before the series starts. */
export function filledRow(
  readings: readonly Reading[],
  uploadDay: string | null,
  day: string,
  today: string,
): DayRow | undefined {
  if (!readings.length) return undefined;
  const start = uploadDay && uploadDay < readings[0][0] ? uploadDay : readings[0][0];
  if (day < start) return undefined;
  const d = day > today ? today : day;
  let i = -1;
  while (i + 1 < readings.length && readings[i + 1][0] <= d) i++;
  if (i < 0) return { day: d, method: "backfill", ...valuesOf(readings[0]) };
  const p = readings[i];
  if (p[0] === d) return { day: d, method: "snapshot", ...valuesOf(p) };
  const n = readings[i + 1];
  if (!n) return { day: d, method: "carried", ...valuesOf(p) };
  const k = daysBetween(p[0], d),
    span = daysBetween(p[0], n[0]);
  const lerp = (a: number | null, b: number | null) =>
    a == null || b == null ? null : Math.floor(a + ((b - a) * k) / span);
  return {
    day: d,
    method: "interpolated",
    views: lerp(p[1], n[1])!,
    likes: lerp(p[2], n[2]),
    comments: lerp(p[3], n[3]),
    shares: lerp(p[4], n[4]),
    saves: lerp(p[5], n[5]),
    ...(p.length > 6 ? { viewsIgOnly: lerp(p[6] ?? null, n[6] ?? null) } : {}),
  };
}

export function memorySource(input: {
  today: string;
  now: string;
  videos: VideoMeta[];
  accounts: AccountMeta[];
  readings: Record<string, Reading[]>;
  runs?: RunInfo[];
  /** Archived accounts: they and their account videos leave the catalog, as in supabase-source. */
  archivedAccountIds?: readonly string[];
  /** The imported upload day by video (videos.vendor_upload_day): day 30 keys on it, as payouts do. */
  vendorUploadDays?: Readonly<Record<string, string>>;
}): TrackingSource {
  const byId = new Map(input.videos.map((v) => [v.id, v]));
  const archived = new Set(input.archivedAccountIds ?? []);
  const catalog = {
    videos: input.videos.filter(
      (v) => !(v.trackingMode === "account" && v.accountId && archived.has(v.accountId)),
    ),
    accounts: input.accounts.filter((a) => !archived.has(a.id)),
  };
  const readings = new Map(
    Object.entries(input.readings).map(([id, rs]) => [
      id,
      [...rs].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    ]),
  );
  const row = (id: string, day: string) =>
    filledRow(readings.get(id) ?? [], byId.get(id)?.uploadDay ?? null, day, input.today);

  return {
    today: input.today,
    now: input.now,
    async catalog() {
      return catalog;
    },
    async rowsAt(pairs) {
      const out = new Map<string, DayRow>();
      for (const [id, day] of pairs) {
        const r = row(id, day);
        if (r) out.set(`${id}|${day}`, r);
      }
      return out;
    },
    async totals(ids, from, to) {
      const out: TotalsRow[] = [];
      for (let day = from; day <= to; day = addDays(day, 1)) {
        const t: TotalsRow = {
          day,
          views: 0,
          likes: null,
          comments: null,
          shares: null,
          saves: null,
        };
        for (const id of ids) {
          const r = row(id, day);
          if (!r) continue;
          for (const m of METRICS) {
            if (r[m] != null)
              (t as unknown as Record<string, number>)[m] = ((t[m] as number | null) ?? 0) + r[m]!;
          }
        }
        out.push(t);
      }
      return out;
    },
    async history(id, from, to) {
      const out: DayRow[] = [];
      for (let day = from; day <= to; day = addDays(day, 1)) {
        const r = row(id, day);
        if (r && r.day === day) out.push(r);
      }
      return out;
    },
    async day30(ids) {
      const out = new Map<string, Day30Reading>();
      for (const id of ids) {
        const uploadDay = input.vendorUploadDays?.[id] ?? byId.get(id)?.uploadDay;
        if (!uploadDay) continue;
        const targetDay = addDays(uploadDay, 30);
        const r = targetDay <= input.today ? row(id, targetDay) : undefined;
        out.set(id, {
          uploadDay,
          targetDay,
          views: r?.views ?? null,
          method: targetDay > input.today ? "pending" : (r?.method ?? "missing"),
        });
      }
      return out;
    },
    async runs() {
      return input.runs ?? [];
    },
  };
}
