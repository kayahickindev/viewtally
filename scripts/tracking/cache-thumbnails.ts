#!/usr/bin/env bun
// Copies video covers into the private video-thumbnails bucket for the
// workspace (WORKSPACE_ID, or the oldest one there is). The collector runs the
// same step after each run; this is for the first fill and for re-running by
// hand. Safe to repeat: a video with a stored copy is skipped.
//
//   bun scripts/tracking/cache-thumbnails.ts               # copy pending covers
//   bun scripts/tracking/cache-thumbnails.ts --read-tiktok # first read every
//       active or paused TikTok account's listing (free, public, yt-dlp) and
//       save the cover link of each video that has no copy yet; no snapshots
//       written. Paused accounts are never read by the collector, but their
//       videos still show in the app.
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the environment; the
// key is never logged.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cacheThumbnails } from "../../src/lib/tracking/thumbnails";
import { fetchImage, supabaseThumbnailStore } from "../../src/lib/tracking/supabase-thumbnails";
import { parseListing } from "../../src/lib/tracking/tiktok";
import { resolveWorkspaceId } from "./workspace";
import { serviceClient, serviceRoleKey } from "./service-client";

const run = promisify(execFile);
/** YTDLP_PATH, else yt-dlp on the PATH. */
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** Saves the listing's cover link on each of the account's videos that has no stored copy. */
async function readTikTokCovers(client: SupabaseClient, workspaceId: string) {
  const db = client.schema("tracking");
  const { data: accounts, error } = await db
    .from("creator_accounts")
    .select("id, handle")
    .eq("workspace_id", workspaceId)
    .eq("platform", "tiktok")
    .in("status", ["active", "paused"])
    .order("handle");
  if (error) throw new Error(`accounts: ${error.message}`);
  let saved = 0;
  for (const a of accounts ?? []) {
    try {
      const { stdout } = await run(
        YTDLP,
        [
          "--ignore-config",
          "--impersonate",
          "chrome",
          "--no-warnings",
          "--quiet",
          "--flat-playlist",
          "-J",
          `https://www.tiktok.com/@${a.handle}`,
        ],
        { maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60_000 },
      );
      const covers = parseListing(stdout).filter((v) => v.thumbnailUrl);
      const missing: { id: string; external_id: string }[] = [];
      for (let i = 0; i < covers.length; i += 200) {
        const { data, error: e2 } = await db
          .from("videos")
          .select("id, external_id")
          .eq("workspace_id", workspaceId)
          .eq("platform", "tiktok")
          .is("thumbnail_path", null)
          .in(
            "external_id",
            covers.slice(i, i + 200).map((v) => v.externalId),
          );
        if (e2) throw new Error(e2.message);
        missing.push(...((data ?? []) as typeof missing));
      }
      const byExternal = new Map(covers.map((v) => [v.externalId, v.thumbnailUrl!]));
      for (const m of missing) {
        const { error: e3 } = await db
          .from("videos")
          .update({ thumbnail_source_url: byExternal.get(m.external_id) })
          .eq("id", m.id);
        if (e3) throw new Error(e3.message);
        saved++;
      }
      log(`@${a.handle}: ${covers.length} covers listed, ${missing.length} saved`);
    } catch (e) {
      log(`@${a.handle}: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    }
  }
  return saved;
}

async function main() {
  const client = serviceClient(await serviceRoleKey());
  const workspaceId = await resolveWorkspaceId(client);
  if (process.argv.includes("--read-tiktok"))
    log(`tiktok covers saved: ${await readTikTokCovers(client, workspaceId)}`);
  const r = await cacheThumbnails(
    workspaceId,
    supabaseThumbnailStore(client, workspaceId),
    fetchImage,
  );
  log(`thumbnails: ${r.cached} copied, ${r.failed.length} failed`);
  r.failed.slice(0, 10).forEach((f) => log(`  ${f.videoId}: ${f.reason}`));
}

main().catch((e) => {
  log(`cache-thumbnails failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
