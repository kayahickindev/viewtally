// Writes behind All Accounts: Track Accounts adds rows to
// tracking.creator_accounts for the collectors to pick up (no vendor call from
// the page), and Stop Tracking Account archives it. Nothing is ever deleted: a stopped account
// keeps its videos and history, and tracking it again reactivates the row.

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { authenticateAndScope, jsonError } from "@/lib/api-auth.server";
import { parseLines, type ParsedLine } from "../links";
import { pages } from "../../shared/pages";
import { warmSoon } from "./warm.server";
import { type Platform, type AccountTrackResult } from "./types";

export class WriteError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** The most lines one Track Accounts press may carry, counted after splitting. */
const MAX_LINKS = 500;

/**
 * Active accounts a workspace may hold on the platforms the paid collectors
 * read (ScrapeCreators). Those runs have per-run credit caps and
 * walk accounts in handle order, so a flood of junk handles would starve the
 * real creators. The database holds the cap (tracking.cap_active_accounts)
 * under a lock per workspace; the count here only gives each skipped line its reason.
 */
export const MAX_ACTIVE: Partial<Record<Platform, number>> = { instagram: 50, facebook: 50 };

/** One line of the dialog (src/lib/tracking/links.ts, shared with Track Videos) as Track Accounts reads it. */
interface AccountLine {
  line: string;
  kind: "account" | "video" | "invalid";
  platform?: Platform;
  handle?: string;
  /** platform:handle, lower case. */
  key?: string;
  reason?: string;
}

function accountLine({ line, parsed: p }: ParsedLine): AccountLine {
  if (!p.ok) return { line, kind: "invalid", reason: p.reason };
  if (p.kind === "video")
    return {
      line,
      kind: "video",
      platform: p.platform,
      reason: "Video link: track it from All Videos",
    };
  // TikTok and Instagram handles are case-insensitive; the collectors read them lower case.
  const handle =
    p.platform === "tiktok" || p.platform === "instagram" ? p.handle.toLowerCase() : p.handle;
  return {
    line,
    kind: "account",
    platform: p.platform,
    handle,
    key: `${p.platform}:${handle.toLowerCase()}`,
  };
}

type AccountRecord = {
  id: string;
  platform: Platform;
  handle: string;
  status: string;
  external_id?: string | null;
  /** Why a paused account is paused: "cap" when the import paused it at the active cap; null when a person did. */
  paused_reason?: string | null;
};

/** The hint tracking.cap_active_accounts raises with. */
const CAP_HINT = "active_account_cap";

