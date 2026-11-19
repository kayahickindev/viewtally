// Which videos the collectors must read. The store's trackedVideos
// and healthInput must answer the same, or health reports on a set the
// collectors do not read. /freshness's tiles too (11-13): the hourly check's
// "freshness = newest reads" compares them with healthInput's videos.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createFakeClient, createFakeState, eqValue, type Op } from "../../test/fake-supabase";
import { createTrackingApi } from "./api/engine";
import { clearCatalogStates, supabaseTrackingSource } from "./api/supabase-source";
import { isTrackedVideo } from "./cadence";
import { healthInput } from "./health";
import { supabaseCollectorStore } from "./supabase-collector-store";

const WS = "ws";
const NOW = new Date("2026-11-01T12:00:00Z");

const account = (id: string, platform: string, status: string) => ({
  id,
  handle: id,
  external_id: null,
  platform,
  status,
});

const video = (
  id: string,
  platform: string,
  tracking_mode: "account" | "single",
  account_id: string | null,
  is_removed = false,
) => ({
  id,
  platform,
  tracking_mode,
  account_id,
  is_removed,
  external_id: id,
  url: `https://example.test/${id}`,
  uploaded_at: null,
  first_seen_at: "2026-10-01T00:00:00Z",
  public_miss_at: null,
  restricted_at: null,
  restricted_reason: null,
  thumbnail_path: null,
});

const ACCOUNTS = [
  account("tt-active", "tiktok", "active"),
  account("tt-paused", "tiktok", "paused"),
  account("tt-archived", "tiktok", "archived"),
  account("ig-active", "instagram", "active"),
  account("ig-paused", "instagram", "paused"),
];

const VIDEOS = [
  video("own-active", "tiktok", "account", "tt-active"),
  video("own-paused", "tiktok", "account", "tt-paused"),
  video("own-archived", "tiktok", "account", "tt-archived"),
  video("own-no-account", "tiktok", "account", null),
  video("removed-active", "tiktok", "account", "tt-active", true),
  video("single-alone", "tiktok", "single", null),
  video("single-of-active", "tiktok", "single", "tt-active"),
  video("single-of-paused", "tiktok", "single", "tt-paused"),
  video("single-of-archived", "tiktok", "single", "tt-archived"),
  video("single-removed", "tiktok", "single", null, true),
  video("ig-own-active", "instagram", "account", "ig-active"),
  video("ig-own-paused", "instagram", "account", "ig-paused"),
  video("ig-single-of-paused", "instagram", "single", "ig-paused"),
];

const MUST_READ = [
  "ig-own-active",
  "ig-single-of-paused",
  "own-active",
  "single-alone",
  "single-of-active",
  "single-of-archived",
  "single-of-paused",
];
const NOT_READ_NOT_REMOVED = ["ig-own-paused", "own-archived", "own-no-account", "own-paused"];

function fake(videos = VIDEOS) {
  const state = createFakeState();
  state.rpc = () => ({ data: [], error: null });
  // Applies what the two reads filter on, as the database would.
  const matches = (op: Op, row: Record<string, unknown>) =>
    ["platform", "status", "is_removed", "tracking_mode"].every((c) => {
      const want = eqValue(op, c);
      return want === undefined || row[c] === want;
    });
  state.resolve = (op) => {
    if (op.table === "tracking.creator_accounts")
      return { data: ACCOUNTS.filter((a) => matches(op, a)) };
    if (op.table === "tracking.videos") return { data: videos.filter((v) => matches(op, v)) };
    return undefined;
  };
  return createFakeClient(state) as unknown as SupabaseClient;
}

// What /freshness reads, through the real source: creator_accounts and the
// catalog (video_catalog_since), every other function missing.
function catalogClient(videos = VIDEOS, reads: Record<string, string | null> = {}) {
  const tables = fake(videos);
  const thenable = (data: unknown) => {
    const q: Record<string, unknown> = { range: () => q };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok);
    return q;
  };
  const accountCatalog = ACCOUNTS.map((a) => ({
    ...a,
    post_count: null,
    followers: null,
    following: null,
    last_captured_at: null,
    followers_from: null,
    followers_to: null,
  }));
  const rows = videos.map((v) => ({
    ...v,
    handle: v.account_id,
    caption: null,
    duration_seconds: null,
    sound: null,
    is_private: false,
    is_hidden: false,
    collection_ids: [],
    thumbnail_source_url: null,
  }));
  return {
    schema: (name: string) => ({
      from: (table: string) => tables.schema(name).from(table),
      rpc: (fn: string) => {
        if (fn === "account_catalog") return thenable(accountCatalog);
        if (fn === "video_catalog_since" || fn === "video_catalog_base")
          return thenable({ generation: 1, since: "1", full: true, rows, removed: [], reads });
        return Promise.resolve({ data: null, error: { code: "PGRST202", message: "missing" } });
      },
    }),
  } as unknown as SupabaseClient;
}

