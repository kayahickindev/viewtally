// @vitest-environment node
// GET /videos/day30 serves the ledger's own day-30 number
// (tracking.payout_views_at on the payout day), against a real local stack
// through PostgREST. Skipped unless LOCAL_SUPABASE_TESTS=1:
//   supabase start -x studio,imgproxy,inbucket,vector,logflare,supavisor,edge-runtime,realtime,storage-api
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/api/day30.integration.test.ts
import { execFileSync } from "child_process";
import { createHmac, randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { addDays } from "../../shared/day-math";
import { supabaseCreatorsSource } from "../payouts/supabase-source";
import { createTrackingApi } from "./engine";
import { supabaseTrackingSource } from "./supabase-source";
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

function sql(text: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { input: text, encoding: "utf8" },
  ).trim();
}

const NOW = new Date("2026-10-29T12:00:00Z");
const TODAY = "2026-10-29";
const tag = randomUUID().slice(0, 8);
const ids: Record<string, string> = {};
let ws: string;

const server = () =>
  createClient(API_URL, localJwt({ role: "service_role" }), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

/** What the Creators page, its CSV and verify-day30 pay on: payout_views_at at upload day + the window. */
async function ledger(name: string, uploadDay: string, window = 30) {
  const day = addDays(uploadDay, window);
  const r = await supabaseCreatorsSource(server(), ws, NOW).readings([[ids[name], day]]);
  return r.get(`${ids[name]}|${day}`)!.views;
}

async function route(uploadDay: string) {
  const api = createTrackingApi(supabaseTrackingSource(server(), ws, NOW));
  return api.day30({}, uploadDay, uploadDay);
}

const rollup = (name: string) =>
  sql(`select tracking.rollup_video_daily('${ids[name]}', '${TODAY}');`);

describe.skipIf(!enabled)("GET /videos/day30 reads the ledger's basis", () => {
  beforeAll(() => {
    ws = sql(`insert into public.workspaces (name, created_by)
              values ('d30 ${tag}', gen_random_uuid()) returning id;`).split("\n")[0];
    const acc = sql(`insert into tracking.creator_accounts (workspace_id, platform, handle)
                     values ('${ws}', 'tiktok', 'd30_${tag}') returning id;`).split("\n")[0];
    // Excl: a read on day 30 that is later excluded. fresh: collector reads only,
    // no import, reaching day 30 on Oct 20. vendor: the imported upload day (Aug 1)
    // is a day before the UTC one (Aug 2), so the ledger reads Aug 31. vendor2:
    // the imported day (Sep 9) is two days after the UTC one (Sep 7), as for
    for (const [name, uploaded, vendor] of [
      ["excl", "2026-08-01T15:00Z", null],
      ["fresh", "2026-09-20T10:00Z", null],
      ["vendor", "2026-08-02T03:00Z", "2026-08-01"],
      ["vendor2", "2026-09-07T20:00Z", "2026-09-09"],
    ] as const)
      ids[name] = sql(`insert into tracking.videos
          (workspace_id, account_id, platform, external_id, url, uploaded_at, vendor_upload_day)
        values ('${ws}', '${acc}', 'tiktok', '${name}_${tag}', 'https://example.com/${name}_${tag}',
          '${uploaded}', ${vendor ? `'${vendor}'` : "null"}) returning id;`).split("\n")[0];
    const reads = [
      ["excl", "2026-08-20T12:00Z", 100],
      ["excl", "2026-08-31T12:00Z", 500],
      ["excl", "2026-09-05T12:00Z", 600],
      ["fresh", "2026-10-15T12:00Z", 1000],
      ["fresh", "2026-10-21T12:00Z", 2000],
      ["vendor", "2026-08-25T12:00Z", 100],
      ["vendor", "2026-09-05T12:00Z", 1200],
      ["vendor2", "2026-10-05T12:00Z", 100],
      ["vendor2", "2026-10-13T12:00Z", 900],
    ] as const;
    sql(`insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views) values
      ${reads.map(([n, at, views]) => `('${ws}', '${ids[n]}', '${at}', 'public', ${views})`).join(",\n")};`);
    // The collector rolls up after its reads.
    for (const n of Object.keys(ids)) rollup(n);
  });

  it("a new exclusion changes the route's answer the same way it changes the ledger's", async () => {
    const [before] = await route("2026-08-01").then((rs) =>
      rs.filter((r) => r.videoId === ids.excl),
    );
    expect(before.day30).toBe(500);
    expect(before.day30).toBe(await ledger("excl", "2026-08-01"));

    // An exclusion insert runs no rollup.
    sql(`insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
         select id, workspace_id, 'test' from tracking.video_snapshots
         where video_id = '${ids.excl}' and captured_at = '2026-08-31T12:00Z';`);
    const want = await ledger("excl", "2026-08-01");
    expect(want).toBe(443); // Aug 20 (100) to Sep 5 (600), floor at Aug 31
    const [after] = await route("2026-08-01").then((rs) =>
      rs.filter((r) => r.videoId === ids.excl),
    );
    expect(after.day30).toBe(want);
  });

  it("a video reaching day 30 after the last import gets its number from collector reads alone", async () => {
    const want = await ledger("fresh", "2026-09-20");
    expect(want).toBe(1833); // Oct 15 (1,000) to Oct 21 (2,000), floor at Oct 20
    const [row] = await route("2026-09-20");
    // One day-30 number per video, and it is the ledger's.
    expect(row).toEqual({
      videoId: ids.fresh,
      uploadDay: "2026-09-20",
      targetDay: "2026-10-20",
      day30: want,
      method: "interpolated",
    });
  });

  it("the route keys day 30 on the ledger's upload day (the imported one where there is one)", async () => {
    const want = await ledger("vendor", "2026-08-01");
    expect(want).toBe(700); // Aug 25 (100) to Sep 5 (1,200), floor at Aug 31
    const rows = await route("2026-08-01");
    const row = rows.find((r) => r.videoId === ids.vendor);
    expect(row).toMatchObject({ uploadDay: "2026-08-01", targetDay: "2026-08-31", day30: want });
  });

  it("an imported upload day two days after the UTC day is still found on its own day", async () => {
    const want = await ledger("vendor2", "2026-09-09");
    expect(want).toBe(500); // Oct 5 (100) to Oct 13 (900), floor at Oct 9
    const rows = await route("2026-09-09");
    expect(rows.find((r) => r.videoId === ids.vendor2)).toMatchObject({
      uploadDay: "2026-09-09",
      targetDay: "2026-10-09",
      day30: want,
    });
    // ...and not on the UTC day.
    expect((await route("2026-09-07")).some((r) => r.videoId === ids.vendor2)).toBe(false);
  });

  // Last: the program changes the window for every video of the workspace.
  it("the route reads the program's bonus window, as the ledger does", async () => {
    sql(`insert into tracking.creator_groups (workspace_id, name, bonus_window_days)
         values ('${ws}', 'program ${tag}', 7);`);
    const want = await ledger("fresh", "2026-09-20", 7);
    expect(want).toBe(1000); // nothing before Oct 15: backfilled from it
    const [row] = await route("2026-09-20");
    expect(row).toMatchObject({ targetDay: "2026-09-27", day30: want, method: "backfill" });
  });
});
