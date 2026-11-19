// CollectorStore on the tracking schema, written with the service role, for
// one platform. Snapshots are append-only; videos are upserted on (workspace,
// platform, external id) so a re-run never duplicates a video.

import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  CollectorStore,
  Day30Video,
  RunCounts,
  RunStatus,
  SingleVideo,
  TrackedAccount,
  TrackedVideo,
} from "./tiktok-collector";
import { FULL_JOB } from "./tiktok-collector";
import {
  lastFacebookListing,
  type CrosspostAccount,
  type CrosspostState,
  type MetaStore,
  type ViewsBasis,
} from "./meta-collector";
import { snapshotKey, type TikTokProfile, type TikTokVideo } from "./tiktok";
import { isTrackedVideo } from "./cadence";
import { chunks } from "../shared/chunks";
import { pages } from "../shared/pages";
import { must } from "../shared/supabase-result";
import { finishSyncRun, heartbeatSyncRun, startSyncRun } from "./sync-run";

interface StoreOptions {
  platform?: "tiktok" | "instagram" | "facebook";
  /** Source tagged on runs and snapshots. */
  source?: "public" | "scrapecreators";
  fullJob?: string;
  /** Where a listing that would move another account's video says so. */
  log?: (line: string) => void;
}

const CHUNK = 500;

/**
 * What an account listing does to a video it lists. A listing proves the
 * account posted it, so it files a new video, one of its own, and one tracked
 * by link with no account or this account's handle as the account's
 * (tracking_mode 'account', which the payout ledger counts). A video already
 * on another account keeps it: the first account wins and the conflict is
 * reported, so a post in two listings (a collab, a handle tracked twice) never
 * flips between creators from one run to the next. A link pasted under
 * another account's handle stays a single on it, as read-tracked leaves it.
 */
function listingClaim(
  accountId: string,
  stored: Record<string, unknown> | undefined,
): { claim: true } | { claim: false; heldBy: string } {
  const held = stored?.account_id;
  if (!stored || held == null || held === accountId) return { claim: true };
  return { claim: false, heldBy: String(held) };
}

/**
 * A read that lacks a field (a single reel's read has no sound) never wipes
 * what an earlier read stored: null fields take the stored value.
 */
export function keepKnown<T extends Record<string, unknown>>(
  row: T,
  stored: Record<string, unknown> | undefined,
): T {
  if (!stored) return row;
  const out: Record<string, unknown> = { ...row };
  for (const [k, v] of Object.entries(row)) {
    if (v == null && stored[k] != null) out[k] = stored[k];
  }
  return out as T;
}

