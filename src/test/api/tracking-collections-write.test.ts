// A video removed from a collection (removed_at set)
// must come back when it is added again through /api/v1/videos/collections,
// Track Videos with a collection, or Track & Add. ON CONFLICT DO NOTHING left
// the old row (and its removed_at) in place while the reply said "added".
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addToCollections } from "@/lib/tracking/api/track.server";
import { createFakeClient, createFakeState, writes } from "../fake-supabase";

const WS = "ws-1";

function setup() {
  const state = createFakeState();
  state.resolve = (op) => {
    if (op.action !== "select") return undefined;
    if (op.table === "tracking.collections") return { data: [{ id: "col-1" }] };
    if (op.table === "tracking.videos") return { data: [{ id: "vid-1" }] };
    return undefined;
  };
  return { state, client: createFakeClient(state) as unknown as SupabaseClient };
}

describe("addToCollections", () => {
  it("re-adds a soft-removed video: the upsert clears removed_at on conflict", async () => {
    const { state, client } = setup();
    await addToCollections(client, WS, ["vid-1"], ["col-1"]);
    const [w] = writes(state, "tracking.collection_items");
    expect(w.action).toBe("upsert");
    expect(w.payload).toEqual([
      { workspace_id: WS, collection_id: "col-1", video_id: "vid-1", removed_at: null },
    ]);
    // Merge on conflict (DO UPDATE), never DO NOTHING.
    expect((w.options as { ignoreDuplicates?: boolean }).ignoreDuplicates).not.toBe(true);
    expect((w.options as { onConflict?: string }).onConflict).toBe("collection_id,video_id");
  });
});
