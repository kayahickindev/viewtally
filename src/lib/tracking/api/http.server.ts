// Shared handler for /api/v1/*: verifies the caller's Supabase session and
// workspace membership (?workspaceId=), then answers from tracking.* for that
// workspace only.

import type { SupabaseClient } from "@supabase/supabase-js";
import { waitUntil } from "@vercel/functions";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  AuthError,
  authenticateAndScope,
  authenticateUser,
  jsonError,
  memberContext,
} from "@/lib/api-auth.server";
import { type MemoStats } from "./cache";
import { freshnessFrom, type FreshnessInput } from "./engine";
import { type ReadName } from "./reads";
import {
  cacheBuild,
  cacheClaim,
  cacheLookup,
  claimKey,
  cachePut,
  responseKey,
} from "./response-cache";
import { BUILD_HEADER, buildKey, buildName } from "./build";
import {
  FALLBACK_HEADER,
  READS_AS_OF_HEADER,
  READS_VERSION_HEADER,
  STALE_HEADER,
} from "./stale-refresh";
import { admin } from "./workspace-api.server";
import { awaitBody, computeRead, fillViews, freshnessInputAt, GROUP_WAIT_MS } from "./fill.server";
import { revalidate, staleGroup } from "./revalidate.server";
import { warmSoon } from "./warm.server";
import { FRESHNESS_PART, freshnessKey, pageGroup, viewKey } from "./warm-plan";

function readError(e: unknown) {
  const status = (e as { status?: unknown }).status;
  if (!(e instanceof AuthError) && (status === 400 || status === 404))
    return Response.json({ error: { message: (e as Error).message } }, { status });
  return jsonError(e);
}

/**
 * GET /api/v1/build: the deployment that answers, for a workspace's member,
 * so a client can tell whether a new deployment has gone live.
 */
export async function buildHandler({ request }: { request: Request }) {
  try {
    await authenticateAndScope(request, new URL(request.url).searchParams.get("workspaceId"));
    const build = buildName();
    const res = Response.json({ data: build });
    res.headers.set("cache-control", "no-store");
    const key = buildKey(build);
    if (key) res.headers.set(BUILD_HEADER, key);
    return res;
  } catch (e) {
    return readError(e);
  }
}

/** One server instance, for Server-Timing: which instance answered. */
const instance = Math.random().toString(36).slice(2, 8);

/** Response.json({ data })'s exact bytes, from data's JSON text. */
function dataResponse(
  json: string,
  cache: "hit" | "wait" | "miss" | "off" | "stale",
  started: number,
  memo?: MemoStats,
  /** The data version a stale body is: the page reads it. */
  staleVersion?: string,
  /** The database gave up and stored totals answered: a client should ask again. */
  fallback = false,
) {
  const timing = [
    `cache;desc=${cache}`,
    `total;dur=${Math.round(performance.now() - started)}`,
    `instance;desc=${instance}`,
    ...(memo ? [`memo;desc="${memo.hits} hits ${memo.loads} loads"`] : []),
    ...(memo?.timings?.length ? [`loads;desc="${memo.timings.join(", ")}"`] : []),
  ];
  return new Response(`{"data":${json}}`, {
    headers: {
      "content-type": "application/json",
      "server-timing": timing.join(", "),
      ...(staleVersion ? { [STALE_HEADER]: staleVersion } : {}),
      ...(fallback ? { [FALLBACK_HEADER]: "1" } : {}),
    },
  });
}

/**
 * GET handler for a read in ./reads, answered from the response cache every
 * instance shares (./response-cache) when it holds this exact read at the
 * current data version, computed and stored otherwise.
 */
