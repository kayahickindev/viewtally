/// <reference types="vitest/globals" />
/* global describe, it, expect */
// The run status table: every collector's job, status, counts and run-row
// calls for the same cases, in one golden. It pins how the three collectors
// end a run, including where they differ (a capped Meta run is `partial`, a
// TikTok run-level throw is `failed`). A change is written with
// GOLDEN_UPDATE=1 and reviewed in the diff.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fakeSc, memoryStore, type Handler } from "./__fixtures__/collector-fakes";
import { runFacebookCollector, runInstagramCollector } from "./meta-collector";
import { CreditCapError, type TikTokPaidRead } from "./scrapecreators";
import { parseListingEntry } from "./tiktok";
import {
  runTikTokCollector,
  type CollectorSources,
  type CollectorStore,
  type Day30Video,
  type RunCounts,
  type RunPlan,
  type SingleVideo,
  type TrackedAccount,
  type TrackedVideo,
} from "./tiktok-collector";

const GOLDEN = path.join(__dirname, "__golden__", "collector-run-status.json");
const NOW = new Date("2026-10-28T12:00:00Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY);
const secs = (d: Date) => Math.floor(d.getTime() / 1000);
const now = () => NOW;

type Call =
  | { call: "startRun"; job: string }
  | { call: "heartbeat" | "finishRun"; runId: number; status?: string; counts: RunCounts };

/** Records every run-row call, with the counts as they were at the call. */
function recorded<S extends Pick<CollectorStore, "startRun" | "finishRun">>(
  store: S & { heartbeat?: CollectorStore["heartbeat"] },
) {
  const calls: Call[] = [];
  const clone = (c: RunCounts) => ({ ...structuredClone(c), keys: Object.keys(c) });
  return {
    calls,
    store: Object.assign(store, {
      startRun: async (job: string) => {
        calls.push({ call: "startRun", job });
        return 1;
      },
      finishRun: async (runId: number, status: string, counts: RunCounts) => {
        calls.push({ call: "finishRun", runId, status, counts: clone(counts) });
      },
      ...(store.heartbeat
        ? {
            heartbeat: async (runId: number, counts: RunCounts) => {
              calls.push({ call: "heartbeat", runId, counts: clone(counts) });
            },
          }
        : {}),
    }) as S,
  };
}

async function row(calls: Call[], run: () => Promise<unknown>) {
  try {
    const r = (await run()) as { job: string; status: string; counts: RunCounts } | null;
    return r
      ? {
          job: r.job,
          status: r.status,
          counts: { ...structuredClone(r.counts), keys: Object.keys(r.counts) },
          calls,
        }
      : { result: null, calls };
  } catch (e) {
    return { rejects: e instanceof Error ? e.message : String(e), calls };
  }
}

const accountA: TrackedAccount = { id: "a", handle: "alpha", externalId: "a-id" };
const accountB: TrackedAccount = { id: "b", handle: "bravo", externalId: "b-id" };
const both = [accountA, accountB];

interface Case {
  accounts?: readonly TrackedAccount[];
  /** Which accounts' reads fail (not a cap). */
  failing?: readonly string[];
  /** A read error that fails no account. */
  softError?: boolean;
  /** The run throws outside any account (its singles read). */
  throws?: boolean;
  /** Paid reads allowed before the cap; with `capAt`, which paid read caps. */
  capAfter?: number;
  capAt?: "exact" | "missed" | "day30" | "listing" | "post";
  plan?: RunPlan;
  mode?: "auto" | "window" | "full";
  lastFull?: Date | null;
}

// TikTok ----------------------------------------------------------------------

const ttEntry = (id: string, ageDays: number, views: number) => ({
  id,
  timestamp: secs(at(ageDays)),
  view_count: views,
  like_count: 1,
  comment_count: 0,
  repost_count: 0,
  save_count: 0,
  uploader: "creator",
});
const ttProfile = `${"x".repeat(2000)}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(
  {
    __DEFAULT_SCOPE__: {
      "webapp.user-detail": {
        statusCode: 0,
        userInfo: {
          user: { id: "1", uniqueId: "creator" },
          stats: { followerCount: 5, videoCount: 2 },
        },
      },
    },
  },
)}</script>`;

async function tiktok(c: Case) {
  const big = c.capAt === "exact" ? 2_000_000 : 500;
  const listings: Record<string, unknown[]> = {
    alpha: [ttEntry("101", 1, big), ttEntry("102", 2, big)],
    bravo: [ttEntry("201", 1, big), ttEntry("202", 2, big)],
  };
  const sources: CollectorSources = {
    fetchHtml: async (url) => {
      if (c.softError && url.endsWith("@bravo")) return "no data here";
      if (url.includes("/video/")) return "no data here";
      return ttProfile;
    },
    ytdlp: async (args) => {
      if (args.includes("--skip-download")) throw new Error("yt-dlp: video unavailable");
      const handle = args[args.length - 1].split("@")[1];
      if (c.failing?.includes(handle)) throw new Error(`yt-dlp: ${handle} blocked`);
      return JSON.stringify({ entries: listings[handle] ?? [] });
    },
    sleep: async () => {},
  };
  let paid = 0;
  const paidRead = async (url: string): Promise<TikTokPaidRead | null> => {
    if (c.capAfter !== undefined && paid >= c.capAfter)
      throw new CreditCapError("credit cap reached");
    paid += 1;
    const id = url.split("/").pop()!;
    return { video: parseListingEntry(ttEntry(id, 1, 2_000_123))!, flags: [] };
  };
  const tracked: TrackedVideo[] =
    c.capAt === "missed"
      ? ["111", "112"].map((id) => ({
          id: `t-${id}`,
          externalId: id,
          url: "",
          uploadedAt: at(3).toISOString(),
          accountId: "a",
          publicMissAt: null,
          trackingMode: "account" as const,
        }))
      : [];
  const day30: Day30Video[] = ["301", "302"].map((id) => ({
    id: `d-${id}`,
    externalId: id,
    uploadedAt: at(30).toISOString(),
    paused: false,
    readToday: true,
    exactToday: false,
  }));
  const { store: base } = memoryStore({
    accounts: [...(c.accounts ?? both)],
    lastFull: c.lastFull === undefined ? at(1) : c.lastFull,
    tracked: c.capAt === "missed" ? tracked : undefined,
  });
  if (c.throws)
    base.singleVideos = async () => {
      throw new Error("singles read timed out");
    };
  const { store, calls } = recorded<CollectorStore>(
    Object.assign(base, c.capAt === "day30" ? { day30Due: async () => day30 } : {}),
  );
  return row(calls, () =>
    runTikTokCollector(store, sources, {
      now,
      plan: c.plan,
      mode: c.mode,
      paidRead: c.capAfter !== undefined ? paidRead : undefined,
      creditsUsed: c.capAfter !== undefined ? () => paid : undefined,
      day30Pass: c.capAt === "day30",
      day30Day: "2026-10-28",
    }),
  );
}

// Instagram -------------------------------------------------------------------

const igItem = (code: string, ageDays: number) => ({
  code,
  product_type: "clips",
  taken_at: secs(at(ageDays)),
  like_count: 10,
  comment_count: 2,
  play_count: 100,
  ig_play_count: 100,
  video_duration: 30,
  user: { username: "creator" },
});
const igPost = (p: Record<string, string | null | undefined>) => ({
  data: {
    xdt_shortcode_media: {
      shortcode: String(p.url).split("/").filter(Boolean).pop(),
      video_play_count: 7,
      taken_at_timestamp: secs(at(3)),
      video_duration: 10,
      owner: { username: "alpha" },
    },
  },
});

async function instagram(c: Case) {
  const routes: Record<string, Handler> = {
    "/v2/instagram/user/posts": (p) => {
      if (c.failing?.includes(String(p.handle))) throw new Error(`${p.handle} HTTP 500: upstream`);
      const code = p.handle === "alpha" ? "A" : "B";
      return { items: [igItem(`${code}1`, 1), igItem(`${code}2`, 2)], more_available: false };
    },
    "/v1/instagram/post": igPost,
  };
  const singles: SingleVideo[] =
    c.capAt === "post"
      ? ["S1", "S2"].map((code) => ({
          id: `s-${code}`,
          externalId: code,
          url: "",
          uploadedAt: at(3).toISOString(),
          accountId: "a",
        }))
      : c.softError
        ? [{ id: "s-bad", externalId: "bad code!", url: "", uploadedAt: null, accountId: "a" }]
        : [];
  const { sc } = fakeSc(routes, c.capAfter ?? 1000);
  const { store: base } = memoryStore({
    accounts: [...(c.accounts ?? both)],
    singles,
    lastFull: c.lastFull === undefined ? at(1) : c.lastFull,
  });
  if (c.throws)
    base.singleVideos = async () => {
      throw new Error("singles read timed out");
    };
  const { store, calls } = recorded(base);
  return row(calls, () =>
    runInstagramCollector(store, sc, {
      now,
      plan: c.plan,
      mode: c.mode,
      readProfiles: false,
      pageRetryWaitsMs: [],
      sleep: async () => {},
    }),
  );
}

// Facebook --------------------------------------------------------------------

const fbReel = (id: string, ageDays: number) => ({
  video_id: id,
  url: `https://www.facebook.com/reel/${id}`,
  creation_time: at(ageDays).toISOString(),
  play_time_in_ms: 30_000,
  view_count: 5000,
});
const fbPost = (views: number) => ({
  view_count: views,
  like_count: 5,
  comment_count: 1,
  share_count: 2,
  creation_time: NOW.toISOString(),
  video: { length_in_second: 30 },
});

async function facebook(c: Case) {
  const routes: Record<string, Handler> = {
    "/v1/facebook/profile/reels": (p) => {
      const id = String(p.url).split("id=")[1];
      if (c.failing?.some((h) => id === `${h[0]}-id`)) throw new Error("HTTP 500: upstream");
      return { reels: [fbReel(`${id}-r1`, 1), fbReel(`${id}-r2`, 2)] };
    },
    "/v1/facebook/post": (p) => {
      if (String(p.url).includes("bad")) throw new Error("HTTP 500: upstream");
      return fbPost(4000);
    },
  };
  const singles: SingleVideo[] = c.softError
    ? [{ id: "s-bad", externalId: "bad", url: "", uploadedAt: null, accountId: null }]
    : [];
  const { sc } = fakeSc(routes, c.capAfter ?? 1000);
  const { store: base } = memoryStore({
    accounts: [...(c.accounts ?? both)],
    singles,
    lastFull: c.lastFull === undefined ? at(1) : c.lastFull,
  });
  if (c.throws)
    base.singleVideos = async () => {
      throw new Error("singles read timed out");
    };
  const { store, calls } = recorded(base);
  return row(calls, () =>
    runFacebookCollector(store, sc, { now, plan: c.plan, mode: c.mode, readProfiles: false }),
  );
}

// The table -------------------------------------------------------------------

const PLAN_WINDOW: RunPlan = { job: "plan-window-7", windowDays: 7 };
const PLAN_FULL: RunPlan = { job: "plan-full", windowDays: null };

const SHARED: Array<[string, Case]> = [
  ["clean", {}],
  ["one of two accounts failing", { failing: ["bravo"] }],
  ["both accounts failing", { failing: ["alpha", "bravo"] }],
  ["errors with no failed account", { softError: true }],
  ["a throw outside any account", { throws: true }],
  ["no accounts", { accounts: [] }],
  ["plan: a 7-day window", { plan: PLAN_WINDOW }],
  ["plan: a full sweep", { plan: PLAN_FULL }],
  ["auto with a full sweep yesterday", { mode: "auto", lastFull: at(1) }],
  ["auto with no full sweep yet", { mode: "auto", lastFull: null }],
  ["auto with the last full sweep 7 days ago", { mode: "auto", lastFull: at(7) }],
  ["mode window, never swept", { mode: "window", lastFull: null }],
  ["mode full", { mode: "full" }],
];

async function table() {
  const out: Record<string, Record<string, unknown>> = {
    tiktok: {},
    instagram: {},
    facebook: {},
  };
  for (const [name, c] of SHARED) {
    out.tiktok[name] = await tiktok(c);
    out.instagram[name] = await instagram(c);
    out.facebook[name] = await facebook(c);
  }
  for (const [name, capAt, capAfter] of [
    ["cap at the first exact read", "exact", 0],
    ["cap mid-run in the exact reads", "exact", 1],
    ["cap at the first missed-video read", "missed", 0],
    ["cap mid-run in the missed-video reads", "missed", 1],
    ["cap at the first day-30 read", "day30", 0],
    ["cap mid-run in the day-30 reads", "day30", 1],
  ] as const)
    out.tiktok[name] = await tiktok({
      capAt,
      capAfter,
      accounts: capAt === "exact" ? both : [accountA],
    });
  // Credits: one per listing page and per post read; the profiles are not read.
  for (const [name, capAt, capAfter] of [
    ["cap at the first listing read", "listing", 0],
    ["cap mid-run in the listing reads", "listing", 1],
    ["cap at the first post read", "post", 1],
    ["cap mid-run in the post reads", "post", 2],
  ] as const)
    out.instagram[name] = await instagram({ capAt, capAfter });
  for (const [name, capAfter] of [
    ["cap at the first post read", 1],
    ["cap mid-run in the post reads", 2],
    ["cap at the second account's first post read", 4],
  ] as const)
    out.facebook[name] = await facebook({ capAt: "post", capAfter });
  return out;
}

describe("collector run status table", () => {
  it("matches the golden", async () => {
    // One line per case, so a changed case is one changed line in the diff.
    const lines = Object.entries(await table()).flatMap(([collector, cases]) =>
      Object.entries(cases).map(
        ([name, r]) => `  ${JSON.stringify(`${collector}: ${name}`)}: ${JSON.stringify(r)}`,
      ),
    );
    const got = `{\n${lines.join(",\n")}\n}\n`;
    if (process.env.GOLDEN_UPDATE === "1") {
      mkdirSync(path.dirname(GOLDEN), { recursive: true });
      writeFileSync(GOLDEN, got);
    }
    expect(
      existsSync(GOLDEN),
      "missing src/lib/tracking/__golden__/collector-run-status.json",
    ).toBe(true);
    expect(got).toBe(readFileSync(GOLDEN, "utf8"));
  });
});
