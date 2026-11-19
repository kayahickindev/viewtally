import type { SupabaseClient } from "@supabase/supabase-js";
import { HEALTH_JOB } from "./cadence";
import { must } from "../shared/supabase-result";

/** How a collector-health row records the day's alert (and the collector log prints it). */
export const ALERT = "ALERT";

/** Whether a health row's errors record an alert. */
export const recordsAlert = (errors: unknown) =>
  Array.isArray(errors) && errors.some((e) => typeof e === "string" && e.startsWith(ALERT));

/** Whether a collector-health row since `since` records an alert: one a day at most. */
export async function alertSentSince(
  client: SupabaseClient,
  workspaceId: string,
  since: Date,
): Promise<boolean> {
  const rows = must(
    await client
      .schema("tracking")
      .from("sync_runs")
      .select("errors")
      .eq("workspace_id", workspaceId)
      .eq("job", HEALTH_JOB)
      .gte("started_at", since.toISOString()),
    "alerts sent",
  ) as Array<{ errors: unknown }>;
  return rows.some((r) => recordsAlert(r.errors));
}
