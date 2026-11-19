// @vitest-environment node
// An age-restricted reel stays tracked, and health says so honestly.
//
// Against a real local stack and the real collect.ts: ScrapeCreators is a
// fixture server (SCRAPECREATORS_BASE_URL) that answers the reel's post read
// with a 403 "the post is age restricted" (no credit charged).
// 1. A collect records the restriction on the video. With no fallback read
//    within a promise, collector health has an ERROR naming the reel.
// 2. When the post read gets through again, the restriction is cleared.
// Skipped unless LOCAL_SUPABASE_TESTS=1:
//   supabase start -x studio,imgproxy,inbucket,vector,logflare,supavisor,edge-runtime,realtime,storage-api
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run scripts/tracking/restricted-reels.integration.test.ts
// HOME is a temp dir and the ScrapeCreators key is the fixture's "fixture".
import { execFileSync, spawn } from "child_process";
import { createHmac, randomUUID } from "crypto";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localDbContainer } from "../../src/lib/tracking/api/__tests__/local-stack";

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

const tag = randomUUID().slice(0, 8);
const REEL = "CReel100010";
const OPEN = "OpenReel";
const HANDLE = `creator_${tag}`;
const BUN = execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
const NODE_DIR = dirname(
  execFileSync("sh", ["-c", "command -v node"], { encoding: "utf8" }).trim(),
);
const HOUR = 3_600_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

let ws: string;
let home: string;
let server: Server;
let scBase: string;
/** What the fixture answers for the reel's post read. */
let reelAnswer: "restricted" | "open" = "restricted";
const scCalls: string[] = [];

const AGE_RESTRICTED =
  "Shoot it looks like the post is age restricted :( We only scrape public data, so we sadly can't scrape this :( You will not be charged any credits for this.";

function scFixture(path: string, query: URLSearchParams): { status: number; body: object } {
  const secs = (msAgo: number) => Math.floor((Date.now() - msAgo) / 1000);
  if (path === "/v1/instagram/profile")
    return {
      status: 200,
      body: {
        credits_charged: 1,
        credits_remaining: 20_000,
        data: {
          user: {
            id: "1",
            username: HANDLE,
            full_name: "Lima",
            edge_followed_by: { count: 100 },
            edge_follow: { count: 1 },
            edge_owner_to_timeline_media: { count: 2 },
          },
        },
      },
    };
  if (path === "/v2/instagram/user/posts")
    return {
      status: 200,
      body: {
        credits_charged: 1,
        credits_remaining: 20_000,
        more_available: false,
        // The restricted reel never lists; the open one does.
        items: [
          {
            code: OPEN,
            product_type: "clips",
            taken_at: secs(2 * 24 * HOUR),
            play_count: 5000,
            ig_play_count: 5000,
            like_count: 10,
            comment_count: 1,
            video_duration: 20,
            caption: "open",
            user: { username: HANDLE },
          },
        ],
      },
    };
  if (path === "/v1/instagram/post") {
    if (!String(query.get("url")).includes(REEL))
      return { status: 404, body: { error: "not_found" } };
    if (reelAnswer === "restricted")
      return { status: 403, body: { success: false, message: AGE_RESTRICTED } };
    return {
      status: 200,
      body: {
        credits_charged: 1,
        credits_remaining: 20_000,
        data: {
          xdt_shortcode_media: {
            shortcode: REEL,
            video_play_count: 9_240,
            taken_at_timestamp: secs(13 * 24 * HOUR),
            video_duration: 20,
            owner: { username: HANDLE },
            edge_media_to_caption: { edges: [] },
          },
        },
      },
    };
  }
  return { status: 404, body: { error: `no fixture for ${path}` } };
}

function env(extra: Record<string, string> = {}) {
  return {
    HOME: home,
    PATH: `${join(home, "bin")}:${NODE_DIR}`,
    SUPABASE_URL: API_URL,
    SUPABASE_SERVICE_ROLE_KEY: localJwt({ role: "service_role" }),
    WORKSPACE_ID: ws,
    SCRAPECREATORS_API_KEY: "fixture",
    SCRAPECREATORS_BASE_URL: scBase,
    YTDLP_PATH: join(home, "no-yt-dlp"),
    ...extra,
  };
}

