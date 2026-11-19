// The warms: one workspace's default views computed and stored at the current
// data version, the recovery cron, a member write's warm and the collector's
// warm endpoint (moved verbatim from ./http.server).

import { createHash, timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { jsonError } from "@/lib/api-auth.server";
import { cacheBuild, cacheClaim, cacheGet, cachePut, warmToken } from "./response-cache";
import { admin } from "./workspace-api.server";
import { fillPart, fillViews } from "./fill.server";
import { WARM_HOLD_MS } from "./revalidate.server";
import {
  defaultViews,
  MAX_FIRST_VIDEOS,
  trackedViews,
  viewKey,
  warmClaimKey,
  type WarmPart,
  warmParts,
} from "./warm-plan";

/**
 * Computes and stores the default views of one workspace at the current data
 * version, part by part in warmParts' order. One warm per
 * version and 10 minutes: the collector's, a member write's and
 * the recovery cron's never run side by side; a warm that finds another
 * holding the version answers `busy`. A part another instance holds (a
 * reader's page group, the collector's split warm) is left to it. A part
 * that fails is tried once more after the others, and never costs them.
 */
async function warmWorkspace(
  workspaceId: string,
  now = new Date(),
  {
    collections: withCollections = false,
    first = [],
  }: {
    /** Each live collection's first visit too (the collector's run end and the recovery cron). */
    collections?: boolean;
    /** Videos just read (read-tracked): trackedViews, computed before everything else. */
    first?: readonly string[];
  } = {},
) {
  const started = Date.now();
  const build = cacheBuild();
  if (!build) return { warmed: 0, cached: 0 };
  const today = now.toISOString().slice(0, 10);
  // Before the claim: a few views, which another warm of this version
  // (a member's write, the recovery cron) would compute last or not at all.
  let firstWarmed = 0;
  if (first.length) {
    const views = trackedViews(first.slice(0, MAX_FIRST_VIDEOS), today);
    try {
      firstWarmed = views.length - (await fillViews(workspaceId, now, build, views));
    } catch (e) {
      console.warn(`tracking warm: tracked videos: ${(e as Error).message}`);
    }
  }
  const tracked = first.length ? { firstWarmed } : {};
  const warmKey = warmClaimKey(build, now);
  const at = await cacheGet(admin(), workspaceId, warmKey);
  const claim = at ? await cacheClaim(admin(), workspaceId, at.version, warmKey) : null;
  if (claim && !claim.mine) {
    // Another warm holds this version; one that went quiet for 2 minutes
    // (its instance stopped) holds nothing, and this one warms after all.
    const done = await cacheGet(admin(), workspaceId, `${warmKey}|done`);
    const finished = done?.version === at!.version && done.body != null;
    if (!finished && Date.now() - claim.at < WARM_HOLD_MS)
      return { warmed: 0, cached: 0, busy: true, ...tracked };
  }
  // This warm marks the version done: the claim is its own, or it took over one gone quiet.
  const marksDone = claim != null;
  // Stale collection reads wait for this warm only when it computes collections.
  if (marksDone && withCollections)
    await cachePut(admin(), workspaceId, at!.version, `${warmKey}|collections`, "1");
  const ids = withCollections
    ? await liveCollections(workspaceId).catch((e) => {
        console.warn(`tracking warm: collections: ${(e as Error).message}`);
        return [] as string[];
      })
    : [];
  const parts = warmParts(today, ids);
  const tally = { warmed: 0, cached: 0, collections: 0, collectionViewsWarmed: 0 };
  const held: string[] = [];
  let failed: WarmPart[] = [];
  let collectionsLeft = 0;
  const fill = async (part: WarmPart) => {
    const r = await fillPart(workspaceId, now, build, part);
    if ("held" in r) return void held.push(part.id);
    // The counts are views; /freshness's input is not one.
    if (part.freshness) return;
    if (part.id.startsWith("collection|")) {
      tally.collections++;
      tally.collectionViewsWarmed += r.warmed;
    } else {
      tally.warmed += r.warmed;
      tally.cached += r.cached;
    }
  };
  // One part at a time, so the database never computes them all at once.
  for (const [i, part] of parts.entries()) {
    // No collection starts past COLLECTIONS_BUDGET_MS from the warm's start,
    // so the collector's call (120 s timeout) always gets its answer.
    if (part.id.startsWith("collection|") && Date.now() - started > COLLECTIONS_BUDGET_MS) {
      collectionsLeft = parts.length - i;
      break;
    }
    await fill(part).catch((e) => {
      console.warn(`tracking warm: ${part.id}: ${(e as Error).message}`);
      failed.push(part);
    });
  }
  // A part that failed (a statement timeout on a busy database) is tried once more.
  const again = failed;
  failed = [];
  for (const part of again)
    await fill(part).catch((e) => {
      console.warn(`tracking warm: ${part.id} again: ${(e as Error).message}`);
      failed.push(part);
    });
  if (marksDone) await cachePut(admin(), workspaceId, at!.version, `${warmKey}|done`, "done");
  return {
    ...tally,
    ...(held.length ? { held: held.length } : {}),
    ...(failed.length ? { failed: failed.map((p) => p.id) } : {}),
    ...(collectionsLeft ? { collectionsLeft } : {}),
    ...tracked,
  };
}

/** The warm's part ids for the collector's split warm. */
async function warmPlan(workspaceId: string, now: Date, withCollections: boolean) {
  const ids = withCollections ? await liveCollections(workspaceId) : [];
  return warmParts(now.toISOString().slice(0, 10), ids);
}

/** The workspace's collections that are not deleted. */
async function liveCollections(workspaceId: string): Promise<string[]> {
  const { data, error } = await admin()
    .schema("tracking")
    .from("collections")
    .select("id")
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .order("id");
  if (error) throw new Error(error.message);
  return (data as Array<{ id: string }>).map((r) => r.id);
}

/** A warm starts no collection past this; a collection takes seconds on a small database. */
const COLLECTIONS_BUDGET_MS = 60_000;

/** The workspaces with tracked accounts. */
async function trackedWorkspaces(): Promise<string[]> {
  const { data, error } = await admin().schema("tracking").rpc("tracked_workspaces");
  if (error) throw new Error(`tracked workspaces: ${error.message}`);
  return data as string[];
}

/**
 * The recovery warm, every minute from Vercel cron: each tracked
 * workspace whose Overview 7 d is not stored at the current data version is
 * warmed, unless a collector run is writing (its own warm follows its end).
 * So any version change nobody warmed (a dead run's marks ended by the
 * sweep, a new deployment, a new UTC day) is warm within about a minute.
 * One lookup per workspace when everything is warm.
 */
async function warmDue(now = new Date()) {
  const build = cacheBuild();
  if (!build) return { skipped: "no shared cache" };
  const { data: pending, error } = await admin().schema("tracking").rpc("run_marks_pending");
  if (error && error.code !== "PGRST202") throw new Error(`run_marks_pending: ${error.message}`);
  if (pending === true) return { skipped: "a collector run is writing" };
  const [week] = defaultViews(now.toISOString().slice(0, 10)).filter(
    (v) => v.route === "overview/series",
  );
  // One workspace at a time, so the database never computes several at once.
  const result: Record<string, unknown> = {};
  for (const workspaceId of await trackedWorkspaces()) {
    const hit = await cacheGet(admin(), workspaceId, viewKey(build, now, week));
    if (!hit) result[workspaceId] = "cache unreadable";
    else if (hit.body != null) result[workspaceId] = "warm";
    else
      result[workspaceId] = await warmWorkspace(workspaceId, now, { collections: true }).catch(
        (e) => `warm failed: ${(e as Error).message}`,
      );
  }
  return result;
}

/** GET /api/cron/tracking-warm, from Vercel cron with `Authorization: Bearer $CRON_SECRET`. */
export async function warmDueHandler({ request }: { request: Request }) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response("Not configured", { status: 503 });
  if (
    !timingSafeEqual(sha256(request.headers.get("authorization") ?? ""), sha256(`Bearer ${secret}`))
  )
    return new Response("Unauthorized", { status: 401 });
  try {
    return Response.json({ data: await warmDue() });
  } catch (e) {
    return jsonError(e);
  }
}

