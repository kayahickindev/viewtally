// The shared PostgREST paging fake. The in-memory fake in src/test/fake-supabase treats order,
// limit and range as no-ops, so a loop that stops after one page cannot fail
// on it. `pagingClient` answers as PostgREST does: filtered, ordered, cut to
// the range or limit, and never more than 1,000 rows in a reply. A page asked
// for with no order throws: its rows have no stable order, so paging could
// skip or repeat them.
import type { SupabaseClient } from "@supabase/supabase-js";

export type Row = Record<string, unknown>;
/** PostgREST's max-rows: the most rows one answer carries. */
export const SERVER_MAX_ROWS = 1000;

export function pagingClient(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let columns: string[] = [];
    let start = 0;
    let count = SERVER_MAX_ROWS;
    let ordered = false;
    let paged = false;
    const chain = {
      select(list: string) {
        columns = list.split(",").map((c) => c.trim());
        return chain;
      },
      eq(c: string, v: unknown) {
        rows = rows.filter((r) => r[c] === v);
        return chain;
      },
      gt(c: string, v: number) {
        rows = rows.filter((r) => (r[c] as number) > v);
        return chain;
      },
      gte(c: string, v: string) {
        rows = rows.filter((r) => Date.parse(r[c] as string) >= Date.parse(v));
        return chain;
      },
      in(c: string, vs: readonly unknown[]) {
        const wanted = new Set(vs);
        rows = rows.filter((r) => wanted.has(r[c]));
        return chain;
      },
      order(c: string, opts?: { ascending?: boolean }) {
        const sign = opts?.ascending === false ? -1 : 1;
        rows = [...rows].sort(
          (a, b) => sign * ((a[c] as string | number) < (b[c] as string | number) ? -1 : 1),
        );
        ordered = true;
        return chain;
      },
      limit(n: number) {
        count = n;
        paged = true;
        return chain;
      },
      range(a: number, b: number) {
        start = a;
        count = b - a + 1;
        paged = true;
        return chain;
      },
      then(done: (reply: { data: Row[]; error: null }) => unknown) {
        if (paged && !ordered) throw new Error(`${table}: a page with no order`);
        const page = rows.slice(start, start + Math.min(count, SERVER_MAX_ROWS));
        const data = page.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]])));
        return Promise.resolve({ data, error: null }).then(done);
      },
    };
    return chain;
  };
  return { schema: () => ({ from }) } as unknown as SupabaseClient;
}
