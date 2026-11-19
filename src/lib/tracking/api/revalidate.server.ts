// Stale-while-revalidate and this instance's revalidation state (// moved verbatim from ./http.server): every per-instance revalidation memo
// lives here.

import { waitUntil } from "@vercel/functions";
import { type ReadName } from "./reads";
import { cacheClaim, cacheGet, claimKey, cachePut } from "./response-cache";
import { fillFreshness, fillViews } from "./fill.server";
import {
  collectionViews,
  LISTS_PART_ID,
  pageGroup,
  type View,
  viewKey,
  warmClaimKey,
  type WarmPart,
  warmParts,
} from "./warm-plan";
import { admin } from "./workspace-api.server";

/**
 * The part a stale read revalidates under: its page group, its
 * collection's first visit, All Videos' first page or the Last 30 days lists
 * when the read is one of theirs, so one instance computes what a
 * page fires together; else the read alone (null).
 */
export function staleGroup(
  build: string,
  now: Date,
  route: ReadName,
  params: Record<string, string>,
  query: URLSearchParams,
  key: string,
): WarmPart | null {
  const today = now.toISOString().slice(0, 10);
  const mine = (views: View[]) => views.some((v) => viewKey(build, now, v) === key);
  const group = pageGroup(route, query);
  if (group && mine(group.views)) return group;
  const collection = query.get("collectionIds");
  if (collection && !Object.keys(params).length) {
    const views = collectionViews(collection, today);
    if (mine(views)) return { id: `collection|${collection}`, views };
  }
  const parts = warmParts(today);
  return (
    parts.find((p) => (p.id === "videos|page1" || p.id === LISTS_PART_ID) && mine(p.views)) ?? null
  );
}

/** Whether a warm computes `part`: a default part of today's, or a collection's first visit. */
const isWarmPart = (part: WarmPart, now: Date) =>
  part.id.startsWith("collection|") ||
  warmParts(now.toISOString().slice(0, 10)).some((p) => p.id === part.id);

/** Revalidations in flight on this instance, by workspace, version and claim. */
const revalidating = new Set<string>();

/**
 * How long a stale read leaves its part to the instance that claimed it
 * before computing it too: a part's cold compute takes seconds, up to about
 * 30 s on a database still busy from a run.
 */
const REVALIDATE_HOLD_MS = 60_000;

/**
 * Stale-while-revalidate: the current version's bodies for a
 * read answered stale, computed in the background once per instance, and
 * once per part and version across instances (the part's claim, shared with
 * the warm and the page groups). A read in no part (`part` null) is
 * computed alone by `alone`, once per instance; `flightKey` names it.
 */
export function revalidate(
  workspaceId: string,
  version: string,
  now: Date,
  build: string,
  part: WarmPart | null,
  alone: () => Promise<unknown>,
  flightKey = "",
) {
  const groupKey = part ? claimKey(build, now.toISOString().slice(0, 10), part.id) : null;
  const flight = `${workspaceId}|${version}|${groupKey ?? flightKey}`;
  if (revalidating.has(flight)) return;
  revalidating.add(flight);
  const run = (async () => {
    // A read the warm computes is left to a warm that is running; any other
    // (a custom range, a pane) is revalidated at once.
    if (
      part &&
      isWarmPart(part, now) &&
      (await warmRunning(workspaceId, version, build, now, part.id.startsWith("collection|")))
    )
      return;
    if (!part || !groupKey) return void (await alone());
    const claim = await cacheClaim(admin(), workspaceId, version, groupKey);
    if (claim && !claim.mine) {
      const done = await cacheGet(admin(), workspaceId, `${groupKey}|done`);
      // Its holder stored what it could; a body still missing (a fallback
      // answer) is computed here. A holder still within its time is left be.
      const finished = done?.version === version && done.body != null;
      if (!finished && Date.now() - claim.at < REVALIDATE_HOLD_MS) return;
    }
    try {
      await (part.freshness
        ? fillFreshness(workspaceId, now, build)
        : fillViews(workspaceId, now, build, part.views));
    } finally {
      if (claim?.mine) await cachePut(admin(), workspaceId, version, `${groupKey}|done`, "done");
    }
  })()
    .catch((e) =>
      console.warn(`tracking revalidate ${part?.id ?? "read"}: ${(e as Error).message}`),
    )
    .finally(() => revalidating.delete(flight));
  waitUntil(run);
}

/**
 * Whether a warm is running at `version` (its claim, this slot's or the
 * last, not done and within WARM_HOLD_MS): a stale read then leaves its part
 * to the warm, so right after a run the database computes one part at a
 * time and the readers' lookups stay fast.
 */
async function warmRunning(
  workspaceId: string,
  version: string,
  build: string,
  now: Date,
  /** Only a warm that computes collections counts (the run start's and a member write's do not). */
  collections = false,
) {
  const memo = `${workspaceId}|${version}|${collections}`;
  const seen = warmSeen.get(memo);
  if (seen && Date.now() - seen.at < WARM_SEEN_MS) return seen.running;
  const running = await warmRunningNow(workspaceId, version, build, now, collections);
  warmSeen.set(memo, { at: Date.now(), running });
  if (warmSeen.size > 64) warmSeen.delete(warmSeen.keys().next().value!);
  return running;
}

/** warmRunning's last answer per workspace and version on this instance, for WARM_SEEN_MS. */
const warmSeen = new Map<string, { at: number; running: boolean }>();
const WARM_SEEN_MS = 5_000;

/** For tests. */
export function clearRevalidation() {
  warmSeen.clear();
  revalidating.clear();
}

async function warmRunningNow(
  workspaceId: string,
  version: string,
  build: string,
  now: Date,
  collections: boolean,
) {
  for (const back of [0, 1]) {
    const key = warmClaimKey(build, now, back);
    const [held, done, withCollections] = await Promise.all([
      cacheGet(admin(), workspaceId, key),
      cacheGet(admin(), workspaceId, `${key}|done`),
      collections ? cacheGet(admin(), workspaceId, `${key}|collections`) : null,
    ]);
    if (held?.version !== version || held.body == null) continue;
    if (done?.version === version && done.body != null) continue;
    if (collections && (withCollections?.version !== version || withCollections.body == null))
      continue;
    if (Date.now() - Number(held.body.split("|")[0]) < WARM_HOLD_MS) return true;
  }
  return false;
}

/**
 * How long a warm's claim keeps another warm of its version away: the
 * default views, the collections' 60 s budget, the last collection, and margin.
 */
export const WARM_HOLD_MS = 180_000;
