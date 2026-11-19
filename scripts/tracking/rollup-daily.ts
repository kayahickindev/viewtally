#!/usr/bin/env bun
// Rebuilds tracking.video_daily for the workspace (WORKSPACE_ID, or the oldest
// one there is) from every snapshot. Safe to repeat: unchanged rows are not
// rewritten and no row is ever deleted. The collector runs the same rollup
// after each run; this is for re-running by hand.
//
//   bun scripts/tracking/rollup-daily.ts
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the environment; the
// key is never logged.

import { rollupWorkspace } from "../../src/lib/tracking/rollup";
import { resolveWorkspaceId } from "./workspace";
import { serviceClient, serviceRoleKey } from "./service-client";

async function main() {
  const client = serviceClient(await serviceRoleKey());
  const workspaceId = await resolveWorkspaceId(client);
  const started = Date.now();
  const r = await rollupWorkspace(client, workspaceId);
  console.log(
    `rollup: ${r.videos} videos, ${r.rowsWritten} daily rows written in ${Math.round((Date.now() - started) / 1000)} s`,
  );
}

main().catch((e) => {
  console.error(`rollup failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
