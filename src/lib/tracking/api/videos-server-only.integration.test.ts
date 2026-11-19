// @vitest-environment node
// Videos are written by the server only, end to end through PostgREST: a
// member's session cannot plant a video with an upload day of their choosing
// or mark one removed, and a video the server holds takes the upload day the
// collector's listing reads, which is the day the payout ledger keys on.
// Skipped unless LOCAL_SUPABASE_TESTS=1:
//   supabase start -x studio,imgproxy,inbucket,vector,logflare,supavisor,edge-runtime,realtime,storage-api
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/api/videos-server-only.integration.test.ts
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { supabaseCollectorStore } from "../supabase-collector-store";
import { supabaseCreatorsSource } from "../payouts/supabase-source";
import { API_URL, localJwt, server, sql } from "./__tests__/local-stack";

const enabled = process.env.LOCAL_SUPABASE_TESTS === "1";

const tag = randomUUID().slice(0, 8);
const owner = randomUUID();
const member = randomUUID();
let ws: string;
let acc: string;
let tracked: string;

const asMember = () =>
  createClient(API_URL, localJwt({ role: "authenticated", sub: member }), {
    auth: { persistSession: false, autoRefreshToken: false },
  }).schema("tracking");

const row = async (externalId: string) =>
  (await sql(`select coalesce(json_agg(v), '[]') from (
     select uploaded_at, vendor_upload_day, tracking_mode, is_removed, account_id
     from tracking.videos where workspace_id = '${ws}' and external_id = '${externalId}') v;`)) as string;

describe.skipIf(!enabled)("videos are written by the server only, on a local stack", () => {
  beforeAll(async () => {
    ws = (
      await sql(`insert into public.workspaces (name, created_by)
                 values ('videos ${tag}', '${owner}') returning id;`)
    ).split("\n")[0];
    await sql(`insert into public.workspace_members (workspace_id, user_id, role)
               values ('${ws}', '${owner}', 'owner'), ('${ws}', '${member}', 'member')
               on conflict (workspace_id, user_id) do update set role = excluded.role;`);
    const creator = (
      await sql(`insert into tracking.creators (workspace_id, name)
                 values ('${ws}', 'Creator ${tag}') returning id;`)
    ).split("\n")[0];
    acc = (
      await sql(`insert into tracking.creator_accounts (workspace_id, creator_id, platform, handle)
                 values ('${ws}', '${creator}', 'tiktok', 'h_${tag}') returning id;`)
    ).split("\n")[0];
    tracked = `71${tag.replace(/\D/g, "0").padEnd(8, "0")}000000001`;
    await sql(`insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
               values ('${ws}', '${acc}', 'tiktok', '${tracked}',
                       'https://www.tiktok.com/@h_${tag}/video/${tracked}', '2026-09-01T12:00Z');`);
  });

  it("refuses a member's planted video with its own upload day and tracking mode", async () => {
    const planted = `72${tag.replace(/\D/g, "0").padEnd(8, "0")}000000002`;
    const { error } = await asMember()
      .from("videos")
      .insert({
        workspace_id: ws,
        platform: "tiktok",
        external_id: planted,
        url: `https://www.tiktok.com/@h_${tag}/video/${planted}`,
        tracking_mode: "account",
        uploaded_at: "2026-09-01T00:00:00Z",
        vendor_upload_day: "2026-10-15",
      });
    expect(error?.code).toBe("42501");
    expect(JSON.parse(await row(planted))).toEqual([]);

    const upsert = await asMember()
      .from("videos")
      .upsert(
        {
          workspace_id: ws,
          platform: "tiktok",
          external_id: tracked,
          url: `https://www.tiktok.com/@h_${tag}/video/${tracked}`,
          vendor_upload_day: "2026-10-15",
        },
        { onConflict: "workspace_id,platform,external_id" },
      );
    expect(upsert.error?.code).toBe("42501");
    expect(JSON.parse(await row(tracked))[0].vendor_upload_day).toBeNull();
  });

  it("refuses a member's PATCH is_removed, so collection and payout readings carry on", async () => {
    const { error } = await asMember()
      .from("videos")
      .update({ is_removed: true })
      .eq("workspace_id", ws)
      .eq("external_id", tracked);
    expect(error?.code).toBe("42501");
    expect(JSON.parse(await row(tracked))[0].is_removed).toBe(false);
  });

  it("a server row listed by the collector takes the listing's upload day, which the ledger uses", async () => {
    const id = `73${tag.replace(/\D/g, "0").padEnd(8, "0")}000000003`;
    const url = `https://www.tiktok.com/@h_${tag}/video/${id}`;
    const made = await server().schema("tracking").from("videos").insert({
      workspace_id: ws,
      account_id: acc,
      platform: "tiktok",
      external_id: id,
      url,
      uploaded_at: "2026-09-01T10:00:00Z",
    });
    expect(made.error).toBeNull();

    const store = supabaseCollectorStore(server(), ws, { platform: "tiktok" });
    await store.saveVideos(acc, [
      {
        externalId: id,
        handle: `h_${tag}`,
        url,
        uploadedAt: "2026-09-20T03:00:00.000Z",
        caption: "listed",
        durationSeconds: 12,
        sound: null,
        thumbnailUrl: null,
        views: 100,
        likes: 1,
        comments: 0,
        shares: 0,
        saves: 0,
      },
    ]);

    const stored = JSON.parse(await row(id))[0];
    expect(new Date(stored.uploaded_at).toISOString()).toBe("2026-09-20T03:00:00.000Z");
    expect(stored.vendor_upload_day).toBeNull();
    expect(stored.tracking_mode).toBe("account");

    const ledger = await supabaseCreatorsSource(
      server(),
      ws,
      new Date("2026-11-18T12:00:00Z"),
    ).videos([acc]);
    expect(ledger.find((v) => v.url === url)?.uploadDay).toBe("2026-09-20");
  });
});