function runScript(args: string[], extra: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(BUN, args, { env: env(extra) });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => resolve(`${out}${e.message}`));
    child.on("close", (code) => resolve(`${out}\n[exit ${code}]`));
  });
}

const collect = () =>
  runScript([join(__dirname, "collect.ts"), "--platforms=instagram", "--mode=full"]);

/** The newest collector-health row's lines. */
function healthLines(): string[] {
  const raw = sql(`select errors::text from tracking.sync_runs
                   where workspace_id = '${ws}' and job = 'collector-health'
                   order by id desc limit 1;`);
  return raw ? (JSON.parse(raw) as string[]) : [];
}

describe.skipIf(!enabled)("an age-restricted reel, end to end", () => {
  const out: Record<string, string> = {};

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "restricted-reels-"));
    mkdirSync(join(home, "bin"));
    mkdirSync(join(home, ".local/share/viewtally"), { recursive: true });
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://fixture");
      scCalls.push(
        `${url.pathname}?${url.searchParams.get("url") ?? url.searchParams.get("handle") ?? ""}`,
      );
      const { status, body } = scFixture(url.pathname, url.searchParams);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    scBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    ws = sql(`insert into public.workspaces (name, created_by)
              values ('restricted ${tag}', gen_random_uuid()) returning id;`).split("\n")[0];
    // Instagram_only, with its Facebook search done: the daily import never
    // takes its reels unless they are restricted.
    const acc = sql(`insert into tracking.creator_accounts
                       (workspace_id, platform, handle, views_basis, crosspost_checked_at)
                     values ('${ws}', 'instagram', '${HANDLE}', 'instagram_only', now())
                     returning id;`).split("\n")[0];
    sql(`insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at, first_seen_at)
         values ('${ws}', '${acc}', 'instagram', '${REEL}', 'https://www.instagram.com/reel/${REEL}',
                 '${iso(13 * 24 * HOUR)}', '${iso(13 * 24 * HOUR)}');
         insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
         select '${ws}', id, '${iso(20 * HOUR)}', 'scrapecreators', 8779, 8779
         from tracking.videos where workspace_id = '${ws}' and external_id = '${REEL}';`);

    out.collect1 = await collect();
    out.lines1 = JSON.stringify(healthLines());

    reelAnswer = "open";
    out.collect3 = await collect();
    out.lines3 = JSON.stringify(healthLines());
    if (process.env.SHOW_OUTPUT)
      for (const [k, v] of Object.entries(out)) console.log(`== ${k}\n${v}`);
  }, 300_000);

  afterAll(async () => {
    await new Promise<void>((r) => server?.close(() => r()));
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("records the restriction on the video, and the run is not failed by it", () => {
    expect(out.collect1).toContain(`unlisted reel ${REEL}: /v1/instagram/post HTTP 403: Shoot`);
    expect(out.collect1).toContain("(age restricted, recorded on the video)");
    expect(scCalls).toContain(`/v1/instagram/post?https://www.instagram.com/reel/${REEL}`);
    expect(
      sql(`select job, status from tracking.sync_runs where workspace_id = '${ws}'
           and job = 'instagram-full' order by id limit 1;`),
    ).toBe("instagram-full|ok");
  });

  it("with no fallback read within a promise, health has an ERROR naming the reel", () => {
    const lines = JSON.parse(out.lines1) as string[];
    const reel = lines.filter((l) => l.includes(REEL));
    expect(reel).toHaveLength(1);
    expect(reel[0]).toMatch(
      new RegExp(
        `^ERROR instagram @${HANDLE}: reel ${REEL} age restricted since .+Z, no source read it within its promise \\(last read: scrapecreators at .+Z\\)$`,
      ),
    );
  });

  it("a post read that gets through clears the restriction and the reel is read", () => {
    expect(
      sql(`select restricted_at is null, restricted_reason is null from tracking.videos
           where workspace_id = '${ws}' and external_id = '${REEL}';`),
    ).toBe("t|t");
    expect(
      sql(`select s.views from tracking.video_snapshots s join tracking.videos v on v.id = s.video_id
           where v.workspace_id = '${ws}' and v.external_id = '${REEL}' and s.source = 'scrapecreators'
           order by s.captured_at desc limit 1;`),
    ).toBe("9240");
    expect((JSON.parse(out.lines3) as string[]).filter((l) => l.includes(REEL))).toEqual([]);
  });
});
