// TrackingSource on tracking.*, read with the service role and always filtered
// to one workspace (the route has already checked membership). Bulk reads go
// through the tracking schema's SQL functions.

import type { SupabaseClient } from "@supabase/supabase-js";
import { payoutReadings, payoutUploadDay } from "../payouts/supabase-source";
import { CADENCE } from "../cadence";
import { addDays } from "../../shared/day-math";
import { digest, requestMemo, type Memo } from "./cache";
import type {
  AccountMeta,
  Day30Reading,
  DayRow,
  Platform,
  ReadsAsOf,
  RunInfo,
  TotalsRow,
  TrackingSource,
  VideoMeta,
} from "./types";
import { chunks } from "../../shared/chunks";
import { pages } from "../../shared/pages";
import { must } from "../../shared/supabase-result";

const PAGE = 1000;
export const THUMBNAIL_BUCKET = "video-thumbnails";
const PAIRS = 1000;
/**
 * How long a request waits for another instance's shared read before reading
 * on its own: just under the 8 s statement timeout that bounds the holder.
 */
const SHARED_WAIT_MS = 7000;
const IN_LIST = 200;

const num = (x: number | string | null) => (x == null ? null : Number(x));

function profileUrl(platform: Platform, handle: string): string {
  switch (platform) {
    case "tiktok":
      return `https://www.tiktok.com/@${handle}`;
    case "instagram":
      return `https://www.instagram.com/${handle}`;
    case "youtube":
      return `https://www.youtube.com/@${handle}`;
    case "facebook":
      return `https://www.facebook.com/${handle}`;
  }
}