export function sharedReadHandler(route: ReadName) {
  return async ({
    request,
    params = {},
  }: {
    request: Request;
    params?: Record<string, string>;
  }) => {
    const started = performance.now();
    try {
      const url = new URL(request.url);
      const workspaceId = url.searchParams.get("workspaceId");
      const now = new Date();
      const build = cacheBuild();
      const key =
        build && workspaceId
          ? responseKey(build, now.toISOString().slice(0, 10), route, params, url.searchParams)
          : null;
      // AuthenticateAndScope, with the lookup beside the member check: only a
      // verified session reaches the cache, and nothing it read is answered
      // unless the caller is a member.
      const user = await authenticateUser(request);
      if (!workspaceId) throw new AuthError(400, "workspace_id required");
      const [ctx, hit] = await Promise.all([
        memberContext(user, workspaceId),
        key ? cacheLookup(admin(), workspaceId, key).catch(() => null) : null,
      ]);
      if (!ctx) throw new AuthError(403, "Not a member of this workspace");
      if (hit?.body != null) return dataResponse(hit.body, "hit", started);
      if (key && hit?.stale) {
        revalidate(
          ctx.workspaceId,
          hit.version,
          now,
          build!,
          staleGroup(build!, now, route, params, url.searchParams, key),
          async () => {
            const puts: Promise<void>[] = [];
            await computeRead(
              route,
              ctx.workspaceId,
              now,
              url.searchParams,
              params,
              { key, version: hit.version },
              (put) => puts.push(put),
            );
            await Promise.allSettled(puts);
          },
          key,
        );
        return dataResponse(hit.stale.body, "stale", started, undefined, hit.stale.version);
      }
      let version = hit?.version;
      const timings = [`lookup ${Math.round(performance.now() - started)}`];
      const group = key && version ? pageGroup(route, url.searchParams) : null;
      // Settled when this holder's own read is (the done marker waits for it).
      let ownSettled = () => {};
      let ownPut: Promise<void> | undefined;
      if (key && version && group?.views.some((v) => viewKey(build!, now, v) === key)) {
        const groupKey = claimKey(build!, now.toISOString().slice(0, 10), group.id);
        const claim = await cacheClaim(admin(), ctx.workspaceId, version, groupKey);
        timings.push(
          `group ${claim ? (claim.mine ? "holder" : "waiter") : "none"} ${Math.round(performance.now() - started)}`,
        );
        if (claim?.mine) {
          const rest = group.views.filter((v) => viewKey(build!, now, v) !== key);
          const own = new Promise<void>((r) => (ownSettled = r));
          const holderVersion = version;
          waitUntil(
            Promise.allSettled([
              fillViews(ctx.workspaceId, now, build!, rest).catch((e) =>
                console.warn(`tracking page group: ${(e as Error).message}`),
              ),
              own,
            ]).then(() =>
              // Every body this holder could store is stored: a waiter still
              // without its own (a fallback answer, a failed read) stops waiting.
              cachePut(admin(), ctx.workspaceId, holderVersion, `${groupKey}|done`, "done"),
            ),
          );
        } else if (claim) {
          // The holder's clock set `at`; never wait past this one's own limit.
          const until = Math.min(claim.at + GROUP_WAIT_MS, Date.now() + GROUP_WAIT_MS);
          const body = await awaitBody(ctx.workspaceId, key, `${groupKey}|done`, version, until);
          if (body.body != null) return dataResponse(body.body, "wait", started);
          version = body.version ?? undefined;
        }
      }
      const stats: MemoStats = {
        hits: 0,
        loads: 0,
        timings: [...timings, `compute from ${Math.round(performance.now() - started)}`],
      };
      const { json, fallback } = await computeRead(
        route,
        ctx.workspaceId,
        now,
        url.searchParams,
        params,
        key && version ? { key, version } : null,
        (put) => waitUntil((ownPut = put.catch(() => {}))),
        stats,
      ).finally(() => void (ownPut ?? Promise.resolve()).then(ownSettled));
      return dataResponse(
        json,
        key && version ? "miss" : "off",
        started,
        stats,
        undefined,
        fallback,
      );
    } catch (e) {
      return readError(e);
    }
  };
}

/**
 * GET /api/v1/freshness. Its answer reports the clock, so it is
 * never stored; it needs the whole catalog and every video's
 * own last read on whichever instance served it, about 1 s on a repeat
 * Overview whose other reads were 0.15 s hits. Its input, everything it reads
 * but the clock, is stored per data version like a response, and the answer
 * is computed from it with this request's clock.
 */
export async function freshnessHandler({ request }: { request: Request }) {
  const started = performance.now();
  try {
    const url = new URL(request.url);
    const ctx = await authenticateAndScope(request, url.searchParams.get("workspaceId"));
    const now = new Date();
    const build = cacheBuild();
    const key = build ? freshnessKey(build, now) : null;
    const hit = key ? await cacheLookup(admin(), ctx.workspaceId, key).catch(() => null) : null;
    // The previous version's input while this one's is computed.
    const stale = hit?.body == null ? hit?.stale : null;
    if (stale)
      revalidate(ctx.workspaceId, hit!.version, now, build!, FRESHNESS_PART, async () => {});
    const input =
      hit?.body != null || stale
        ? (JSON.parse(hit?.body ?? stale!.body) as FreshnessInput)
        : await freshnessInputAt(ctx.workspaceId, now, key && hit ? hit.version : null, key, (p) =>
            waitUntil(p.catch(() => {})),
          );
    const res = Response.json({ data: freshnessFrom(input, now.toISOString()) });
    res.headers.set(
      "server-timing",
      [
        `cache;desc=${hit?.body != null ? "hit" : stale ? "stale" : key && hit ? "miss" : "off"}`,
        `total;dur=${Math.round(performance.now() - started)}`,
        `instance;desc=${instance}`,
      ].join(", "),
    );
    if (stale) res.headers.set(STALE_HEADER, stale.version);
    if (input.readsAsOf) {
      res.headers.set(READS_AS_OF_HEADER, input.readsAsOf.snapshot);
      res.headers.set(READS_VERSION_HEADER, input.readsAsOf.version);
    }
    return res;
  } catch (e) {
    return readError(e);
  }
}

/** POST /api/v1/* writes: the same member check, then the JSON body for that workspace. */
export function trackingWriteHandler(
  run: (req: {
    client: SupabaseClient;
    workspaceId: string;
    body: Record<string, unknown>;
  }) => Promise<unknown>,
) {
  return async ({ request }: { request: Request }) => {
    try {
      const url = new URL(request.url);
      const ctx = await authenticateAndScope(request, url.searchParams.get("workspaceId"));
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== "object")
        return Response.json({ error: { message: "body must be JSON" } }, { status: 400 });
      const data = await run({
        client: supabaseAdmin as unknown as SupabaseClient,
        workspaceId: ctx.workspaceId,
        body,
      });
      warmSoon(ctx.workspaceId);
      return Response.json({ data });
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      if (!(e instanceof AuthError) && status === 400)
        return Response.json({ error: { message: (e as Error).message } }, { status });
      return jsonError(e);
    }
  };
}
