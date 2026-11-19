// @vitest-environment node
// Who a post pays, end to end on a local stack: a video tracked by link that
// its account's listing then returns is counted for the account's creator; a
// listing of another account never moves a video; a Facebook copy of a
// combined Instagram reel pays once; and a roster save checks every account
// before it writes, and never takes another creator's account unasked.
// Skipped unless LOCAL_SUPABASE_TESTS=1:
//   supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/payouts/attribution.integration.test.ts
import { randomUUID } from "crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { runInstagramCollector } from "../meta-collector";
import type { ScClient } from "../scrapecreators";
import { supabaseCollectorStore } from "../supabase-collector-store";
import type { TikTokVideo } from "../tiktok";
import { server, sql } from "../api/__tests__/local-stack";
import { isoWeek } from "../url-state";
import { createCreatorsApi } from "./engine";
import { supabaseCreatorsSource } from "./supabase-source";

const enabled = process.env.LOCAL_SUPABASE_TESTS === "1";

const tag = randomUUID().slice(0, 8);
const DAY = 86_400_000;
let ws: string;
let lima: string;
let mike: string;
let igLinked: string;
let igCombined: string;
let fbPage: string;
let igMike: string;

const one = async (text: string) => (await sql(text)).split("\n")[0];
const videoRow = async (externalId: string) =>
  JSON.parse(
    await sql(`select coalesce(json_agg(v), '[]') from (
       select id, account_id, tracking_mode from tracking.videos
       where workspace_id = '${ws}' and external_id = '${externalId}') v;`),
  )[0] as { id: string; account_id: string | null; tracking_mode: string } | undefined;

const reel = (code: string, handle: string): TikTokVideo => ({
  externalId: code,
  handle,
  url: `https://www.instagram.com/reel/${code}/`,
  uploadedAt: new Date(Date.now() - DAY).toISOString(),
  caption: "listed",
  durationSeconds: 10,
  sound: null,
  views: 100,
  likes: 1,
  comments: 0,
  shares: null,
  saves: null,
});

