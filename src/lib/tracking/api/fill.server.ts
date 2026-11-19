// Computes and stores reads, /freshness inputs and warm parts in the shared
// response cache (moved verbatim from ./http.server).

import { type MemoStats } from "./cache";
import { reads, type ReadName } from "./reads";
import { cacheClaim, cacheGet, claimKey, cachePut, MAX_CACHED_BODY } from "./response-cache";
import { parseScope } from "./scope";
import { freshnessKey, type View, viewKey, type WarmPart } from "./warm-plan";
import { admin, workspaceTrackingApi } from "./workspace-api.server";

/**
 * Computes one read and its exact JSON text, storing it in the shared
 * response cache under `version` when there is a key. `version` was read
 * before any data.
 */
export async function computeRead(
  route: ReadName,
  workspaceId: string,
  now: Date,
  query: URLSearchParams,
  params: Record<string, string>,
  stored: { key: string; version: string } | null,
  store: (put: Promise<void>) => void,
  stats?: MemoStats,
): Promise<{ json: string; fallback: boolean }> {
  let fallback = false;
  const api = await workspaceTrackingApi(
    admin(),
    workspaceId,
    now,
    stored?.version ?? null,
    stats,
    () => (fallback = true),
  );
  const data = await reads[route]({ api, scope: parseScope(query), query, params });
  // Every read answers an object or array; anything else is never stored.
  const json = JSON.stringify(data) as string | undefined;
  if (json === undefined) throw new Error(`${route} answered nothing`);
  // A search is typed letter by letter, and a body this large is rare: neither is kept.
  // A fallback answer (the database gave up under load) is answered, never stored.
  if (stored && !fallback && !query.get("search") && json.length <= MAX_CACHED_BODY)
    store(cachePut(admin(), workspaceId, stored.version, stored.key, json));
  return { json, fallback };
}

/** Computes /freshness's input at `version` (read before any data), storing it under `key`. */
export async function freshnessInputAt(
  workspaceId: string,
  now: Date,
  version: string | null,
  key: string | null,
  store: (put: Promise<void>) => void,
) {
  const api = await workspaceTrackingApi(admin(), workspaceId, now, version);
  const input = await api.freshnessInput();
  // One key per version, so its size is no growth risk: never held to MAX_CACHED_BODY
  // (6,830 videos already make it about 1 MB).
  if (key && version) store(cachePut(admin(), workspaceId, version, key, JSON.stringify(input)));
  return input;
}

/**
 * How long a page group's other reads wait for the holder's bodies,
 * from its claim. A cold 30-day series alone takes about 4 s in the
 * database; a read that gave up sooner computed it again beside the holder,
 * and three at once took 25 s. Past it a read
 * computes on its own, so a claim whose holder failed costs at most this
 * once, and nothing later in the same version.
 */
export const GROUP_WAIT_MS = 15_000;

/**
 * Computes and stores the views not yet cached at the current data version,
 * on this instance (one catalog read for all of them).
 */
export async function fillViews(workspaceId: string, now: Date, build: string, views: View[]) {
  const puts: Promise<void>[] = [];
  let cached = 0;
  // Every view settles before an error is reported, so one failure never
  // leaves the others' computes and puts untracked by waitUntil.
  const done = await Promise.allSettled(
    views.map(async (view) => {
      const q = new URLSearchParams({ workspaceId, ...view.query });
      const key = viewKey(build, now, view);
      const hit = await cacheGet(admin(), workspaceId, key);
      if (!hit) throw new Error("the response cache cannot be read");
      if (hit.body != null) return void cached++;
      await computeRead(
        view.route,
        workspaceId,
        now,
        q,
        view.params ?? {},
        { key, version: hit.version },
        (p) => puts.push(p),
      );
    }),
  );
  await Promise.allSettled(puts);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return cached;
}

/**
 * Polls the response cache for `key` until its body is stored, the data
 * version moves, the group's holder marks itself done (`doneKey`) without
 * it, or `until` (epoch ms) passes. Returns the body when it came,
 * and the version a read computed after it should use.
 */
export async function awaitBody(
  workspaceId: string,
  key: string,
  doneKey: string,
  version: string,
  until: number,
) {
  for (let step = 100; Date.now() < until; step = Math.min(step * 1.5, 250)) {
    await new Promise((r) => setTimeout(r, Math.min(step, Math.max(0, until - Date.now()))));
    const [look, done] = await Promise.all([
      cacheGet(admin(), workspaceId, key),
      cacheGet(admin(), workspaceId, doneKey),
    ]);
    if (!look) return { body: null, version: null };
    if (look.version !== version || look.body != null) return look;
    // The holder is done and stored no body for this read: compute it here.
    if (done?.version === version && done.body != null) return look;
  }
  return { body: null, version };
}

/** /freshness's input at the current version, unless stored; 1 when it was cached. */
export async function fillFreshness(workspaceId: string, now: Date, build: string) {
  const key = freshnessKey(build, now);
  const hit = await cacheGet(admin(), workspaceId, key);
  if (!hit) throw new Error("the response cache cannot be read");
  if (hit.body != null) return 1;
  const puts: Promise<void>[] = [];
  await freshnessInputAt(workspaceId, now, hit.version, key, (p) => puts.push(p));
  await Promise.allSettled(puts);
  return 0;
}

/**
 * Computes one part at the current data version, unless every view is
 * stored or another instance holds its claim (`held`). A claim whose holder
 * went quiet for PART_HOLD_MS without marking done is computed again here.
 */
export async function fillPart(workspaceId: string, now: Date, build: string, part: WarmPart) {
  const size = part.freshness ? 1 : part.views.length;
  const today = now.toISOString().slice(0, 10);
  const looks = await Promise.all(
    (part.freshness
      ? [freshnessKey(build, now)]
      : part.views.map((v) => viewKey(build, now, v))
    ).map((k) => cacheGet(admin(), workspaceId, k)),
  );
  if (looks.some((l) => !l)) throw new Error("the response cache cannot be read");
  if (looks.every((l) => l!.body != null)) return { warmed: 0, cached: size };
  const version = looks[0]!.version;
  const groupKey = claimKey(build, today, part.id);
  const claim = await cacheClaim(admin(), workspaceId, version, groupKey);
  if (claim && !claim.mine) {
    const done = await cacheGet(admin(), workspaceId, `${groupKey}|done`);
    const finished = done?.version === version && done.body != null;
    if (!finished && Date.now() - claim.at < PART_HOLD_MS)
      return { warmed: 0, cached: 0, held: true as const };
  }
  try {
    const cached = part.freshness
      ? await fillFreshness(workspaceId, now, build)
      : await fillViews(workspaceId, now, build, part.views);
    return { warmed: size - cached, cached };
  } finally {
    if (claim?.mine) await cachePut(admin(), workspaceId, version, `${groupKey}|done`, "done");
  }
}

/** How long a part's claim keeps another warm off it: a part takes seconds, 30 s at worst. */
const PART_HOLD_MS = 90_000;
