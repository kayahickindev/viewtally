// The engine for one workspace on the shared read cache, and the service-role
// client the tracking handlers read with (moved from ./http.server).

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requestMemo, sharedMemo, type MemoStats } from "./cache";
import { createTrackingApi, type TrackingApi } from "./engine";
import { supabaseTrackingSource } from "./supabase-source";

/**
 * The engine for one workspace on the shared read cache (./cache). The data
 * version is read before any data, so a write that commits mid-request can
 * only make a read newer than its version, never older. Without the version
 * (its migration not applied yet) reads are shared within the request only.
 * While a collector run's marks are pending the version names data
 * the run has moved past, so a read is never kept as the version's: it is
 * shared for its minute only, as the response cache keeps
 * mid-run bodies, so concurrent cold loads still read the catalog once. Once
 * the run ends, its mark moves the version.
 */
export async function workspaceTrackingApi(
  client: SupabaseClient,
  workspaceId: string,
  now = new Date(),
  /** Already read before any data (the response cache's lookup reads it). */
  knownVersion: string | null = null,
  stats?: MemoStats,
  onFallback?: () => void,
): Promise<TrackingApi> {
  const today = now.toISOString().slice(0, 10);
  let version = knownVersion;
  const db = client.schema("tracking");
  const [read, pending] = await Promise.all([
    version == null ? db.rpc("data_version") : null,
    db.rpc("run_marks_pending"),
  ]);
  if (read)
    if (read.error || read.data == null)
      console.warn(`tracking data_version: ${read.error?.message ?? "none"}; reading uncached`);
    else version = String(read.data);
  // Before its migration the function is missing: no run defers its marks.
  const running = pending.data === true;
  const memo =
    version == null
      ? requestMemo(stats)
      : sharedMemo(workspaceId, version, today, stats, running ? runEpoch(now) : "");
  return createTrackingApi(supabaseTrackingSource(client, workspaceId, now, memo, onFallback));
}

/** A collector run's minute, for reads shared while its marks are pending. */
export const runEpoch = (now: Date) => `run${Math.floor(now.getTime() / 60_000)}`;

// Tracking.* post-dates the generated Database types.
export const admin = () => supabaseAdmin as unknown as SupabaseClient;
