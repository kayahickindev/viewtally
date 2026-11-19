// CreatorsSource on tracking.*, with the service role and always filtered to
// one workspace (the route has already checked membership).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Reading } from "./rules";
import type { CreatorsSource, VideoInfo } from "./engine";
import type { Creator, LinkedAccount, Program } from "./types";
import { chunks } from "../../shared/chunks";
import { pages } from "../../shared/pages";
import { must } from "../../shared/supabase-result";
import { NotFound } from "../../shared/not-found";
import { BadRequest, Conflict } from "../api/scope";

const IN_LIST = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// PostgREST returns at most 1,000 rows per call.
const PAIRS = 1000;

const num = (x: number | string | null) => (x == null ? null : Number(x));

/** The ledger's upload day: the imported upload day where there is one, else the UTC day. */
export function payoutUploadDay(v: {
  vendor_upload_day: string | null;
  uploaded_at: string | null;
}): string | null {
  return (
    v.vendor_upload_day ??
    (v.uploaded_at ? new Date(v.uploaded_at).toISOString().slice(0, 10) : null)
  );
}

/**
 * tracking.payout_views_at for (video, day) pairs, keyed `${videoId}|${day}`.
 * The one day-30 reading: the Creators page, its CSV, verify-day30 and
 * GET /videos/day30 all read it.
 */
export async function payoutReadings(
  client: SupabaseClient,
  pairs: ReadonlyArray<readonly [videoId: string, day: string]>,
  today: string,
): Promise<Map<string, Reading>> {
  const db = client.schema("tracking");
  const out = new Map<string, Reading>();
  for (const part of chunks(pairs, PAIRS)) {
    const rows = must(
      await db.rpc("payout_views_at", {
        p_video_ids: part.map(([id]) => id),
        p_days: part.map(([, day]) => day),
        p_today: today,
      }),
      "payout readings",
    ) as {
      video_id: string;
      day: string;
      views: number | string | null;
      method: string;
      source: string | null;
      captured_at: string | null;
    }[];
    for (const r of rows)
      out.set(`${r.video_id}|${r.day}`, {
        views: num(r.views),
        method: r.method,
        source: r.source,
        capturedAt: r.captured_at,
      });
  }
  return out;
}

