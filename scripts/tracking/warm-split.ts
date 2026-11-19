// The collector's warm after a run, one request per part. A single warm
// of every view in one request can answer 500 and lose every view, so the
// first visitors compute every page. Instead the API names its parts in
// priority order (the Overview's 7 days and All Videos' first page first,
// collections last) and each is its own small request; a
// part that fails costs only itself and is tried once more at the end.

type Post = (query: string, timeoutMs: number) => Promise<{ status: number; text: string }>;
type Log = (line: string) => void;

/** One part's limit: a part is a few views, seconds even on a busy database. */
export const PART_TIMEOUT_MS = 60_000;

type Plan = { parts: string[]; claim?: { key: string; version: string; nonce: string } };

async function plan(
  post: Post,
  timeoutMs: number,
): Promise<Plan | { status: number; text: string }> {
  const res = await post("&plan=1", timeoutMs);
  const data =
    res.status === 200 ? (JSON.parse(res.text) as { data?: Partial<Plan> }).data : undefined;
  return Array.isArray(data?.parts) ? (data as Plan) : res;
}

export async function warmSplit(
  post: Post,
  log: Log,
  /** No part starts past this (the run start's warm, which holds up the run's writes). */
  budgetMs = Infinity,
): Promise<{ failed: string[] }> {
  const started = Date.now();
  // 120 s, the old single warm's limit: an older deployment warms everything here.
  const first = await plan(post, 120_000);
  if (!("parts" in first)) {
    // An older deployment ignores plan=1 and warms everything in that one request.
    log(`warm: ${first.status} ${first.text.slice(0, 200)}`);
    return { failed: first.status === 200 ? [] : ["all"] };
  }
  const totals = { warmed: 0, cached: 0, held: 0 };
  let replanned = false;
  const claims = first.claim ? [first.claim] : [];
  const one = async (id: string): Promise<"ok" | "failed" | "unknown"> => {
    try {
      const res = await post(`&part=${encodeURIComponent(id)}`, PART_TIMEOUT_MS);
      if (res.status === 400 && res.text.includes("unknown part")) return "unknown";
      if (res.status !== 200) {
        log(`warm part ${id}: ${res.status} ${res.text.slice(0, 200)}`);
        return "failed";
      }
      const r = (
        JSON.parse(res.text) as { data: { warmed?: number; cached?: number; held?: boolean } }
      ).data;
      totals.warmed += r.warmed ?? 0;
      totals.cached += r.cached ?? 0;
      if (r.held) totals.held++;
      return "ok";
    } catch (e) {
      log(`warm part ${id} failed: ${e instanceof Error ? e.message : String(e)}`);
      return "failed";
    }
  };
  let failed: string[] = [];
  const done = new Set<string>();
  let skipped = 0;
  const pass = async (ids: string[]): Promise<void> => {
    for (const [i, id] of ids.entries()) {
      if (Date.now() - started > budgetMs) {
        skipped += ids.length - i;
        return;
      }
      const r = await one(id);
      if (r === "ok") done.add(id);
      else if (r === "failed") {
        if (!failed.includes(id)) failed.push(id);
      } else if (!replanned) {
        // A new UTC day moved the ranges: the rest of the new day's plan, once.
        replanned = true;
        const again = await plan(post, PART_TIMEOUT_MS).catch(() => null);
        if (again && "parts" in again) {
          log(`warm: a new day's plan after ${id}`);
          if (again.claim) claims.push(again.claim);
          return pass(again.parts.filter((p) => !done.has(p)));
        }
      }
    }
  };
  await pass(first.parts);
  const retry = failed;
  failed = [];
  await pass(retry);
  // The version's warm claims (taken at the plans) are done: stale reads revalidate on their own again.
  for (const c of claims) {
    await post(
      `&finish=1&claim=${encodeURIComponent(c.key)}&version=${c.version}&nonce=${encodeURIComponent(c.nonce)}`,
      PART_TIMEOUT_MS,
    ).catch((e) => log(`warm finish failed: ${e instanceof Error ? e.message : String(e)}`));
  }
  log(
    `warm: ${first.parts.length} parts in ${((Date.now() - started) / 1000).toFixed(1)} s, ` +
      `${totals.warmed} views warmed, ${totals.cached} cached, ${totals.held} held by another` +
      (skipped ? `, ${skipped} past the budget` : "") +
      (failed.length ? `, failed: ${failed.join(" ")}` : ""),
  );
  return { failed };
}