/**
 * The videos /freshness counts: each video alone unread (stale) and every
 * other read a minute ago; counted when its platform's tile then has one stale.
 */
const freshnessIds = async (videos = VIDEOS) => {
  const ids: string[] = [];
  const fresh = new Date(NOW.getTime() - 60_000).toISOString();
  for (const v of videos) {
    const reads = Object.fromEntries(videos.map((x) => [x.id, x.id === v.id ? null : fresh]));
    clearCatalogStates();
    const api = createTrackingApi(supabaseTrackingSource(catalogClient(videos, reads), WS, NOW));
    const f = await api.freshness();
    const tile = f.platforms.find((p) => p.platform === v.platform);
    if (tile?.staleVideos) ids.push(v.id);
  }
  return ids.sort();
};

const collectorIds = async (client: SupabaseClient) => {
  const ids: string[] = [];
  for (const platform of ["tiktok", "instagram", "facebook"] as const) {
    const tracked = await supabaseCollectorStore(client, WS, { platform }).trackedVideos!();
    ids.push(...tracked.map((v) => v.id));
  }
  return ids.sort();
};

describe("the tracked videos rule", () => {
  it("the collector reads an active account's videos and every single, never the rest", async () => {
    expect(await collectorIds(fake())).toEqual(MUST_READ);
  });

  it("health watches the same videos the collector reads", async () => {
    const client = fake();
    const input = await healthInput(client, WS, NOW);
    expect(input.videos.map((v) => v.id).sort()).toEqual(await collectorIds(client));
    expect(input.videos.map((v) => v.id).sort()).toEqual(MUST_READ);
    expect(input.pausedVideos).toBe(NOT_READ_NOT_REMOVED.length);
  });

  it("/freshness counts the same videos, and its tile's time is theirs alone", async () => {
    expect(await freshnessIds()).toEqual(MUST_READ);
    // Every video the collectors do not read last read two days ago, inside
    // the 7 days leastRecentRead would count: the tiles still say a minute ago.
    const minute = new Date(NOW.getTime() - 60_000).toISOString();
    const old = new Date(NOW.getTime() - 48 * 3_600_000).toISOString();
    const reads = Object.fromEntries(
      VIDEOS.map((v) => [v.id, MUST_READ.includes(v.id) ? minute : old]),
    );
    clearCatalogStates();
    const api = createTrackingApi(supabaseTrackingSource(catalogClient(VIDEOS, reads), WS, NOW));
    const f = await api.freshness();
    expect(f.platforms.map((p) => [p.platform, p.lastRefreshedAt, p.staleVideos])).toEqual([
      ["instagram", minute, 0],
      ["tiktok", minute, 0],
    ]);
  });

  // Each read's own active set differs: the store's is one platform's, health's
  // the workspace's. Only a video on a different platform from its account
  // shows it, and the schema allows one. Pinned so a later merge is deliberate.
  it("a video on another platform than its active account: health and /freshness count it, the collector not", async () => {
    const crossed = [video("crossed", "facebook", "account", "ig-active")];
    const client = fake(crossed);
    expect(await collectorIds(client)).toEqual([]);
    expect((await healthInput(client, WS, NOW)).videos.map((v) => v.id)).toEqual(["crossed"]);
    expect(await freshnessIds(crossed)).toEqual(["crossed"]);
  });

  it("isTrackedVideo answers what each retired inline copy answered, for every input", () => {
    const active = new Set(["on"]);
    for (const tracking_mode of ["account", "single"])
      for (const account_id of ["on", "off", "", null]) {
        const collectorCopy = !(
          tracking_mode !== "single" && !(account_id && active.has(account_id))
        );
        const healthCopy = Boolean(
          tracking_mode === "single" || (account_id && active.has(account_id)),
        );
        const got = isTrackedVideo({ tracking_mode, account_id }, active);
        expect(got, `${tracking_mode} ${account_id}`).toBe(collectorCopy);
        expect(got, `${tracking_mode} ${account_id}`).toBe(healthCopy);
      }
  });
});