export function supabaseCreatorsSource(
  client: SupabaseClient,
  workspaceId: string,
  now = new Date(),
): CreatorsSource {
  const db = client.schema("tracking");
  const today = now.toISOString().slice(0, 10);

  // Every account, stopped (archived) and paused ones included: what an account
  // already posted stays on its creator's statement after tracking stops.
  async function accounts() {
    return pages<{
      id: string;
      platform: LinkedAccount["platform"];
      handle: string;
      creator_id: string | null;
      status: string;
      views_basis: string | null;
    }>("creator accounts", (a, b) =>
      db
        .from("creator_accounts")
        .select("id, platform, handle, creator_id, status, views_basis")
        .eq("workspace_id", workspaceId)
        .order("id")
        .range(a, b),
    );
  }

  return {
    today,

    // The one program: the oldest group of the workspace.
    async program() {
      const rows = must(
        await db
          .from("creator_groups")
          .select("id, name, currency, posted_on_or_after, bonus_window_days, milestones")
          .eq("workspace_id", workspaceId)
          .order("created_at")
          .range(0, 0),
        "bonus program",
      ) as {
        id: string;
        name: string;
        currency: string;
        posted_on_or_after: string | null;
        bonus_window_days: number;
        milestones: Program["milestones"] | null;
      }[];
      const g = rows[0];
      return g
        ? {
            id: g.id,
            name: g.name,
            currency: g.currency,
            postedOnOrAfter: g.posted_on_or_after,
            bonusWindowDays: g.bonus_window_days,
            milestones: g.milestones ?? [],
          }
        : null;
    },

    async creators() {
      const [rows, accs] = await Promise.all([
        pages<{
          id: string;
          name: string;
          group_id: string | null;
          offboarded_at: string | null;
        }>("creators", (a, b) =>
          db
            .from("creators")
            .select("id, name, group_id, offboarded_at")
            .eq("workspace_id", workspaceId)
            .neq("status", "archived")
            .order("name")
            .range(a, b),
        ),
        accounts(),
      ]);
      return rows.map(
        (c): Creator => ({
          id: c.id,
          name: c.name,
          groupId: c.group_id,
          offboardedAt: c.offboarded_at,
          accounts: accs
            .filter((a) => a.creator_id === c.id)
            .map(({ id, platform, handle }) => ({ id, platform, handle }))
            .sort(
              (x, y) => x.platform.localeCompare(y.platform) || x.handle.localeCompare(y.handle),
            ),
        }),
      );
    },

    async freeAccounts() {
      // Only accounts still tracked are offered for linking.
      return (await accounts())
        .filter((a) => !a.creator_id && a.status !== "archived")
        .map(({ id, platform, handle }) => ({ id, platform, handle }));
    },

    async videos(accountIds) {
      const rows: Array<{
        id: string;
        account_id: string;
        platform: string;
        external_id: string;
        crosspost_external_id: string | null;
        caption: string | null;
        url: string;
        uploaded_at: string | null;
        vendor_upload_day: string | null;
      }> = [];
      const accs = await accounts();
      const handles = new Map(accs.map((a) => [a.id, a.handle]));
      const combined = new Set(accs.filter((a) => a.views_basis === "combined").map((a) => a.id));
      for (const part of chunks(accountIds, IN_LIST)) {
        rows.push(
          ...(await pages<(typeof rows)[number]>("videos", (a, b) =>
            db
              .from("videos")
              .select(
                "id, account_id, platform, external_id, crosspost_external_id, caption, url, uploaded_at, vendor_upload_day",
              )
              .eq("workspace_id", workspaceId)
              .eq("tracking_mode", "account")
              .in("account_id", part)
              .order("id")
              .range(a, b),
          )),
        );
      }
      // A reel on a combined Instagram account counts its Facebook copy's
      // views already, so when that Facebook reel is also a counted video (its
      // page is tracked and linked too) it is not a second post: it would pay
      // the same views twice. It stays in the ledger only through the reel.
      const paired = new Set(
        rows
          .filter(
            (v) =>
              v.platform === "instagram" && v.crosspost_external_id && combined.has(v.account_id),
          )
          .map((v) => v.crosspost_external_id),
      );
      const out: VideoInfo[] = [];
      for (const v of rows) {
        if (v.platform === "facebook" && paired.has(v.external_id)) continue;
        const uploadDay = payoutUploadDay(v);
        if (!uploadDay) continue;
        out.push({
          id: v.id,
          accountId: v.account_id,
          platform: v.platform,
          handle: handles.get(v.account_id) ?? "",
          caption: v.caption,
          url: v.url,
          uploadDay,
        });
      }
      return out;
    },

    readings(pairs) {
      return payoutReadings(client, pairs, today);
    },

    // One call to tracking.save_creator: it checks every account is the
    // workspace's and free (or that the move was asked for) before writing,
    // and its writes land together or not at all.
    async saveCreator(id, c, offboarded) {
      const bad = c.accountIds.find((a) => !UUID.test(a));
      if (bad !== undefined) throw new BadRequest(`unknown account ${bad.slice(0, 64)}`);
      const { data, error } = await db.rpc("save_creator", {
        p_workspace_id: workspaceId,
        p_creator_id: id,
        p_name: c.name,
        p_group_id: c.groupId,
        p_account_ids: c.accountIds,
        p_offboard: offboarded,
        p_move_accounts: c.moveAccounts ?? false,
      });
      if (error?.code === "PT400") throw new BadRequest(error.message);
      if (error?.code === "PT404") throw new NotFound("creator not found");
      if (error?.code === "PT409")
        throw new Conflict(
          `${error.message}. Unlink it there first, or save again with moveAccounts: true to move it.`,
        );
      return must({ data, error }, "save creator") as string;
    },
  };
}