/** A single video tracked by link may have no account row; its link can still name the handle. */
export function handleFromUrl(url: string): string | null {
  const m = /tiktok\.com\/@([^/?#]+)/i.exec(url) ?? /youtube\.com\/@([^/?#]+)/i.exec(url);
  if (!m) return null;
  // A malformed escape must never throw here: catalog() runs on every /api/v1 read.
  try {
    const h = decodeURIComponent(m[1]);
    return /^[A-Za-z0-9._-]{1,64}$/.test(h) ? h : null;
  } catch {
    return null;
  }
}

/** The sound column holds "name" or "name::link". */
function parseSound(sound: string | null): { name: string | null; link: string | null } {
  if (!sound) return { name: null, link: null };
  const at = sound.indexOf("::");
  if (at < 0) return { name: sound, link: null };
  return { name: sound.slice(0, at) || null, link: sound.slice(at + 2) || null };
}

type DailyRecord = {
  day: string;
  method: DayRow["method"];
  views: number | string;
  likes: number | string | null;
  comments: number | string | null;
  shares: number | string | null;
  saves: number | string | null;
  /** From video_rows_at; absent before its migration. */
  views_ig_only?: number | string | null;
};

const dayRow = (r: DailyRecord): DayRow => ({
  day: r.day,
  method: r.method,
  views: Number(r.views),
  likes: num(r.likes),
  comments: num(r.comments),
  shares: num(r.shares),
  saves: num(r.saves),
  ...(r.views_ig_only !== undefined ? { viewsIgOnly: num(r.views_ig_only) } : {}),
});

type VideoCatalogRow = {
  id: string;
  platform: Platform;
  account_id: string | null;
  handle: string | null;
  url: string;
  caption: string | null;
  uploaded_at: string | null;
  duration_seconds: number | string | null;
  sound: string | null;
  tracking_mode: "account" | "single";
  is_removed: boolean;
  is_private: boolean;
  is_hidden: boolean;
  first_seen_at: string;
  last_captured_at: string | null;
  collection_ids: string[];
  thumbnail_source_url: string | null;
  thumbnail_path: string | null;
};

const totalsRow = (r: Omit<DailyRecord, "method">): TotalsRow => ({
  day: r.day,
  views: Number(r.views),
  likes: num(r.likes),
  comments: num(r.comments),
  shares: num(r.shares),
  saves: num(r.saves),
});

/** PostgREST's answer when a function is not in the database yet (code deployed before its migration). */
const missingFunction = (e: { code?: string } | null) => e?.code === "PGRST202";

/** A video's last read by our own collectors alone where it is its last read of any source, else [own, any]. */
type Read = string | [own: string | null, any: string];

/** video_catalog_since's answer: catalog rows without last_captured_at, and reads. */
type CatalogDelta = {
  generation: number;
  since: string;
  full: boolean;
  rows: Omit<VideoCatalogRow, "last_captured_at">[];
  removed: string[];
  /** Every read video's (full), or each marked video's, null where it has none. */
  reads: Record<string, Read | null>;
  /** The transaction snapshot it read; absent before its migration. */
  snapshot?: string;
  /** The data version in that snapshot. */
  version?: string;
};

/** A workspace's catalog as this instance last read it, and where to read on from. */
type CatalogState = {
  generation: number;
  since: string;
  rows: Map<string, Omit<VideoCatalogRow, "last_captured_at">>;
  /** The rows in id order, as video_catalog_page orders them. */
  sorted: Omit<VideoCatalogRow, "last_captured_at">[];
  /** Each video's last read by our own collectors (video_own_reads). */
  own: Map<string, string>;
  /** Each video's last read of any source (video_catalog_page's last_captured_at). */
  any: Map<string, string>;
  /**
   * The snapshot of the latest read patched in: `own` and `any`
   * are exactly the reads it sees, as every video written since the previous
   * read's `since` is read again, and the data version it saw. Null before
   * the migration.
   */
  readsAsOf: ReadsAsOf | null;
};

/**
 * Each workspace's catalog on this server instance, as of its latest settled
 * read, kept across data versions: a new version reads only what
 * was written since. A read never waits on another in flight (one that
 * hangs would stall every later read); each patches the latest settled
 * state, and the later read, by its `since`, is kept.
 */
const catalogStates = new Map<string, CatalogState>();

/** For tests. */
export function clearCatalogStates() {
  catalogStates.clear();
}

/** The state after `delta`; nothing is edited in place (readers may hold it). */
export function patchCatalog(state: CatalogState | null, delta: CatalogDelta): CatalogState {
  const next = {
    generation: delta.generation,
    since: delta.since,
    readsAsOf:
      delta.snapshot && delta.version ? { snapshot: delta.snapshot, version: delta.version } : null,
  };
  const fresh = delta.full || !state || state.generation !== delta.generation;
  const own = new Map(fresh ? [] : state.own);
  const any = new Map(fresh ? [] : state.any);
  if (!fresh)
    for (const id of delta.removed) {
      own.delete(id);
      any.delete(id);
    }
  for (const [id, r] of Object.entries(delta.reads)) {
    own.delete(id);
    any.delete(id);
    if (r == null) continue;
    const [o, a] = typeof r === "string" ? [r, r] : r;
    if (o != null) own.set(id, o);
    any.set(id, a);
  }
  if (fresh)
    return {
      ...next,
      rows: new Map(delta.rows.map((r) => [r.id, r])),
      sorted: delta.rows,
      own,
      any,
    };
  if (!delta.rows.length && !delta.removed.length) return { ...state, ...next, own, any };
  const rows = new Map(state.rows);
  for (const id of delta.removed) rows.delete(id);
  for (const r of delta.rows) rows.set(r.id, r);
  // Uuid order is the order of their lower-case text, which PostgREST writes.
  const sorted = [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ...next, rows, sorted, own, any };
}

/**
 * Every read goes through `memo`: per request by default, or the shared cache
 * (./cache) when the caller has read the data version first.
 */
export function supabaseTrackingSource(
  client: SupabaseClient,
  workspaceId: string,
  now = new Date(),
  memo: Memo = requestMemo(),
  /**
   * Told when a read answered from a fallback the database chose under load
   * (lens totals as stored), so the answer is not stored for every instance
   *: the next request asks again.
   */
  onFallback?: () => void,
): TrackingSource {
  const db = client.schema("tracking");

  /**
   * A read every server instance shares (the *_shared functions):
   * computed once per data version, by whichever caller takes its lock. The
   * database answers null while another caller computes; ask again with a
   * short backoff. Undefined when the function is missing, fails or is still
   * busy at SHARED_WAIT_MS (wall clock): the caller then reads on its own.
   */
  async function sharedRead<T>(fn: string, args: Record<string, unknown>): Promise<T | undefined> {
    const res = await sharedReadOutcome<T>(fn, args);
    return "data" in res ? res.data : undefined;
  }

  /** sharedRead, telling a missing function from a failure or a wait past SHARED_WAIT_MS. */
  async function sharedReadOutcome<T>(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: T } | { missing: true } | { failed: true }> {
    const deadline = Date.now() + SHARED_WAIT_MS;
    for (let step = 50; ; ) {
      const res = await db.rpc(fn, args);
      if (res.error) {
        if (missingFunction(res.error)) return { missing: true };
        console.warn(`tracking ${fn}: ${res.error.message}`);
        return { failed: true };
      }
      if (res.data !== null) return { data: res.data as T };
      if (Date.now() >= deadline) return { failed: true };
      await new Promise((r) => setTimeout(r, step));
      step = Math.min(step * 2, 400);
    }
  }

  /**
   * Every video in one call, computed once per data version for every server
   * instance (video_catalog_shared). Before its migration, or if it
   * fails: one call for this request, then keyset pages, so each page
   * computes only its own rows (video_catalog re-ran in full for every
   * 1,000-row offset page).
   */
  async function videoCatalog(): Promise<VideoCatalogRow[]> {
    const state = await memo("catalog state", catalogRows);
    if (state)
      return state.sorted.map((r) => ({ ...r, last_captured_at: state.any.get(r.id) ?? null }));
    const shared = await sharedRead<VideoCatalogRow[]>("video_catalog_shared", {
      p_workspace_id: workspaceId,
    });
    if (shared) return shared;
    const all = await db.rpc("video_catalog_json", { p_workspace_id: workspaceId });
    if (!all.error) return (all.data ?? []) as VideoCatalogRow[];
    if (!missingFunction(all.error))
      console.warn(`tracking video_catalog_json: ${all.error.message}; reading pages`);
    const out: VideoCatalogRow[] = [];
    for (let after: string | null = null; ; ) {
      const res = await db.rpc("video_catalog_page", {
        p_workspace_id: workspaceId,
        p_after: after,
        p_limit: PAGE,
      });
      if (after === null && missingFunction(res.error))
        return pages<VideoCatalogRow>("video catalog", (from, to) =>
          db.rpc("video_catalog", { p_workspace_id: workspaceId }).range(from, to),
        );
      const rows = (must(res, "video catalog") ?? []) as VideoCatalogRow[];
      out.push(...rows);
      if (rows.length < PAGE) return out;
      after = rows[rows.length - 1].id;
    }
  }

  /**
   * Each video's last read by our own collectors (video_own_reads),
   * in one call. Null before its migration: last refresh then falls back to
   * any source. Any other error throws, so it is never cached as the fallback.
   * It comes with the catalog (video_catalog_since).
   */
  async function ownReadsOf(): Promise<{
    own: Map<string, string>;
    asOf: ReadsAsOf | null;
  } | null> {
    const state = await memo("catalog state", catalogRows);
    if (state) return { own: state.own, asOf: state.readsAsOf };
    const res = await db.rpc("video_own_reads", { p_workspace_id: workspaceId });
    if (missingFunction(res.error)) return null;
    const reads = must(res, "own reads") as Record<string, string> | null;
    return { own: new Map(Object.entries(reads ?? {})), asOf: null };
  }

  /**
   * The catalog's rows and reads on this instance, patched with what was
   * written since its last read (video_catalog_since): one small
   * read per data version instead of the whole catalog. Null before its
   * migration, or when it fails: the request then reads as before it.
   */
  async function catalogRows(): Promise<CatalogState | null> {
    let state = catalogStates.get(workspaceId) ?? null;
    // A new instance starts from the stored whole answer (video_catalog_base),
    // then reads on from its since.
    if (!state) {
      const base = await db.rpc("video_catalog_base", { p_workspace_id: workspaceId });
      if (!base.error) state = patchCatalog(null, base.data as CatalogDelta);
      else if (!missingFunction(base.error))
        console.warn(`tracking video_catalog_base: ${base.error.message}; reading in full`);
    }
    const res = await db.rpc("video_catalog_since", {
      p_workspace_id: workspaceId,
      p_generation: state?.generation ?? null,
      p_since: state?.since ?? null,
    });
    if (missingFunction(res.error)) return null;
    // Any other failure: this request reads the catalog as before the
    // migration (video_catalog_shared, then video_catalog_json, then pages,
    // and video_own_reads), and the kept state stays as it was.
    if (res.error) {
      console.warn(`tracking video_catalog_since: ${res.error.message}; reading in full`);
      return null;
    }
    const next = patchCatalog(state, res.data as CatalogDelta);
    const kept = catalogStates.get(workspaceId);
    if (!kept || BigInt(next.since) >= BigInt(kept.since)) catalogStates.set(workspaceId, next);
    return next;
  }

  async function buildCatalog(range?: { from: string; to: string }) {
    const [allVideoRows, accountRows, settingRows, memberRows, liveCollections, ownReads] =
      await Promise.all([
        memo("video catalog", videoCatalog),
        memo(`account catalog|${range?.from ?? ""}|${range?.to ?? ""}`, () =>
          pages<{
            id: string;
            platform: Platform;
            handle: string;
            post_count: number | null;
            followers: number | null;
            following: number | null;
            last_captured_at: string | null;
            followers_from: number | null;
            followers_to: number | null;
          }>("account catalog", (from, to) =>
            db
              .rpc("account_catalog", {
                p_workspace_id: workspaceId,
                p_from: range?.from ?? null,
                p_to: range?.to ?? null,
              })
              .range(from, to),
          ),
        ),
        memo("account settings", () =>
          pages<{
            id: string;
            status: "active" | "paused" | "archived";
            created_at: string;
          }>("account settings", (from, to) =>
            db
              .from("creator_accounts")
              .select("id, status, created_at")
              .eq("workspace_id", workspaceId)
              .order("id")
              .range(from, to),
          ),
        ),
        // An account a collection holds belongs to it even before it has videos (QA row 8).
        memo("collection accounts", () =>
          pages<{ account_id: string; collection_id: string }>("collection accounts", (from, to) =>
            db
              .from("collection_accounts")
              .select("account_id, collection_id")
              .eq("workspace_id", workspaceId)
              .is("removed_at", null)
              .order("collection_id")
              .order("account_id")
              .range(from, to),
          ),
        ),
        memo("live collections", () =>
          pages<{ id: string }>("live collections", (from, to) =>
            db
              .from("collections")
              .select("id")
              .eq("workspace_id", workspaceId)
              .is("deleted_at", null)
              .order("id")
              .range(from, to),
          ),
        ),
        memo("own reads", ownReadsOf),
      ]);
    const settings = new Map(settingRows.map((r) => [r.id, r]));
    const live = new Set(liveCollections.map((c) => c.id));
    const memberOf = new Map<string, string[]>();
    for (const m of memberRows)
      if (live.has(m.collection_id))
        memberOf.set(m.account_id, [...(memberOf.get(m.account_id) ?? []), m.collection_id]);
    // One rule for every tracking page: a stopped (archived)
    // account leaves the catalog with its videos, so Overview, All Videos,
    // the lens totals, collections and exports count what All Accounts
    // counts. Its history stays in the database, and un-archiving brings it
    // back. A paused account stays in, and so does a video tracked on its
    // own, which was never one of the account's videos.
    const stopped = (v: { tracking_mode: string; account_id: string | null }) =>
      v.tracking_mode === "account" &&
      v.account_id !== null &&
      settings.get(v.account_id)?.status === "archived";
    const videoRows = allVideoRows.filter((v) => !stopped(v));
    const videos: VideoMeta[] = videoRows.map((v) => ({
      id: v.id,
      platform: v.platform,
      // A single video keeps its handle's account row for the username, but
      // is not one of a tracked account's videos.
      accountId: v.tracking_mode === "single" ? null : v.account_id,
      username: v.handle ?? handleFromUrl(v.url) ?? "",
      url: v.url,
      caption: v.caption,
      uploadDay: v.uploaded_at ? new Date(v.uploaded_at).toISOString().slice(0, 10) : null,
      uploadedAt: v.uploaded_at ? new Date(v.uploaded_at).toISOString() : null,
      firstSeenAt: v.first_seen_at,
      // Our own collectors' last read, not an import.
      // YouTube has no collector of ours: it keeps any source's last read.
      lastRefreshedAt:
        ownReads && v.platform in CADENCE ? (ownReads.own.get(v.id) ?? null) : v.last_captured_at,
      lengthSec: num(v.duration_seconds),
      sound: parseSound(v.sound),
      trackingMode: v.tracking_mode,
      flags: {
        removed: v.is_removed,
        private: v.is_private,
        hiddenStats: v.is_hidden,
        notSafe: false,
      },
      collectionIds: v.collection_ids ?? [],
      thumbnailSourceUrl: v.thumbnail_source_url ?? null,
      thumbnailPath: v.thumbnail_path ?? null,
    }));
    // Accounts that exist only to name single videos are not tracked accounts.
    const tracked = new Set(
      videoRows.filter((v) => v.tracking_mode === "account").map((v) => v.account_id),
    );
    const singlesOnly = new Set(
      videoRows
        .filter((v) => v.tracking_mode === "single" && !tracked.has(v.account_id))
        .map((v) => v.account_id),
    );
    // A stopped account (archived) leaves the list; its history stays.
    const accounts: AccountMeta[] = accountRows
      .filter((a) => !singlesOnly.has(a.id) && settings.get(a.id)?.status !== "archived")
      .map((a) => ({
        id: a.id,
        platform: a.platform,
        username: a.handle,
        url: profileUrl(a.platform, a.handle),
        // The rebuild tracks every video of an account; there is no window.
        trackingWindow: "all",
        addedAt: settings.get(a.id)?.created_at ?? null,
        videosOnPlatform: num(a.post_count),
        followers: num(a.followers),
        following: num(a.following),
        followersInRange: range ? { from: num(a.followers_from), to: num(a.followers_to) } : null,
        lastRefreshedAt: a.last_captured_at,
        paused: settings.get(a.id)?.status === "paused",
        flags: { removed: false, private: false },
        collectionIds: memberOf.get(a.id) ?? [],
      }));
    // Shared between requests: frozen so no reader can sort or edit it in place.
    return {
      videos: Object.freeze(videos) as VideoMeta[],
      accounts: Object.freeze(accounts) as AccountMeta[],
      readsAsOf: ownReads?.asOf ?? null,
    };
  }

  async function rowsAt(pairs: readonly (readonly [string, string])[]) {
    const out = new Map<string, DayRow>();
    // Every video at a day (the lifetime counts): once per data version for
    // every server instance (video_rows_at_shared).
    if (pairs.length > PAIRS) {
      const shared = await sharedRead<Array<DailyRecord & { video_id: string; at_day: string }>>(
        "video_rows_at_shared",
        {
          p_workspace_id: workspaceId,
          p_video_ids: pairs.map((p) => p[0]),
          p_days: pairs.map((p) => p[1]),
        },
      );
      if (shared) {
        for (const r of shared) out.set(`${r.video_id}|${r.at_day}`, dayRow(r));
        return out;
      }
    }
    const parts: (typeof pairs)[] = [];
    for (let i = 0; i < pairs.length; i += PAIRS) parts.push(pairs.slice(i, i + PAIRS));
    const results = await Promise.all(
      parts.map(
        async (part) =>
          must(
            await db.rpc("video_rows_at", {
              p_workspace_id: workspaceId,
              p_video_ids: part.map((p) => p[0]),
              p_days: part.map((p) => p[1]),
            }),
            "video rows",
          ) as Array<DailyRecord & { video_id: string; at_day: string }>,
      ),
    );
    for (const rows of results)
      for (const r of rows) out.set(`${r.video_id}|${r.at_day}`, dayRow(r));
    return out;
  }

  /** daily_totals, once per data version for every server instance (daily_totals_shared). */
  async function totals(videoIds: readonly string[], from: string, to: string) {
    const args = { p_workspace_id: workspaceId, p_video_ids: videoIds, p_from: from, p_to: to };
    const rows = ((await sharedRead<unknown[]>("daily_totals_shared", args)) ??
      (await pages("daily totals", (a, b) => db.rpc("daily_totals", args).range(a, b)))) as Array<
      Omit<DailyRecord, "method">
    >;
    return rows.map(totalsRow);
  }

  /**
   * rowsAt and totals on the platform's basis, for range lenses (lens_rows_at
   * and lens_daily_totals). Until that migration reaches the
   * database they read as rowsAt and totals.
   */
  async function lensRowsAt(pairs: readonly (readonly [string, string])[]) {
    // Every video at a range's ends in one call, once per data version for
    // every server instance (lens_rows_at_shared). PostgREST
    // answers at most 1,000 rows of a set, and 14 chunks at once took 8.7 s
    // of database time on a cold Overview against 0.4 s for one call.
    if (pairs.length > PAIRS) {
      const shared = await sharedRead<Array<DailyRecord & { video_id: string; at_day: string }>>(
        "lens_rows_at_shared",
        {
          p_workspace_id: workspaceId,
          p_video_ids: pairs.map((p) => p[0]),
          p_days: pairs.map((p) => p[1]),
        },
      );
      if (shared) {
        const out = new Map<string, DayRow>();
        for (const r of shared) out.set(`${r.video_id}|${r.at_day}`, dayRow(r));
        return out;
      }
    }
    const parts: (typeof pairs)[] = [];
    for (let i = 0; i < pairs.length; i += PAIRS) parts.push(pairs.slice(i, i + PAIRS));
    const results = await Promise.all(
      parts.map((part) =>
        db.rpc("lens_rows_at", {
          p_workspace_id: workspaceId,
          p_video_ids: part.map((p) => p[0]),
          p_days: part.map((p) => p[1]),
        }),
      ),
    );
    if (results.some((r) => missingFunction(r.error))) return rowsAt(pairs);
    const out = new Map<string, DayRow>();
    for (const res of results)
      for (const r of must(res, "lens rows") as Array<
        DailyRecord & { video_id: string; at_day: string }
      >)
        out.set(`${r.video_id}|${r.at_day}`, dayRow(r));
    return out;
  }

  async function lensTotals(
    videoIds: readonly string[],
    from: string,
    to: string,
  ): Promise<{ rows: TotalsRow[]; fallback: boolean }> {
    const args = { p_workspace_id: workspaceId, p_video_ids: videoIds, p_from: from, p_to: to };
    // Once per data version for every server instance (lens_daily_totals_shared).
    // If it gives up (a timeout, or another caller still computing at the
    // deadline), asking lens_daily_totals again would double the wait: the
    // stored totals answer, as a fallback (not kept).
    const shared = await sharedReadOutcome<Array<Omit<DailyRecord, "method">>>(
      "lens_daily_totals_shared",
      args,
    );
    if ("data" in shared) return { fallback: false, rows: shared.data.map(totalsRow) };
    if ("failed" in shared) return { rows: await totals(videoIds, from, to), fallback: true };
    const first = await db.rpc("lens_daily_totals", args).range(0, PAGE - 1);
    // Before the migration, or if the database gives up (its cost grows with
    // the range's days): the stored totals, never an error. Giving up is a
    // fallback (onFallback); a missing function is the answer until it lands.
    if (first.error) {
      if (missingFunction(first.error))
        return { rows: await totals(videoIds, from, to), fallback: false };
      console.warn(`tracking lens_daily_totals: ${first.error.message}`);
      return { rows: await totals(videoIds, from, to), fallback: true };
    }
    const rows = (must(first, "lens totals") ?? []) as Array<Omit<DailyRecord, "method">>;
    if (rows.length === PAGE)
      rows.push(
        ...(await pages<Omit<DailyRecord, "method">>("lens totals", (a, b) =>
          db.rpc("lens_daily_totals", args).range(a + PAGE, b + PAGE),
        )),
      );
    return { fallback: false, rows: rows.map(totalsRow) };
  }

  async function history(videoId: string, from: string, to: string) {
    const rows = (await pages("video history", (a, b) =>
      db
        .from("video_daily")
        .select("day, method, views, likes, comments, shares, saves")
        .eq("workspace_id", workspaceId)
        .eq("video_id", videoId)
        .gte("day", from)
        .lte("day", to)
        .order("day")
        .range(a, b),
    )) as DailyRecord[];
    return rows.map(dayRow);
  }

  // The ledger's reading: payout_views_at at upload day + the
  // program's bonus window, live on every collector read and exclusion.
  async function day30(videoIds: readonly string[]) {
    const today = now.toISOString().slice(0, 10);
    // The one program is the workspace's oldest group, as on the Creators page.
    const program = must(
      await db
        .from("creator_groups")
        .select("bonus_window_days")
        .eq("workspace_id", workspaceId)
        .order("created_at")
        .range(0, 0),
      "bonus window",
    ) as { bonus_window_days: number }[];
    const window = program[0]?.bonus_window_days ?? 30;
    const results = await Promise.all(
      chunks(videoIds, IN_LIST).map(
        async (part) =>
          must(
            await db
              .from("videos")
              .select("id, uploaded_at, vendor_upload_day")
              .eq("workspace_id", workspaceId)
              .in("id", part),
            "day 30 upload days",
          ) as Array<{
            id: string;
            uploaded_at: string | null;
            vendor_upload_day: string | null;
          }>,
      ),
    );
    const targets: Array<[id: string, uploadDay: string, targetDay: string]> = [];
    for (const rows of results)
      for (const v of rows) {
        const uploadDay = payoutUploadDay(v);
        if (uploadDay) targets.push([v.id, uploadDay, addDays(uploadDay, window)]);
      }
    const readings = await payoutReadings(
      client,
      targets.filter(([, , d]) => d <= today).map(([id, , d]) => [id, d] as const),
      today,
    );
    const out = new Map<string, Day30Reading>();
    for (const [id, uploadDay, targetDay] of targets) {
      const r = readings.get(`${id}|${targetDay}`);
      out.set(id, {
        uploadDay,
        targetDay,
        views: r?.views ?? null,
        method: targetDay > today ? "pending" : (r?.method ?? "missing"),
        firstReadAt: r?.method === "backfill" ? (r.capturedAt ?? null) : null,
      });
    }
    return out;
  }

  async function runs(): Promise<RunInfo[]> {
    const rows = must(
      await db
        .from("sync_runs")
        .select("job, status, started_at, finished_at")
        .eq("workspace_id", workspaceId)
        .order("started_at", { ascending: false })
        .limit(200),
      "sync runs",
    ) as Array<{ job: string; status: string; started_at: string; finished_at: string | null }>;
    return rows.map((r) => ({
      job: r.job,
      status: r.status,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
    }));
  }

  return {
    today: now.toISOString().slice(0, 10),
    now: now.toISOString(),

    catalog(range) {
      return memo(`catalog|${range?.from ?? ""}|${range?.to ?? ""}`, () => buildCatalog(range));
    },

    async rowsAt(pairs) {
      const k = await digest(pairs.map(([id, day]) => `${id}|${day}`));
      return memo(`rows at|${k}`, () => rowsAt(pairs));
    },

    async totals(videoIds, from, to) {
      const k = await digest(videoIds);
      return memo(`totals|${from}|${to}|${k}`, () => totals(videoIds, from, to));
    },

    async lensRowsAt(pairs) {
      const k = await digest(pairs.map(([id, day]) => `${id}|${day}`));
      return memo(`lens rows at|${k}`, () => lensRowsAt(pairs));
    },

    async lensTotals(videoIds, from, to) {
      const k = await digest(videoIds);
      // A fallback is answered, then leaves the memo: the next request asks
      // lens_daily_totals again.
      const read = await memo(
        `lens totals|${from}|${to}|${k}`,
        () => lensTotals(videoIds, from, to),
        (r) => !r.fallback,
      );
      if (read.fallback) onFallback?.();
      return read.rows;
    },

    history(videoId, from, to) {
      return memo(`history|${videoId}|${from}|${to}`, () => history(videoId, from, to));
    },

    async day30(videoIds) {
      const k = await digest(videoIds);
      return memo(`day30|${k}`, () => day30(videoIds));
    },

    runs() {
      return memo("runs", runs);
    },

    async thumbnailSources(videoIds) {
      const out = new Map<string, string | null>();
      const results = await Promise.all(
        chunks(videoIds, IN_LIST).map(
          async (part) =>
            must(
              await db
                .from("videos")
                .select("id, thumbnail_source_url")
                .eq("workspace_id", workspaceId)
                .in("id", part),
              "cover links",
            ) as Array<{ id: string; thumbnail_source_url: string | null }>,
        ),
      );
      for (const rows of results) for (const r of rows) out.set(r.id, r.thumbnail_source_url);
      return out;
    },

    async thumbnailLinks(paths) {
      const out = new Map<string, string>();
      // The service role signs anything, so only this workspace's own copies are signed.
      const own = paths.filter(
        (p) => p.startsWith(`${workspaceId}/`) && !p.split("/").includes(".."),
      );
      if (!own.length) return out;
      // Signed for two days: a response cached for the rest of its UTC day
      // (./response-cache) still hands out links good for a day, and the
      // bucket stays private.
      const { data, error } = await client.storage
        .from(THUMBNAIL_BUCKET)
        .createSignedUrls(own, 48 * 3600);
      if (error) return out;
      for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
      return out;
    },
  };
}
