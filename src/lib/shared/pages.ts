// One copy of the PostgREST paging loop.
// PostgREST answers at most max-rows rows a call whatever range is
// asked for, so every read of a whole set walks it a page at a time. Every
// store, script and health read used to carry its own loop; this is the one.

import { must } from "./supabase-result";

/** PostgREST's max-rows: the most rows one answer carries. */
export const PAGE = 1000;

type PageReply<T> = { data: T[] | null; error: { message: string } | null };

/**
 * Builds one page of a query: `from` and `to` are the 0-based inclusive row
 * bounds to pass to `.range(from, to)`. The query must carry a stable order
 * (`.order(...)`): without one Postgres promises no row order, so pages could
 * skip and repeat rows. An RPC orders its own rows and is exempt.
 */
type PageQuery<T> = (from: number, to: number) => PromiseLike<PageReply<T>>;

/**
 * Every row of an ordered query, `pageSize` at a time until a short page.
 * Throws "<what>: <message>" on a failed page and "<what>: paged with no
 * order" when the real client is asked to page a table read with no order.
 */
export async function pages<T>(
  what: string,
  query: PageQuery<T>,
  pageSize: number = PAGE,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const page = query(from, from + pageSize - 1);
    assertOrdered(page, what);
    const rows = must(await page, what) ?? [];
    out.push(...rows);
    if (rows.length < pageSize) return out;
  }
}

/**
 * A supabase-js builder carries its request as `url`: `order` is set by
 * `.order(...)` and the path holds `/rpc/` for a function call. A fake with no
 * `url` is trusted to check its own order (the shared paging fake throws).
 */
function assertOrdered(page: unknown, what: string) {
  const url = (page as { url?: unknown }).url;
  if (!(url instanceof URL)) return;
  if (url.pathname.includes("/rpc/")) return;
  if (!url.searchParams.has("order")) throw new Error(`${what}: paged with no order`);
}
