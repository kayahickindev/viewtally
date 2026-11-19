// A PostgREST fake for the payout ledger's source. Like the real server it answers at most MAX_ROWS rows per call,
// whatever range is asked for, so a reader that stops after one page or sends
// every pair in one RPC loses rows exactly as it would in production.
// It applies eq, neq and in on every column, workspace_id included, orders by
// the asked column and serves `.range(from, to)` as the offset and limit.

import type { SupabaseClient } from "@supabase/supabase-js";

/** PostgREST's max-rows: the most rows one answer carries. */
export const MAX_ROWS = 1000;

export type Row = Record<string, unknown>;

/** One reading per (video, day) pair, as tracking.payout_views_at returns it. */
export type ReadingRow = {
  views: number | null;
  method: string;
  source: string | null;
  captured_at: string | null;
};

export interface FakeCall {
  table: string;
  /** Rows the filters matched, before the range and the cap. */
  matched: number;
  /** Rows the answer carried. */
  returned: number;
}

export function postgrestFake(
  tables: Record<string, Row[]>,
  /** payout_views_at's answer for a pair, or undefined for no row. */
  reading: (videoId: string, day: string, today: string) => ReadingRow | undefined = () =>
    undefined,
) {
  const calls: FakeCall[] = [];

  const served = new Map<string, number>();

  const query = (table: string) => {
    const all = tables[table] ?? [];
    let rows = [...all];
    let from = 0;
    let to = Number.POSITIVE_INFINITY;
    let ordered = false;
    // Like PostgREST's 42703: a filter or order on a column the table lacks is an error.
    const column = (c: string) => {
      if (all.length && !all.some((r) => c in r)) throw new Error(`${table}.${c} does not exist`);
    };
    const q = {
      select: () => q,
      eq: (c: string, v: unknown) => (column(c), (rows = rows.filter((r) => r[c] === v)), q),
      // SQL: a null column is neither equal nor unequal, so neq drops it too.
      neq: (c: string, v: unknown) => (
        column(c),
        (rows = rows.filter((r) => r[c] != null && r[c] !== v)),
        q
      ),
      in: (c: string, vs: readonly unknown[]) => {
        column(c);
        // The source keeps in() lists to 200 ids so the request URL stays short.
        if (vs.length > 200) throw new Error(`in(${c}) with ${vs.length} values`);
        rows = rows.filter((r) => vs.includes(r[c]));
        return q;
      },
      // One ascending key, nulls last, as Postgres sorts by default.
      order: (c: string) => {
        column(c);
        if (ordered) throw new Error("the fake orders by one column only");
        ordered = true;
        const key = (r: Row) => (r[c] == null ? null : String(r[c]));
        rows = [...rows].sort((a, b) => {
          const x = key(a);
          const y = key(b);
          return x === y ? 0 : x === null ? 1 : y === null ? -1 : x.localeCompare(y);
        });
        return q;
      },
      range: (a: number, b: number) => ((from = a), (to = b), q),
      then: (resolve: (r: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        // Without ORDER BY, Postgres promises no order: each answer starts somewhere
        // else, so paging an unordered query drops and repeats rows.
        const n = served.get(table) ?? 0;
        served.set(table, n + 1);
        if (!ordered && rows.length) {
          const k = (n * 7919) % rows.length;
          rows = [...rows.slice(k), ...rows.slice(0, k)];
        }
        const asked = rows.slice(from, to + 1);
        const data = asked.slice(0, MAX_ROWS);
        calls.push({ table, matched: rows.length, returned: data.length });
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return q;
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "payout_views_at") throw new Error(`unexpected rpc ${fn}`);
    const ids = args.p_video_ids as string[];
    const days = args.p_days as string[];
    const today = args.p_today as string;
    const all = ids.flatMap((id, i) => {
      const r = reading(id, days[i], today);
      return r ? [{ video_id: id, day: days[i], ...r }] : [];
    });
    const data = all.slice(0, MAX_ROWS);
    calls.push({ table: `rpc:${fn}`, matched: all.length, returned: data.length });
    return { data, error: null };
  };

  const client = {
    schema: (s: string) => {
      if (s !== "tracking") throw new Error(`unexpected schema ${s}`);
      return { from: query, rpc };
    },
  } as unknown as SupabaseClient;

  return { client, calls };
}
