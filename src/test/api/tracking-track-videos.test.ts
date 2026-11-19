// A pasted link's handle is unchecked (TikTok resolves a
// video by id under any handle), so Track never files a video as an
// account's, which payouts count. It stays a single, with the named account
// as a hint, until read-tracked's first read confirms the author
// (src/lib/tracking/read-tracked.ts promotions).
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { trackVideos } from "@/lib/tracking/api/track.server";
import { createFakeClient, createFakeState, writes } from "../fake-supabase";

const WS = "ws-1";

function setup(
  accounts: Array<{ id: string; handle: string; status: string }>,
  videos: Array<{
    id: string;
    external_id: string;
    tracking_mode: string;
    account_id: string | null;
  }> = [],
) {
  const state = createFakeState();
  state.resolve = (op) => {
    if (op.action === "upsert" && op.table === "tracking.videos")
      return {
        data: (op.payload as Array<{ platform: string; external_id: string }>).map((v, i) => ({
          id: `new-${i}`,
          platform: v.platform,
          external_id: v.external_id,
        })),
      };
    if (op.action !== "select") return undefined;
    if (op.table === "tracking.creator_accounts")
      return { data: accounts.map((a) => ({ ...a, platform: "tiktok" })) };
    if (op.table === "tracking.videos") return { data: videos };
    if (op.table === "tracking.collections") return { data: [{ id: "col-1" }] };
    return undefined;
  };
  return { state, client: createFakeClient(state) as unknown as SupabaseClient };
}

const row = (state: ReturnType<typeof createFakeState>) =>
  (writes(state, "tracking.videos")[0].payload as Array<Record<string, unknown>>)[0];

describe("trackVideos", () => {
  it("a link naming an active account stays a single until a read confirms its author", async () => {
    const { state, client } = setup([{ id: "acc-d", handle: "DeltaCreator", status: "active" }]);
    const { results } = await trackVideos(client, WS, {
      links: "https://www.tiktok.com/@deltacreator/video/7702900000000000001",
    });
    expect(results[0].status).toBe("added");
    expect(row(state)).toMatchObject({ account_id: "acc-d", tracking_mode: "single" });
  });

  it("a video of a paused account stays a single under its account", async () => {
    const { state, client } = setup([{ id: "acc-p", handle: "charlie_creator", status: "paused" }]);
    await trackVideos(client, WS, {
      links: "https://www.tiktok.com/@charlie_creator/video/7701900000000000001",
    });
    expect(row(state)).toMatchObject({ account_id: "acc-p", tracking_mode: "single" });
  });

  it("a video of an account we do not track is a single with no account", async () => {
    const { state, client } = setup([]);
    await trackVideos(client, WS, {
      links: "https://www.tiktok.com/@someone_else/video/7702900000000000003",
    });
    expect(row(state)).toMatchObject({ tracking_mode: "single" });
    expect(row(state)).not.toHaveProperty("account_id");
  });

  // A stopped account's videos are on no page, so "already"
  // would point at nothing.
  const STOPPED_LINK = "https://www.tiktok.com/@bravo/video/7701000000000000001";
  const stoppedVideo = {
    id: "vid-a",
    external_id: "7701000000000000001",
    tracking_mode: "account",
    account_id: "acc-a",
  };

  it("a link to a stopped account's own video says so, writes nothing and joins no collection", async () => {
    const { state, client } = setup(
      [{ id: "acc-a", handle: "bravo", status: "archived" }],
      [stoppedVideo],
    );
    const { results } = await trackVideos(client, WS, {
      links: STOPPED_LINK,
      collectionIds: ["col-1"],
    });
    expect(results[0]).toEqual({
      line: STOPPED_LINK,
      status: "stopped",
      reason:
        "A video of @bravo, a stopped account: restore it from All Accounts to see its videos",
    });
    expect(writes(state, "tracking.videos")).toEqual([]);
    expect(writes(state, "tracking.collection_items")).toEqual([]);
  });

  it("names the stopped account even when the link names another handle", async () => {
    const { client } = setup(
      [{ id: "acc-a", handle: "bravo", status: "archived" }],
      [stoppedVideo],
    );
    const { results } = await trackVideos(client, WS, {
      links: "https://www.tiktok.com/@someone/video/7701000000000000001",
    });
    expect(results[0].status).toBe("stopped");
    expect(results[0].reason).toContain("@bravo");
  });

  it("a stopped account's video tracked on its own is still already tracked", async () => {
    const { client } = setup(
      [{ id: "acc-a", handle: "bravo", status: "archived" }],
      [{ ...stoppedVideo, tracking_mode: "single" }],
    );
    const { results } = await trackVideos(client, WS, { links: STOPPED_LINK });
    expect(results[0]).toMatchObject({ status: "already", videoId: "vid-a" });
  });

  it("a paused account's own video is still already tracked", async () => {
    const { client } = setup([{ id: "acc-a", handle: "bravo", status: "paused" }], [stoppedVideo]);
    const { results } = await trackVideos(client, WS, { links: STOPPED_LINK });
    expect(results[0]).toMatchObject({ status: "already", videoId: "vid-a" });
  });
});
