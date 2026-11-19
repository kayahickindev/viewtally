// @vitest-environment node
// a video the collector adds mid-run shows the same count on All
// Accounts, in the Overview's account filter and on All Videos. Check 16
// (2026-10-31 06:50Z) read All Accounts and the filter from bodies stored
// before the 02:20 ET run (23 reels) and All Videos computed live (24): the
// run's insert deferred its mark, so the data version, and every body stored
// under it, still named the data before the reel.
//
// Against a real local stack through PostgREST and the real /api/v1 handlers
// and response cache; only the caller's session is stubbed. Skipped unless
// LOCAL_SUPABASE_TESTS=1:
//   supabase start -x studio,imgproxy,inbucket,vector,logflare,supavisor,edge-runtime,realtime,storage-api
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/api/count-mid-run.integration.test.ts
import { execFileSync } from "child_process";
import { createHmac, randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { pending, USER } = vi.hoisted(() => ({
  pending: [] as Promise<unknown>[],
  USER: "10310310-3103-4103-8103-103103103103",
}));
vi.mock("@vercel/functions", () => ({ waitUntil: (p: Promise<unknown>) => pending.push(p) }));
// The session only: membership is read from the database by the real check.
vi.mock("@/lib/api-auth.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-auth.server")>()),
  authenticateUser: async () => ({ userId: USER }),
}));

import { Route as Accounts } from "@/routes/api/v1/accounts";
import { Route as Filter } from "@/routes/api/v1/overview.accounts";
import { Route as Videos } from "@/routes/api/v1/videos";
import { STALE_HEADER } from "./stale-refresh";
import { clearRevalidation } from "./revalidate.server";
import { localDbContainer } from "./__tests__/local-stack";

const enabled = process.env.LOCAL_SUPABASE_TESTS === "1";
const API_URL = process.env.LOCAL_API_URL || "http://127.0.0.1:54321";
const DB_CONTAINER = localDbContainer();

// The local stack's well-known demo JWT secret; not a real credential.
function localJwt(claims: object) {
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${b({ alg: "HS256", typ: "JWT" })}.${b({ iss: "supabase-demo", exp: 1983812996, ...claims })}`;
  return `${head}.${createHmac("sha256", "super-secret-jwt-token-with-at-least-32-characters-long").update(head).digest("base64url")}`;
}
const SERVICE = localJwt({ role: "service_role" });

function sql(text: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { input: text, encoding: "utf8" },
  ).trim();
}

const tag = randomUUID().slice(0, 8);
const today = new Date().toISOString().slice(0, 10);
const runId = randomUUID();
let ws: string;
let acc: string;

/** The collector's client: every write carries the run's id (run-marks.ts RUN_HEADER). */
const collector = () =>
  createClient(API_URL, SERVICE, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "x-tracking-run": runId } },
  }).schema("tracking");

/** saveVideos' upsert and saveSnapshots' insert, as one collector read of a reel. */
async function collectorRead(externalId: string, views: number) {
  const db = collector();
  const { data, error } = await db
    .from("videos")
    .upsert(
      {
        workspace_id: ws,
        account_id: acc,
        platform: "instagram",
        external_id: externalId,
        url: `https://www.instagram.com/reel/${externalId}`,
        uploaded_at: `${today}T00:48:28Z`,
      },
      { onConflict: "workspace_id,platform,external_id" },
    )
    .select("id")
    .single();
  if (error) throw new Error(`video: ${error.message}`);
  const snap = await db.from("video_snapshots").insert({
    workspace_id: ws,
    video_id: (data as { id: string }).id,
    captured_at: new Date().toISOString(),
    source: "public",
    views,
  });
  if (snap.error) throw new Error(`snapshot: ${snap.error.message}`);
  return (data as { id: string }).id;
}

type Handler = (a: { request: Request; params: Record<string, string> }) => Promise<Response>;
async function get<T>(route: unknown, path: string) {
  const handler = (route as { options: { server: { handlers: { GET: Handler } } } }).options.server
    .handlers.GET;
  const res = await handler({
    request: new Request(`http://app.test${path}`, { headers: { authorization: "Bearer t" } }),
    params: {},
  });
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return {
    data: ((await res.json()) as { data: T }).data,
    stale: res.headers.get(STALE_HEADER),
    cache: /cache;desc=(\w+)/.exec(res.headers.get("server-timing") ?? "")?.[1],
  };
}

/** Every background compute and store (waitUntil) has settled. */
async function drain() {
  while (pending.length) await Promise.allSettled(pending.splice(0));
}

/**
 * The three counts that must agree for the account (accountsVsVideos,
 * filterVsVideos), read as the pages read them: All Accounts and the filter as the
 * pages ask (no scope, the warm's own keys), All Videos in 500-row pages.
 */
async function counts() {
  const q = `workspaceId=${ws}`;
  const accounts = await get<Array<{ id: string; videosTracked: number }>>(
    Accounts,
    `/api/v1/accounts?${q}`,
  );
  const filter = await get<Array<{ id: string; videos: number }>>(
    Filter,
    `/api/v1/overview/accounts?${q}`,
  );
  const videos = await get<{ rows: Array<{ account: { id: string | null } }>; total: number }>(
    Videos,
    `/api/v1/videos?${q}&sort=views:desc&offset=0&limit=500`,
  );
  return {
    accounts: {
      n: accounts.data.find((a) => a.id === acc)?.videosTracked ?? 0,
      stale: accounts.stale,
    },
    filter: { n: filter.data.find((e) => e.id === acc)?.videos ?? 0, stale: filter.stale },
    videos: {
      n: videos.data.rows.filter((r) => r.account.id === acc).length,
      stale: videos.stale,
      total: videos.data.total,
    },
    filterTotal: filter.data.reduce((n, e) => n + e.videos, 0),
  };
}

