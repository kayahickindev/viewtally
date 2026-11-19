// @vitest-environment node
// read-tracked.ts against a real local stack, beside a live
// collector run. Each new link gets exactly one attempt (a claim, then its
// snapshot or its miss reason), the collector's lock and pending marks are
// left alone, and read-tracked's own marks end as one data version mark.
// Skipped unless LOCAL_SUPABASE_TESTS=1:
//   supabase start -x studio,imgproxy,inbucket,vector,logflare,supavisor,edge-runtime,realtime,storage-api
//   LOCAL_SUPABASE_TESTS=1 bunx vitest run scripts/tracking/read-tracked.integration.test.ts
// It reads one public TikTok page (free); no key from this Mac is reachable:
// PATH has no `security` and HOME is empty, so there is no paid read.
import { execFileSync, spawn } from "child_process";
import { createHmac, randomUUID } from "crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIRST_READ_PENDING } from "../../src/lib/tracking/read-tracked";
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
// A public TikTok and one that does not exist. The default is a video on
// TikTok's own account; set LIVE_TIKTOK_URL to another public video if it is
// ever taken down.
const REAL_URL =
  process.env.LIVE_TIKTOK_URL || "https://www.tiktok.com/@tiktok/video/7665823355194363167";
const REAL = REAL_URL.match(/\/video\/(\d+)/)?.[1] ?? "";
const GONE = `99${Date.now()}`;
const collectorRun = randomUUID();
const BUN = execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
let ws: string;
let home: string;

function readTracked(): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(BUN, [join(__dirname, "read-tracked.ts"), "--once"], {
      env: {
        HOME: home,
        PATH: join(home, "bin"),
        SUPABASE_URL: API_URL,
        SUPABASE_SERVICE_ROLE_KEY: localJwt({ role: "service_role" }),
        WORKSPACE_ID: ws,
        YTDLP_PATH: join(home, "no-yt-dlp"),
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => resolve(`${out}${e.message}`));
    child.on("close", () => resolve(out));
  });
}

describe.skipIf(!enabled)("read-tracked beside a live collector run", () => {
  let before: number;
  let first: string;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "read-tracked-int-"));
    mkdirSync(join(home, "bin"));
    mkdirSync(join(home, ".local/share/viewtally"), { recursive: true });
    // A live collector holds its lock on this host.
    writeFileSync(join(home, ".local/share/viewtally/collect.lock"), String(process.pid));
    ws = sql(`insert into public.workspaces (name, created_by)
              values ('rt ${tag}', gen_random_uuid()) returning id;`).split("\n")[0];
    sql(`insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
         values ('${ws}', 'tiktok', '${REAL}', '${REAL_URL}', 'single'),
                ('${ws}', 'tiktok', '${GONE}', 'https://www.tiktok.com/@_/video/${GONE}', 'single');`);
    // ... and its run is registered, beating, with a mark pending.
    sql(`select tracking.begin_run('${collectorRun}');
         insert into tracking_cache.deferred_marks (xact, run_id)
         values (pg_current_xact_id(), '${collectorRun}');`);
    before = Number(sql(`select tracking.data_version();`));
    first = await readTracked();
    if (process.env.SHOW_OUTPUT) console.log(first);
  }, 120_000);

  afterAll(() => {
    sql(`delete from tracking_cache.deferred_marks where run_id = '${collectorRun}';
         update tracking_cache.collector_runs set finished_at = now() where run_id = '${collectorRun}';`);
    rmSync(home, { recursive: true, force: true });
  });

  it("reads the new links while the collector holds its lock, and leaves that lock alone", () => {
    expect(first).toContain("tiktok: 2 new tracked videos");
    // Its credits are recorded only at its end: no paid read beside it.
    expect(first).toContain("a collector is running; this run may spend 0");
    expect(readFileSync(join(home, ".local/share/viewtally/collect.lock"), "utf8")).toBe(
      String(process.pid),
    );
    expect(
      sql(
        `select count(*) from tracking.sync_runs where workspace_id = '${ws}' and job = 'tiktok-tracked';`,
      ),
    ).toBe("1");
  });

  it("gives the read link its numbers and clears its claim", () => {
    const row =
      sql(`select (select count(*) from tracking.video_snapshots s where s.video_id = v.id),
                            v.public_miss_at is null, v.uploaded_at is not null
                     from tracking.videos v where v.workspace_id = '${ws}' and v.external_id = '${REAL}';`);
    expect(row.split("|").slice(1)).toEqual(["t", "t"]);
    expect(Number(row.split("|")[0])).toBeGreaterThan(0);
  });

  it("keeps the missed link's attempt, with its reason, never the claim", () => {
    const row = sql(`select v.public_miss_at is not null, v.public_miss_reason
                     from tracking.videos v where v.workspace_id = '${ws}' and v.external_id = '${GONE}';`);
    const [at, reason] = row.split("|");
    expect(at).toBe("t");
    expect(reason).toMatch(/^read-tracked: first read missed/);
    expect(reason).not.toBe(FIRST_READ_PENDING);
  });

  it("ends its own marks as one data version mark, and never the collector's", () => {
    expect(Number(sql(`select tracking.data_version();`))).toBeGreaterThan(before);
    expect(
      sql(`select run_id from tracking_cache.deferred_marks where run_id in
                (select run_id from tracking_cache.deferred_marks) group by run_id;`),
    ).toBe(collectorRun);
    expect(
      sql(
        `select finished_at is null from tracking_cache.collector_runs where run_id = '${collectorRun}';`,
      ),
    ).toBe("t");
    // Read-tracked registered, and finished.
    expect(
      Number(
        sql(`select count(*) from tracking_cache.collector_runs
                       where run_id <> '${collectorRun}' and started_at > now() - interval '5 minutes'
                         and finished_at is not null;`),
      ),
    ).toBeGreaterThan(0);
  });

  it("never reads either link again, however often it looks", async () => {
    for (let i = 0; i < 3; i++) {
      const out = await readTracked();
      if (process.env.SHOW_OUTPUT) console.log(`again: ${out}`);
    }
    expect(
      sql(
        `select count(*) from tracking.sync_runs where workspace_id = '${ws}' and job = 'tiktok-tracked';`,
      ),
    ).toBe("1");
  }, 60_000);
});
