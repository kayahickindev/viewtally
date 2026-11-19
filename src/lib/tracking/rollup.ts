// Runs the video_daily rollup (tracking.rollup_workspace_daily) over every
// video of a workspace, 100 videos per call so each statement stays short.
// The collector calls it after each run, which also carries every video's
// last count forward to today. Each chunk then stores its videos' rebased
// lens rows (tracking.lens_refresh), so the range lens reads them
// instead of rebasing every video on every read. A lens refresh that fails
// never fails the rollup: those videos read live until the next refresh.

import type { SupabaseClient } from "@supabase/supabase-js";
import { pages } from "../shared/pages";

const CHUNK = 100;

export async function rollupWorkspace(
  client: SupabaseClient,
  workspaceId: string,
): Promise<{ videos: number; rowsWritten: number; lensStored: number; lensErrors: string[] }> {
  const db = client.schema("tracking");
  const rows = await pages<{ id: string }>("list videos", (from, to) =>
    db.from("videos").select("id").eq("workspace_id", workspaceId).order("id").range(from, to),
  );
  return rollupVideos(
    client,
    workspaceId,
    rows.map((r) => r.id),
  );
}

/** The same rollup and lens refresh for these videos only (the read-tracked job). */
export async function rollupVideos(
  client: SupabaseClient,
  workspaceId: string,
  ids: readonly string[],
): Promise<{ videos: number; rowsWritten: number; lensStored: number; lensErrors: string[] }> {
  const db = client.schema("tracking");
  let rowsWritten = 0;
  let lensStored = 0;
  const lensErrors: string[] = [];
  let lensMissing = false;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const { data, error } = await db.rpc("rollup_workspace_daily", {
      p_workspace_id: workspaceId,
      p_video_ids: chunk,
    });
    if (error) throw new Error(`rollup: ${error.message}`);
    rowsWritten += data as number;
    if (lensMissing) continue;
    const lens = await db.rpc("lens_refresh", { p_workspace_id: workspaceId, p_video_ids: chunk });
    // PGRST202: the function is not in the database yet (code before its migration).
    if (lens.error?.code === "PGRST202") lensMissing = true;
    else if (lens.error) lensErrors.push(lens.error.message);
    else lensStored += Math.max(Number(lens.data), 0);
  }
  return { videos: ids.length, rowsWritten, lensStored, lensErrors };
}