const version = () => sql(`select tracking.data_version();`);

describe.skipIf(!enabled)("a video added mid-run", () => {
  beforeAll(async () => {
    process.env.SUPABASE_URL = API_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
    // A local build shares bodies through the response cache, as a deployment does.
    process.env.API_CACHE_BUILD = `it103-${tag}`;
    delete process.env.VERCEL;
    clearRevalidation();
    // This test's run must be the only one: run it on its own, never beside
    // another integration file that holds a run open (read-tracked's).
    if (sql(`select tracking.run_marks_pending();`) !== "f")
      throw new Error("another run's marks are pending: run this file on its own");
    ws = sql(`insert into public.workspaces (name, created_by)
              values ('count ${tag}', gen_random_uuid()) returning id;`).split("\n")[0];
    sql(`insert into public.workspace_members (workspace_id, user_id, role)
         values ('${ws}', '${USER}', 'member');`);
    acc = sql(`insert into tracking.creator_accounts (workspace_id, platform, handle)
               values ('${ws}', 'instagram', 'c103_${tag}') returning id;`).split("\n")[0];
    for (const [n, views] of [
      ["a", 1000],
      ["b", 2000],
    ] as const) {
      const id = sql(`insert into tracking.videos
          (workspace_id, account_id, platform, external_id, url, uploaded_at)
        values ('${ws}', '${acc}', 'instagram', '${n}_${tag}', 'https://www.instagram.com/reel/${n}_${tag}',
          '${today}T00:10:00Z') returning id;`).split("\n")[0];
      sql(`insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
           values ('${ws}', '${id}', now() - interval '2 hours', 'public', ${views});
           select tracking.rollup_video_daily('${id}', '${today}');`);
    }
  });

  afterAll(() => {
    if (!enabled) return;
    sql(`select tracking.finish_run('${runId}');`);
  });

  it("All Accounts, the filter and All Videos agree, and any answer behind is marked stale", async () => {
    // Before the run: the accounts group is stored, as the warm stores it.
    // All Videos' 500-row pages are not.
    const q = `workspaceId=${ws}`;
    await get(Accounts, `/api/v1/accounts?${q}`);
    await drain();
    expect((await get(Accounts, `/api/v1/accounts?${q}`)).cache).toBe("hit");
    expect((await get(Filter, `/api/v1/overview/accounts?${q}`)).cache).toBe("hit");
    const v0 = version();

    // The run starts and reads a known reel: a deferred mark, the version stays.
    const begun = await collector().rpc("begin_run", { p_run: runId });
    expect(begun.error).toBeNull();
    await collectorRead(`a_${tag}`, 1100);
    expect(sql(`select tracking.run_marks_pending();`)).toBe("t");
    expect(version()).toBe(v0);

    // The run discovers a new reel.
    await collectorRead(`new_${tag}`, 50);

    // At once: every answer either counts the new reel or says it is stale.
    const first = await counts();
    for (const [name, r] of Object.entries({
      accounts: first.accounts,
      filter: first.filter,
      videos: first.videos,
    }))
      if (r.n !== 3) expect(r.stale, `${name} says ${r.n} without ${STALE_HEADER}`).not.toBeNull();
    // Read as the pages read them: All Videos, stored by nobody, counts the reel.
    expect(first.videos).toMatchObject({ n: 3, stale: null });
    // The count it changed is a data change of its own, made in its transaction.
    expect(Number(version())).toBeGreaterThan(Number(v0));

    // Within the revalidation window (the stale answer's background compute):
    // the three agree on the new count, and nothing is stale.
    await drain();
    const settled = await counts();
    expect(settled).toMatchObject({
      accounts: { n: 3, stale: null },
      filter: { n: 3, stale: null },
      videos: { n: 3, stale: null },
    });
    expect(settled.filterTotal).toBe(settled.videos.total);

    // A second reel in the same run, read after every mid-run minute body
    // expired: All Accounts answers the run's base body, marked stale with
    // the base's version, never a cold compute and never unmarked.
    await collectorRead(`new2_${tag}`, 70);
    sql(`delete from tracking_cache.responses where workspace_id = '${ws}' and key like '~run%';`);
    const second = await get<Array<{ id: string; videosTracked: number }>>(
      Accounts,
      `/api/v1/accounts?${q}`,
    );
    expect(second.cache).toBe("stale");
    expect(second.stale).toBe(v0);
    const again = await counts();
    for (const [name, r] of Object.entries({
      accounts: again.accounts,
      filter: again.filter,
      videos: again.videos,
    }))
      if (r.n !== 4) expect(r.stale, `${name} says ${r.n} without ${STALE_HEADER}`).not.toBeNull();
    await drain();
    expect(await counts()).toMatchObject({
      accounts: { n: 4, stale: null },
      filter: { n: 4, stale: null },
      videos: { n: 4, stale: null },
    });

    // The run ends: its deferred marks move the version once more, and the
    // counts still agree.
    const ended = await collector().rpc("finish_run", { p_run: runId });
    expect(ended.error).toBeNull();
    await counts();
    await drain();
    expect(await counts()).toMatchObject({
      accounts: { n: 4, stale: null },
      filter: { n: 4, stale: null },
      videos: { n: 4, stale: null },
    });
  });
});
