// A stale answer is the previous data version's body, served while
// the server computes the current one. The page shows it at once, then asks
// again until the new numbers land: every active tracking-api query is
// refetched a few seconds after a stale answer, backing off while answers
// stay stale, for at most STALE_REFRESH_MAX_MS.

/** The header a stale answer carries (http.server.ts STALE_HEADER). */
export const STALE_HEADER = "x-tracking-stale";

/**
 * The header an answer from the stored-totals fallback carries:
 * the database gave up on the lens read, so stored totals answered and the
 * body was never stored. A client checking numbers asks such a read again.
 */
export const FALLBACK_HEADER = "x-tracking-fallback";

/**
 * The headers GET /freshness answers with the transaction snapshot its last
 * refreshes were read in and the data version that snapshot saw,
 * so a client can compare against the database's own reads as of the same
 * snapshot, before or during a collector run, once the version is current.
 */
export const READS_AS_OF_HEADER = "x-tracking-reads-as-of";
export const READS_VERSION_HEADER = "x-tracking-reads-version";

const DELAYS_MS = [2_000, 3_000, 5_000, 8_000, 13_000, 20_000];
export const STALE_REFRESH_MAX_MS = 3 * 60_000;

/** A stale answer this long after the last one starts a new series (longer than any delay). */
const QUIET_MS = 30_000;

export function staleRefresher(
  refetch: () => void,
  timers: Pick<typeof globalThis, "setTimeout" | "clearTimeout"> = globalThis,
  clock: () => number = Date.now,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let since = 0;
  let last: number | null = null;
  let step = 0;
  return {
    /** A stale answer arrived. */
    stale() {
      const now = clock();
      if (last == null || now - last > QUIET_MS) {
        since = now;
        step = 0;
      }
      last = now;
      if (timer != null || now - since > STALE_REFRESH_MAX_MS) return;
      timer = timers.setTimeout(
        () => {
          timer = null;
          refetch();
        },
        DELAYS_MS[Math.min(step++, DELAYS_MS.length - 1)],
      );
    },
  };
}