describe.skipIf(!enabled)("who a post pays, on a local stack", () => {
  beforeAll(async () => {
    const owner = randomUUID();
    ws = await one(`insert into public.workspaces (name, created_by)
                    values ('attribution ${tag}', '${owner}') returning id;`);
    const group = await one(`insert into tracking.creator_groups (workspace_id, name, milestones)
      values ('${ws}', 'Program ${tag}', '[{"views": 10000, "cents": 1000}]') returning id;`);
    lima = await one(`insert into tracking.creators (workspace_id, name, group_id)
                      values ('${ws}', 'Lima ${tag}', '${group}') returning id;`);
    mike = await one(`insert into tracking.creators (workspace_id, name, group_id)
                      values ('${ws}', 'Mike ${tag}', '${group}') returning id;`);
    const account = (creator: string | null, platform: string, handle: string, basis: string) =>
      one(`insert into tracking.creator_accounts (workspace_id, creator_id, platform, handle,
             views_basis, crosspost_checked_at)
           values ('${ws}', ${creator ? `'${creator}'` : "null"}, '${platform}', '${handle}',
             '${basis}', now()) returning id;`);
    igLinked = await account(lima, "instagram", `lima_${tag}`, "instagram_only");
    igCombined = await account(lima, "instagram", `lima_combined_${tag}`, "combined");
    fbPage = await account(lima, "facebook", `lima_page_${tag}`, "unverified");
    igMike = await account(mike, "instagram", `mike_${tag}`, "instagram_only");
  });

  it("a video tracked by link and then listed by its account is on its creator's ledger", async () => {
    const code = `F1${tag}`;
    // As Track Videos writes it: a single with no account (an Instagram link names none).
    await sql(`insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
               values ('${ws}', 'instagram', '${code}', 'https://www.instagram.com/reel/${code}/', 'single');`);
    const taken = Math.floor((Date.now() - DAY) / 1000);
    const sc: ScClient = {
      creditsUsed: () => 0,
      async get(route, params) {
        if (route === "/v2/instagram/user/posts")
          return {
            items:
              params.handle === `lima_${tag}`
                ? [
                    {
                      code,
                      product_type: "clips",
                      taken_at: taken,
                      like_count: 1,
                      comment_count: 0,
                      play_count: 12000,
                      ig_play_count: 12000,
                      video_duration: 10,
                      user: { username: `lima_${tag}` },
                    },
                  ]
                : [],
            more_available: false,
          };
        if (route === "/v1/instagram/post")
          return {
            data: {
              xdt_shortcode_media: {
                shortcode: code,
                video_play_count: 12000,
                taken_at_timestamp: taken,
                video_duration: 10,
                owner: { username: `lima_${tag}` },
              },
            },
          };
        throw new Error(`${route} HTTP 404: no route`);
      },
    };
    const run = await runInstagramCollector(
      supabaseCollectorStore(server(), ws, { platform: "instagram", log: () => {} }),
      sc,
      { now: () => new Date(), readProfiles: false, onlyHandles: [`lima_${tag}`] },
    );
    expect(run.counts.errors).toEqual([]);

    expect(await videoRow(code)).toMatchObject({ account_id: igLinked, tracking_mode: "account" });
    const videos = await supabaseCreatorsSource(server(), ws).videos([igLinked]);
    expect(videos.map((v) => v.id)).toContain((await videoRow(code))!.id);
  });

  it("a later listing of another account never moves a video, and logs the conflict", async () => {
    const lines: string[] = [];
    const store = supabaseCollectorStore(server(), ws, {
      platform: "instagram",
      log: (l) => lines.push(l),
    });
    const code = `F3${tag}`;
    await store.saveVideos(igLinked, [reel(code, `lima_${tag}`)]);
    await store.saveVideos(igMike, [reel(code, `lima_${tag}`)]);
    expect(await videoRow(code)).toMatchObject({ account_id: igLinked, tracking_mode: "account" });
    expect(lines).toEqual([
      `instagram video ${code}: listed by account ${igMike}, kept on account ${igLinked}`,
    ]);
  });

  it("the Facebook copy of a combined reel pays once, through the reel", async () => {
    const day = new Date(Date.now() - 40 * DAY).toISOString().slice(0, 10);
    await sql(`
      with ig as (
        insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at,
          crosspost_external_id, crosspost_checked_at)
        values ('${ws}', '${igCombined}', 'instagram', 'F2IG${tag}', 'https://www.instagram.com/reel/F2IG${tag}/',
          '${day}T12:00Z', 'F2FB${tag}', '${day}T13:00Z') returning id),
      fb as (
        insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
        values ('${ws}', '${fbPage}', 'facebook', 'F2FB${tag}', 'https://www.facebook.com/reel/F2FB${tag}',
          '${day}T12:00Z') returning id)
      insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
      select '${ws}'::uuid, ig.id, '${day}'::date + 30 + time '20:00', 'scrapecreators'::tracking.data_source, 30000, 18000::bigint from ig
      union all
      select '${ws}'::uuid, fb.id, '${day}'::date + 30 + time '20:00', 'scrapecreators', 12000, null from fb;`);
    const view = await createCreatorsApi(supabaseCreatorsSource(server(), ws)).overview(
      isoWeek(day),
    );
    const earning = view.rows
      .flatMap((r) => r.lines)
      .filter((l) => l.uploadDay === day && l.milestoneCents > 0);
    expect(earning.map((l) => [l.platform, l.views])).toEqual([["instagram", 30000]]);
  });

  it("a roster save refuses a bad or taken account before any write, and moves one only when asked", async () => {
    const source = supabaseCreatorsSource(server(), ws);
    const group = await one(`select id from tracking.creator_groups where workspace_id = '${ws}';`);
    const count = async () =>
      Number(await one(`select count(*) from tracking.creators where workspace_id = '${ws}';`));
    const before = await count();

    await expect(
      source.saveCreator(null, { name: "Bad", accountIds: ["x"], groupId: group }, null),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      source.saveCreator(null, { name: "Stale", accountIds: [randomUUID()], groupId: group }, null),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      source.saveCreator(null, { name: "Taker", accountIds: [igMike], groupId: group }, null),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining(`@mike_${tag}`) });
    expect(await count()).toBe(before);

    const taker = await source.saveCreator(
      null,
      { name: "Taker", accountIds: [igMike], groupId: group, moveAccounts: true },
      null,
    );
    expect(
      await one(`select creator_id from tracking.creator_accounts where id = '${igMike}';`),
    ).toBe(taker);
    expect(await count()).toBe(before + 1);
    // Mike keeps his row; only the account moved.
    expect(await one(`select name from tracking.creators where id = '${mike}';`)).toBe(
      `Mike ${tag}`,
    );
  });
});