export function supabaseCollectorStore(
  client: SupabaseClient,
  workspaceId: string,
  options: StoreOptions = {},
): CollectorStore & MetaStore {
  const db = client.schema("tracking");
  const platform = options.platform ?? "tiktok";
  const source = options.source ?? "public";
  const fullJob = options.fullJob ?? FULL_JOB;
  const log = options.log ?? ((line: string) => console.warn(line));

  /**
   * Removed videos (two 404s in a row) due a re-read: at most one a day each,
   * while their bonus window is open (tracking.removed_videos_probe_due). A
   * read with views clears the mark, so a post that was gone for a while
   * still gets its payout-day reads.
   */
  async function removedDue(): Promise<Set<string>> {
    const rows = must(
      await db.rpc("removed_videos_probe_due", {
        p_workspace_id: workspaceId,
        p_platform: platform,
      }),
      "removed videos due a re-read",
    ) as Array<{ video_id: string }> | null;
    return new Set((rows ?? []).map((r) => r.video_id));
  }

  return {
    async lastFullSweepAt() {
      const rows = must(
        await db
          .from("sync_runs")
          .select("started_at")
          .eq("workspace_id", workspaceId)
          .eq("job", fullJob)
          .in("status", ["ok", "partial"])
          .order("started_at", { ascending: false })
          .limit(1),
        "last full sweep",
      ) as Array<{ started_at: string }>;
      return rows[0] ? new Date(rows[0].started_at) : null;
    },

    // Derived from the full runs' start times, so no column records it.
    // A run that stopped (credit cap, crash) or could not tell whether to list
    // is not counted, so the next full run lists instead. Errors are kept to
    // 200, so a run with more is not counted either: its stop may be cut off.
    async lastFacebookListingAt() {
      const rows = must(
        await db
          .from("sync_runs")
          .select("started_at, errors, error_count")
          .eq("workspace_id", workspaceId)
          .eq("job", fullJob)
          .in("status", ["ok", "partial"])
          .order("started_at", { ascending: false })
          .limit(60),
        "last facebook listing",
      ) as Array<{ started_at: string; errors: unknown; error_count: number | null }>;
      const listed = rows.filter((r) => {
        const errors = Array.isArray(r.errors) ? (r.errors as unknown[]) : [];
        if ((r.error_count ?? 0) > errors.length) return false;
        return !errors.some(
          (e) => typeof e === "string" && /^(run|facebook last listing): /.test(e),
        );
      });
      return lastFacebookListing(listed.map((r) => new Date(r.started_at)));
    },

    startRun: (job) => startSyncRun(client, { workspaceId, job, source }),

    heartbeat: (runId, counts) => heartbeatSyncRun(client, runId, counts),

    finishRun: (runId: number, status: RunStatus, counts: RunCounts) =>
      finishSyncRun(client, runId, { status, ...counts }),

    async trackedAccounts() {
      const rows = must(
        await db
          .from("creator_accounts")
          .select("id, handle, external_id")
          .eq("workspace_id", workspaceId)
          .eq("platform", platform)
          .eq("status", "active")
          .order("handle"),
        "tracked accounts",
      ) as Array<{ id: string; handle: string; external_id: string | null }>;
      return rows.map(
        (r): TrackedAccount => ({ id: r.id, handle: r.handle, externalId: r.external_id }),
      );
    },

    async singleVideos() {
      const due = await removedDue();
      const rows = (
        must(
          await db
            .from("videos")
            .select("id, external_id, url, uploaded_at, account_id, is_removed")
            .eq("workspace_id", workspaceId)
            .eq("platform", platform)
            .eq("tracking_mode", "single")
            .order("first_seen_at"),
          "single videos",
        ) as Array<{
          id: string;
          external_id: string;
          url: string;
          uploaded_at: string | null;
          account_id: string | null;
          is_removed: boolean;
        }>
      ).filter((r) => !r.is_removed || due.has(r.id));
      return rows.map(
        (r): SingleVideo => ({
          id: r.id,
          externalId: r.external_id,
          url: r.url,
          uploadedAt: r.uploaded_at,
          accountId: r.account_id,
        }),
      );
    },

    async saveProfile(account: TrackedAccount, profile: TikTokProfile, capturedAt: Date) {
      if (account.externalId !== profile.userId) {
        must(
          await db
            .from("creator_accounts")
            .update({ external_id: profile.userId })
            .eq("id", account.id),
          "account external id",
        );
      }
      must(
        await db.from("account_snapshots").insert({
          workspace_id: workspaceId,
          account_id: account.id,
          captured_at: capturedAt.toISOString(),
          source,
          followers: profile.followers,
          following: profile.following,
          post_count: profile.videoCount,
          likes_total: profile.likesTotal,
        }),
        "account snapshot",
      );
    },

    async saveVideos(accountId: string | null, videos: TikTokVideo[]) {
      const ids = new Map<string, string>();
      // Ids go in the query string for the read of stored values: 150 at a time.
      for (let i = 0; i < videos.length; i += 150) {
        const part = videos.slice(i, i + 150);
        const stored = must(
          await db
            .from("videos")
            .select(
              "external_id, account_id, uploaded_at, caption, duration_seconds, sound, thumbnail_source_url",
            )
            .eq("workspace_id", workspaceId)
            .eq("platform", platform)
            .in(
              "external_id",
              part.map((v) => v.externalId),
            ),
          "stored videos",
        ) as Array<Record<string, unknown> & { external_id: string }>;
        const known = new Map(stored.map((r) => [r.external_id, r]));
        // A bulk upsert writes the same columns on every row, so the rows
        // this listing files as its account's and the rest go separately.
        const claimed: Record<string, unknown>[] = [];
        const others: Record<string, unknown>[] = [];
        for (const v of part) {
          const was = known.get(v.externalId);
          const fields = {
            workspace_id: workspaceId,
            platform,
            external_id: v.externalId,
            url: v.url,
            uploaded_at: v.uploadedAt,
            caption: v.caption,
            duration_seconds: v.durationSeconds,
            sound: v.sound,
            // A read without a cover keeps the one already stored.
            thumbnail_source_url: v.thumbnailUrl ?? null,
          };
          // A single-video read (no account) never detaches a video from its account.
          const claim = accountId ? listingClaim(accountId, was) : null;
          if (claim && !claim.claim)
            log(
              `${platform} video ${v.externalId}: listed by account ${accountId}, kept on account ${claim.heldBy}`,
            );
          if (claim?.claim)
            claimed.push(
              keepKnown({ ...fields, account_id: accountId, tracking_mode: "account" }, was),
            );
          else others.push(keepKnown(fields, was));
        }
        for (const payload of [claimed, others]) {
          if (!payload.length) continue;
          const rows = must(
            await db
              .from("videos")
              .upsert(payload, { onConflict: "workspace_id,platform,external_id" })
              .select("id, external_id"),
            "videos",
          ) as Array<{ id: string; external_id: string }>;
          rows.forEach((r) => ids.set(r.external_id, r.id));
        }
      }
      return ids;
    },

    async saveSnapshots(rows, capturedAt) {
      let written = 0;
      for (const part of chunks(rows, CHUNK)) {
        const payload = part.map(({ videoId, video, source: rowSource }) => ({
          workspace_id: workspaceId,
          video_id: videoId,
          captured_at: capturedAt.toISOString(),
          source: rowSource ?? source,
          views: video.views,
          likes: video.likes,
          comments: video.comments,
          shares: video.shares,
          saves: video.saves,
          ...(video.viewsIgOnly !== undefined
            ? {
                views_ig_only: video.viewsIgOnly,
                likes_ig_only: video.likesIgOnly ?? null,
                comments_ig_only: video.commentsIgOnly ?? null,
              }
            : {}),
          payload_hash: snapshotKey(video),
        }));
        must(await db.from("video_snapshots").insert(payload), "video snapshots");
        written += payload.length;
      }
      return written;
    },

    async trackedVideos() {
      const active = new Set(
        (
          must(
            await db
              .from("creator_accounts")
              .select("id")
              .eq("workspace_id", workspaceId)
              .eq("platform", platform)
              .eq("status", "active"),
            "active accounts",
          ) as Array<{ id: string }>
        ).map((r) => r.id),
      );
      const never = new Set(
        (
          must(
            await db.rpc("videos_without_own_read", {
              p_workspace_id: workspaceId,
              p_platform: platform,
            }),
            "videos without own read",
          ) as Array<{ video_id: string }>
        ).map((r) => r.video_id),
      );
      const due = await removedDue();
      const out: TrackedVideo[] = [];
      const rows = await pages<{
        id: string;
        external_id: string;
        url: string;
        uploaded_at: string | null;
        account_id: string | null;
        tracking_mode: string;
        public_miss_at: string | null;
        restricted_at: string | null;
        is_removed: boolean;
      }>("tracked videos", (from, to) =>
        db
          .from("videos")
          .select(
            "id, external_id, url, uploaded_at, account_id, tracking_mode, public_miss_at, restricted_at, is_removed",
          )
          .eq("workspace_id", workspaceId)
          .eq("platform", platform)
          .order("id")
          .range(from, to),
      );
      for (const r of rows) {
        if (r.is_removed && !due.has(r.id)) continue;
        if (!isTrackedVideo(r, active)) continue;
        out.push({
          id: r.id,
          externalId: r.external_id,
          url: r.url,
          uploadedAt: r.uploaded_at,
          accountId: r.account_id,
          publicMissAt: r.public_miss_at ? new Date(r.public_miss_at) : null,
          trackingMode: r.tracking_mode === "single" ? "single" : "account",
          neverRead: never.has(r.id),
          restrictedAt: r.restricted_at ? new Date(r.restricted_at) : null,
        });
      }
      return out;
    },

    async storedFacebookReels(accountId, snapshotSince) {
      const reels = await pages<{
        id: string;
        external_id: string;
        uploaded_at: string | null;
        restricted_at: string | null;
      }>("stored reels", (from, to) =>
        db
          .from("videos")
          .select("id, external_id, uploaded_at, restricted_at")
          .eq("workspace_id", workspaceId)
          .eq("platform", platform)
          .eq("account_id", accountId)
          .eq("is_removed", false)
          .order("id")
          .range(from, to),
      );
      const last = new Map<string, Date>();
      // Ids go in the query string: 150 at a time, each part paged by snapshot id.
      for (const part of chunks(reels, 150)) {
        const rows = await pages<{ video_id: string; captured_at: string }>(
          "recent snapshots",
          (from, to) =>
            db
              .from("video_snapshots")
              .select("id, video_id, captured_at")
              .eq("workspace_id", workspaceId)
              .in(
                "video_id",
                part.map((r) => r.id),
              )
              .gte("captured_at", snapshotSince.toISOString())
              .order("id")
              .range(from, to),
        );
        for (const r of rows) {
          const at = new Date(r.captured_at);
          const was = last.get(r.video_id);
          if (!was || at > was) last.set(r.video_id, at);
        }
      }
      return reels.map((r) => ({
        id: r.id,
        externalId: r.external_id,
        uploadedAt: r.uploaded_at,
        lastSnapshotAt: last.get(r.id) ?? null,
        restrictedAt: r.restricted_at ? new Date(r.restricted_at) : null,
      }));
    },

    async setPublicMiss(videoId, reason, at) {
      must(
        await db
          .from("videos")
          .update(
            reason
              ? { public_miss_reason: reason.slice(0, 500), public_miss_at: at.toISOString() }
              : { public_miss_reason: null, public_miss_at: null },
          )
          .eq("id", videoId),
        "public miss",
      );
    },

    async noteNotFound(videoId) {
      return must(
        await db.rpc("note_not_found", { p_video_id: videoId }),
        "note not found",
      ) as boolean;
    },

    async noteRestricted(videoId, reason, at) {
      must(
        await db.rpc("note_restricted", {
          p_video_id: videoId,
          p_reason: reason,
          p_at: at.toISOString(),
        }),
        "note restricted",
      );
    },

    async clearRestricted(videoIds) {
      for (let i = 0; i < videoIds.length; i += 500)
        must(
          await db.rpc("clear_restricted", { p_video_ids: videoIds.slice(i, i + 500) }),
          "clear restricted",
        );
    },

    async day30Due(day) {
      const rows = must(
        await db.rpc("day30_reads_due", {
          p_workspace_id: workspaceId,
          p_platform: platform,
          p_day: day,
        }),
        "day 30 reads due",
      ) as Array<{
        video_id: string;
        external_id: string;
        uploaded_at: string | null;
        paused: boolean;
        read_today: boolean;
        exact_today: boolean;
      }>;
      // Each video's account, for the payout-program gate.
      const account = new Map<string, string | null>();
      for (const ids of chunks(
        rows.map((r) => r.video_id),
        CHUNK,
      )) {
        const found = must(
          await db
            .from("videos")
            .select("id, account_id")
            .eq("workspace_id", workspaceId)
            .in("id", ids),
          "day 30 accounts",
        ) as Array<{ id: string; account_id: string | null }>;
        found.forEach((v) => account.set(v.id, v.account_id));
      }
      return rows.map(
        (r): Day30Video => ({
          id: r.video_id,
          externalId: r.external_id,
          uploadedAt: r.uploaded_at,
          // Undefined when the lookup missed it: the gate then reads it exact.
          accountId: account.has(r.video_id) ? account.get(r.video_id) : undefined,
          paused: r.paused,
          readToday: r.read_today,
          exactToday: r.exact_today,
        }),
      );
    },

    // Accounts of creators in a payout program (creators.group_id), any
    // status, so a paused one's day 30 still reads exact.
    async payoutAccountIds() {
      const creators = must(
        await db
          .from("creators")
          .select("id")
          .eq("workspace_id", workspaceId)
          .not("group_id", "is", null),
        "program creators",
      ) as Array<{ id: string }>;
      const out = new Set<string>();
      for (const ids of chunks(
        creators.map((c) => c.id),
        CHUNK,
      )) {
        const rows = must(
          await db
            .from("creator_accounts")
            .select("id")
            .eq("workspace_id", workspaceId)
            .eq("platform", platform)
            .in("creator_id", ids),
          "program accounts",
        ) as Array<{ id: string }>;
        rows.forEach((r) => out.add(r.id));
      }
      return out;
    },

    async crosspostAccounts() {
      const singles = must(
        await db
          .from("videos")
          .select("account_id")
          .eq("workspace_id", workspaceId)
          .eq("platform", platform)
          .eq("tracking_mode", "single")
          .not("account_id", "is", null),
        "single owners",
      ) as Array<{ account_id: string }>;
      const owners = [...new Set(singles.map((r) => r.account_id))];
      const rows = must(
        await db
          .from("creator_accounts")
          .select(
            "id, handle, status, crosspost_profile_id, crosspost_profile_url, crosspost_checked_at, views_basis",
          )
          .eq("workspace_id", workspaceId)
          .eq("platform", platform),
        "crosspost accounts",
      ) as Array<{
        id: string;
        handle: string;
        status: string;
        crosspost_profile_id: string | null;
        crosspost_profile_url: string | null;
        crosspost_checked_at: string | null;
        views_basis: ViewsBasis;
      }>;
      return rows
        .filter((r) => r.status === "active" || owners.includes(r.id))
        .map(
          (r): CrosspostAccount => ({
            id: r.id,
            handle: r.handle,
            profileId: r.crosspost_profile_id,
            profileUrl: r.crosspost_profile_url,
            checkedAt: r.crosspost_checked_at ? new Date(r.crosspost_checked_at) : null,
            viewsBasis: r.views_basis,
          }),
        );
    },

    async setCrosspostProfile(accountId, profile, checkedAt, viewsBasis) {
      must(
        await db
          .from("creator_accounts")
          .update({
            crosspost_profile_id: profile?.id ?? null,
            crosspost_profile_url: profile?.url ?? null,
            crosspost_checked_at: checkedAt.toISOString(),
            views_basis: viewsBasis,
          })
          .eq("id", accountId),
        "crosspost profile",
      );
    },

    async crosspostState(videoIds) {
      const out = new Map<string, CrosspostState>();
      // Ids go in the query string: keep each request well under URL limits.
      for (let i = 0; i < videoIds.length; i += 150) {
        const part = videoIds.slice(i, i + 150);
        const rows = must(
          await db
            .from("videos")
            .select("id, crosspost_external_id, crosspost_checked_at")
            .in("id", part),
          "crosspost state",
        ) as Array<{
          id: string;
          crosspost_external_id: string | null;
          crosspost_checked_at: string | null;
        }>;
        rows.forEach((r) =>
          out.set(r.id, {
            fbId: r.crosspost_external_id,
            checkedAt: r.crosspost_checked_at ? new Date(r.crosspost_checked_at) : null,
          }),
        );
      }
      return out;
    },

    async setVideoCrosspost(videoId, fbId, checkedAt) {
      must(
        await db
          .from("videos")
          .update({ crosspost_external_id: fbId, crosspost_checked_at: checkedAt.toISOString() })
          .eq("id", videoId),
        "video crosspost",
      );
    },
  };
}