/** Per workspace on this instance: a warm running, and whether another write asked for one since. */
const warming = new Map<string, { again: boolean }>();

/**
 * After a member's write moved the data version: the default views computed
 * again in the background, so the page they return to is warm. Writes in
 * quick succession share one warm, plus one more after it for the last write.
 */
export function warmSoon(workspaceId: string) {
  const running = warming.get(workspaceId);
  if (running) {
    running.again = true;
    return;
  }
  const state = { again: false };
  warming.set(workspaceId, state);
  const run = async () => {
    do {
      state.again = false;
      await warmWorkspace(workspaceId).catch((e) =>
        console.warn(`tracking warm after write: ${(e as Error).message}`),
      );
    } while (state.again);
    warming.delete(workspaceId);
  };
  waitUntil(run());
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/**
 * POST /api/v1/warm?workspaceId=: the collector, right after its run, has the
 * default views computed at the new data version, so a first visit is warm.
 * read-tracked adds &videoIds= for the videos it read.
 * The collector's split warm asks &plan=1 for the part ids, then
 * sends one request per part (&part=id), in order: a small request per part,
 * and a failed part costs only itself.
 * Only a holder of TRACKING_WARM_SECRET may call it, with warmToken(secret)
 * (the secret itself never travels); the answer carries counts, never data.
 */
export async function warmHandler({ request }: { request: Request }) {
  const token = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim();
  const key = process.env.TRACKING_WARM_SECRET;
  if (!token || !key || !timingSafeEqual(sha256(token), sha256(warmToken(key))))
    return Response.json({ error: { message: "Not allowed" } }, { status: 401 });
  const workspaceId = new URL(request.url).searchParams.get("workspaceId") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId))
    return Response.json({ error: { message: "workspaceId required" } }, { status: 400 });
  const q = new URL(request.url).searchParams;
  // ?views=default: the default views only (a recovering run's warm before it writes).
  const collections = q.get("views") !== "default";
  // ?videoIds=a,b: the videos read-tracked just read, whose views come first.
  const first = (q.get("videoIds") ?? "").split(",").filter(Boolean);
  if (
    first.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
  )
    return Response.json({ error: { message: "videoIds must be video ids" } }, { status: 400 });
  try {
    const now = new Date();
    const build = cacheBuild();
    if (q.get("plan") === "1") {
      // The split warm holds the version's warm claim until &finish=1,
      // so the cron's and a member write's warms, and stale reads, leave the
      // version to it. Another warm holding it costs nothing: parts have claims of their own.
      // The plan answers the claim it took, and &finish=1 marks only that one done.
      let claim: { key: string; version: string; nonce: string } | undefined;
      if (build) {
        const key = warmClaimKey(build, now);
        const at = await cacheGet(admin(), workspaceId, key);
        const held = at ? await cacheClaim(admin(), workspaceId, at.version, key) : null;
        if (held?.mine) {
          claim = { key, version: at!.version, nonce: held.nonce };
          if (collections)
            await cachePut(admin(), workspaceId, at!.version, `${key}|collections`, "1");
        }
      }
      return Response.json({
        data: {
          parts: (await warmPlan(workspaceId, now, collections)).map((p) => p.id),
          ...(claim ? { claim } : {}),
        },
      });
    }
    if (q.get("finish") === "1") {
      const [key, version, nonce] = [q.get("claim"), q.get("version"), q.get("nonce")];
      let finished = false;
      // Only a warm claim (build|day|~page|warm|slot) this plan holds, at its own version.
      if (
        build &&
        key &&
        version &&
        nonce &&
        /^[^|]+\|\d{4}-\d\d-\d\d\|~page\|warm\|\d+$/.test(key)
      ) {
        const held = await cacheGet(admin(), workspaceId, key);
        if (held?.version === version && held.body === nonce) {
          await cachePut(admin(), workspaceId, version, `${key}|done`, "done");
          finished = true;
        }
      }
      return Response.json({ data: { finished } });
    }
    const partId = q.get("part");
    if (partId != null) {
      if (!build) return Response.json({ data: { part: partId, warmed: 0, cached: 0 } });
      const part = (await warmPlan(workspaceId, now, partId.startsWith("collection|"))).find(
        (p) => p.id === partId,
      );
      // A part from before a new UTC day (its range moved), or no part at all.
      if (!part) return Response.json({ error: { message: "unknown part" } }, { status: 400 });
      return Response.json({
        data: { part: partId, ...(await fillPart(workspaceId, now, build, part)) },
      });
    }
    return Response.json({
      data: await warmWorkspace(workspaceId, now, { collections, first }),
    });
  } catch (e) {
    return jsonError(e);
  }
}
