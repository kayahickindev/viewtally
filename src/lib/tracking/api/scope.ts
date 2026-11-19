// Query parameters of /api/v1 into a Scope, and the scope filter itself.
//
//   platforms=tiktok,instagram  accountIds=..  videoIds=..  collectionIds=..
//   matchAllCollections=true  from=2026-10-01&to=2026-10-27  onlyUploadedInRange=true
//   trackingMode=single  removed=false  private=false  notSafe=false

import { PLATFORMS, type Platform, type Range, type Scope, type VideoMeta } from "./types";

export class BadRequest extends Error {
  status = 400;
}

/** A write that would undo something the caller did not ask to undo; its message says what. */
export class Conflict extends Error {
  status = 409;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseDay(value: string | null, name: string): string | undefined {
  if (value == null || value === "") return undefined;
  if (!DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw new BadRequest(`${name} must be a UTC day, YYYY-MM-DD`);
  return value;
}

function list(q: URLSearchParams, name: string): string[] | undefined {
  const all = q
    .getAll(name)
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  return all.length ? all : undefined;
}

function bool(q: URLSearchParams, name: string): boolean | undefined {
  const v = q.get(name);
  if (v == null || v === "") return undefined;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  throw new BadRequest(`${name} must be true or false`);
}

function parseRange(q: URLSearchParams): Range | undefined {
  const from = parseDay(q.get("from"), "from");
  const to = parseDay(q.get("to"), "to");
  if (!from && !to) return undefined;
  if (!from || !to) throw new BadRequest("from and to go together");
  if (from > to) throw new BadRequest("from is after to");
  return { from, to };
}

export function parseScope(q: URLSearchParams): Scope {
  const platforms = list(q, "platforms");
  for (const p of platforms ?? [])
    if (!PLATFORMS.includes(p as Platform)) throw new BadRequest(`unknown platform ${p}`);
  const flags = {
    removed: bool(q, "removed"),
    private: bool(q, "private"),
    notSafe: bool(q, "notSafe"),
  };
  return {
    platforms: platforms as Platform[] | undefined,
    accountIds: list(q, "accountIds"),
    videoIds: list(q, "videoIds"),
    collectionIds: list(q, "collectionIds"),
    matchAllCollections: bool(q, "matchAllCollections"),
    range: parseRange(q),
    onlyUploadedInRange: bool(q, "onlyUploadedInRange"),
    trackingMode: trackingMode(q.get("trackingMode")),
    flags: Object.values(flags).some((v) => v !== undefined) ? flags : undefined,
  };
}

function trackingMode(v: string | null): Scope["trackingMode"] {
  if (v == null || v === "") return undefined;
  if (v === "account" || v === "single") return v;
  throw new BadRequest("trackingMode must be account or single");
}

/**
 * The account filter's id for a handle's individually tracked videos
 * (the "[n videos]" entries): `single:{platform}:{handle}`.
 */
export function singleGroupId(v: Pick<VideoMeta, "platform" | "username">): string {
  return `single:${v.platform}:${v.username.toLowerCase()}`;
}

export function inScope(v: VideoMeta, s: Scope): boolean {
  if (s.platforms?.length && !s.platforms.includes(v.platform)) return false;
  if (s.accountIds?.length && !s.accountIds.includes(v.accountId ?? singleGroupId(v))) return false;
  if (s.videoIds?.length && !s.videoIds.includes(v.id)) return false;
  if (s.trackingMode && v.trackingMode !== s.trackingMode) return false;
  if (s.collectionIds?.length) {
    const hit = s.matchAllCollections
      ? s.collectionIds.every((c) => v.collectionIds.includes(c))
      : s.collectionIds.some((c) => v.collectionIds.includes(c));
    if (!hit) return false;
  }
  if (s.onlyUploadedInRange && s.range) {
    if (!v.uploadDay || v.uploadDay < s.range.from || v.uploadDay > s.range.to) return false;
  }
  const f = s.flags;
  if (f?.removed !== undefined && v.flags.removed !== f.removed) return false;
  if (f?.private !== undefined && v.flags.private !== f.private) return false;
  if (f?.notSafe !== undefined && v.flags.notSafe !== f.notSafe) return false;
  return true;
}

export type SortKey = { field: string; desc: boolean };

/**
 * "views:desc,uploadDay" into sort keys. The list always ends with id, so
 * rows with equal values keep one order across pages.
 */
export function parseSort(
  value: string | null,
  fields: readonly string[],
  fallback: SortKey[],
): SortKey[] {
  const keys = value
    ? value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [field, dir = "asc"] = s.split(":");
          if (!fields.includes(field) && field !== "id")
            throw new BadRequest(`cannot sort by ${field}`);
          if (dir !== "asc" && dir !== "desc") throw new BadRequest(`sort direction ${dir}`);
          return { field, desc: dir === "desc" };
        })
    : [...fallback];
  // One upload day's videos order by upload time, the same way, before the id.
  const day = keys.findIndex((k) => k.field === "uploadDay");
  if (day >= 0 && !keys.some((k) => k.field === "uploadedAt"))
    keys.splice(day + 1, 0, { field: "uploadedAt", desc: keys[day].desc });
  const idAt = keys.findIndex((k) => k.field === "id");
  return idAt >= 0 ? keys.slice(0, idAt + 1) : [...keys, { field: "id", desc: false }];
}

/** Compares by the keys; nulls sort last in either direction. */
export function compareBy<T>(keys: SortKey[], get: (row: T, field: string) => unknown) {
  return (a: T, b: T): number => {
    for (const { field, desc } of keys) {
      const x = get(a, field),
        y = get(b, field);
      if (x === y) continue;
      if (x == null) return 1;
      if (y == null) return -1;
      const c = (x as number | string) < (y as number | string) ? -1 : 1;
      return desc ? -c : c;
    }
    return 0;
  };
}

export function parseLimit(value: string | null, fallback: number, max: number): number {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new BadRequest("limit must be a positive integer");
  return Math.min(n, max);
}

export function parseOffset(value: string | null): number {
  if (value == null || value === "") return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new BadRequest("offset must be 0 or more");
  return n;
}