function must<T>(
  res: { data: T; error: { message: string; code?: string; hint?: string | null } | null },
  what: string,
): T {
  // A parallel press filled the cap between our count and this write.
  if (res.error?.code === "23514" && res.error.hint === CAP_HINT)
    throw new WriteError(res.error.message, 409);
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

/** Adds the profile links among `links`; every other line comes back skipped with its reason. */
export async function trackAccounts(
  client: SupabaseClient,
  workspaceId: string,
  links: unknown,
): Promise<AccountTrackResult[]> {
  if (!Array.isArray(links) || links.some((l) => typeof l !== "string"))
    throw new WriteError("links must be a list of strings");
  // The array's length says nothing: one string can hold thousands of lines.
  const text = (links as string[]).join("\n");
  if (
    text.length > MAX_LINKS * 400 ||
    text.split(/[\r\n]+/).filter((l) => l.trim()).length > MAX_LINKS
  )
    throw new WriteError(`at most ${MAX_LINKS} links at a time`);
  const db = client.schema("tracking");
  const existing = await pages<AccountRecord>("accounts", (from, to) =>
    db
      .from("creator_accounts")
      .select("id, platform, handle, status, external_id, paused_reason")
      .eq("workspace_id", workspaceId)
      .order("id")
      .range(from, to),
  );
  const byKey = new Map<string, AccountRecord>();
  for (const a of existing) {
    byKey.set(`${a.platform}:${a.handle.toLowerCase()}`, a);
    // A Facebook profile.php?id= or /people/.../<id> link names the account by its numeric id.
    if (a.external_id) byKey.set(`${a.platform}:${a.external_id.toLowerCase()}`, a);
  }
  const active = new Map<Platform, number>();
  for (const a of existing)
    if (a.status === "active") active.set(a.platform, (active.get(a.platform) ?? 0) + 1);
  const room = (platform: Platform) => {
    const cap = MAX_ACTIVE[platform];
    return cap == null || (active.get(platform) ?? 0) < cap;
  };
  const take = (platform: Platform) => active.set(platform, (active.get(platform) ?? 0) + 1);

  const lines = parseLines(text).map(accountLine);
  const out: AccountTrackResult[] = [];
  const toInsert: { p: AccountLine; at: number }[] = [];
  for (const p of lines) {
    if (p.kind !== "account") {
      out.push({ line: p.line, status: "skipped", platform: p.platform, reason: p.reason });
      continue;
    }
    const found = byKey.get(p.key!);
    if (found?.status === "active") {
      out.push(result(p, "already", found.id));
      continue;
    }
    // An account the import paused at the active cap wakes through the cap check
    // below; one a person paused stays paused.
    if (found?.status === "paused" && found.paused_reason !== "cap") {
      out.push({
        ...result(p, "paused", found.id),
        reason: "Paused by a person; it stays paused",
      });
      continue;
    }
    if (!room(p.platform!)) {
      out.push({
        line: p.line,
        status: "skipped",
        platform: p.platform,
        handle: p.handle,
        reason: `This workspace already has ${MAX_ACTIVE[p.platform!]} active ${PLATFORM_NAME[p.platform!]} accounts`,
      });
      continue;
    }
    take(p.platform!);
    if (found) {
      // Wake only the state we read: a cap-paused row must still say "cap", so
      // a person who paused it since is not overridden.
      let q = db
        .from("creator_accounts")
        .update({ status: "active", paused_reason: null })
        .eq("workspace_id", workspaceId)
        .eq("id", found.id)
        .eq("status", found.status);
      if (found.status === "paused") q = q.eq("paused_reason", "cap");
      const changed = must(await q.select("id"), "reactivate account") as { id: string }[];
      if (changed.length) out.push(result(p, "reactivated", found.id));
      else if (found.status === "paused")
        out.push({
          ...result(p, "paused", found.id),
          reason: "Paused by a person; it stays paused",
        });
      else out.push(result(p, "already", found.id));
      continue;
    }
    toInsert.push({ p, at: out.length });
    out.push(result(p, "added", ""));
    byKey.set(p.key!, { id: "", platform: p.platform!, handle: p.handle!, status: "active" });
  }
  if (toInsert.length) {
    const rows = must(
      await db
        .from("creator_accounts")
        .insert(
          toInsert.map(({ p }) => ({
            workspace_id: workspaceId,
            platform: p.platform,
            handle: p.handle,
            source: "public",
            status: "active",
          })),
        )
        .select("id, platform, handle"),
      "add accounts",
    ) as { id: string; platform: Platform; handle: string }[];
    const ids = new Map(rows.map((r) => [`${r.platform}:${r.handle.toLowerCase()}`, r.id]));
    for (const { p, at } of toInsert) out[at].accountId = ids.get(p.key!);
  }
  return out;
}

const PLATFORM_NAME: Record<Platform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
};

const result = (
  p: AccountLine,
  status: AccountTrackResult["status"],
  accountId: string,
): AccountTrackResult => ({
  line: p.line,
  status,
  accountId,
  platform: p.platform,
  handle: p.handle,
});

/** PATCH body: { status: "archived" } (Stop Tracking Account), the only change a member makes. */
export async function updateAccount(
  client: SupabaseClient,
  workspaceId: string,
  id: string,
  body: unknown,
): Promise<{ id: string; status: string }> {
  const b = (body ?? {}) as { status?: unknown };
  // Waking an account goes through Track Accounts, which wakes only one the import paused at the cap.
  if (b.status !== "archived") throw new WriteError("status can only be archived");
  const rows = must(
    await client
      .schema("tracking")
      .from("creator_accounts")
      .update({ status: "archived", paused_reason: null })
      .eq("workspace_id", workspaceId)
      .eq("id", id)
      .select("id, status"),
    "update account",
  ) as { id: string; status: string }[];
  if (!rows.length) throw new WriteError("account not found", 404);
  return rows[0];
}

/** The route wrapper: session, workspace membership, JSON body, then the write. */
export function accountsWriteHandler(
  run: (ctx: {
    client: SupabaseClient;
    workspaceId: string;
    body: unknown;
    params: Record<string, string>;
  }) => Promise<unknown>,
) {
  return async ({ request, params }: { request: Request; params?: Record<string, string> }) => {
    try {
      const url = new URL(request.url);
      const ctx = await authenticateAndScope(request, url.searchParams.get("workspaceId"));
      const body = await request.json().catch(() => {
        throw new WriteError("body must be JSON");
      });
      const data = await run({
        // Tracking.* post-dates the generated Database types.
        client: supabaseAdmin as unknown as SupabaseClient,
        workspaceId: ctx.workspaceId,
        body,
        params: params ?? {},
      });
      warmSoon(ctx.workspaceId);
      return Response.json({ data });
    } catch (e) {
      if (e instanceof WriteError)
        return Response.json({ error: { message: e.message } }, { status: e.status });
      return jsonError(e);
    }
  };
}
