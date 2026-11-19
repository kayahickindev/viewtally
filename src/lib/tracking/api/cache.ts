// The shared read cache behind /api/v1. A page fires up to nine
// reads at once and each used to rebuild the whole workspace on its own; now
// requests on one server instance share every database read, in flight and
// after, for as long as the data has not changed.
//
// A space is one workspace at one data version on one UTC day:
// `${workspaceId}|${version}|${today}`. The version is tracking.data_version(),
// which rises with every committed write to any tracking table (collectors,
// imports, rollups, member edits) and with DDL on the tracking schema, so a new
// write opens a new space and the old one is never read again. The workspace
// is in the space, so one member never reads another workspace's entries.
//
// Two rules keep it exact: the version is read before any data (a write that
// commits mid-request then only makes a read newer than its version), and the
// version and the data come from the same primary database. A read replica
// behind the API URL would break the second; read the version from the
// primary first if one is ever added. The version is global, so any
// workspace's write empties every workspace's space; that costs hits, never
// correctness.

/**
 * `keep`, when given, decides whether a loaded value stays for later
 * requests: a value it refuses is answered to the callers already waiting on
 * it, then dropped, so the next request loads again (a lens total
 * the database gave up on).
 */
export type Memo = <T>(
  key: string,
  load: () => Promise<T>,
  keep?: (value: T) => boolean,
) => Promise<T>;

/** Per request: reads this instance already held (or had in flight) and reads it loaded. */
export interface MemoStats {
  hits: number;
  loads: number;
  /** Each load's kind (its key up to the first "|") and milliseconds, for Server-Timing. */
  timings?: string[];
}

const MAX_SPACES = 4;
const MAX_ENTRIES = 150;
const spaces = new Map<string, Map<string, Promise<unknown>>>();

function memoOver(
  entries: Map<string, Promise<unknown>>,
  bounded: boolean,
  stats?: MemoStats,
): Memo {
  return <T>(key: string, load: () => Promise<T>, keep?: (value: T) => boolean) => {
    const hit = entries.get(key) as Promise<T> | undefined;
    if (stats) stats[hit ? "hits" : "loads"]++;
    if (hit) {
      if (bounded) {
        entries.delete(key);
        entries.set(key, hit);
      }
      return hit;
    }
    const started = performance.now();
    const p = load();
    if (stats?.timings)
      p.then(
        () =>
          stats.timings!.push(`${key.split("|")[0]} ${Math.round(performance.now() - started)}`),
        () => {},
      );
    entries.set(key, p);
    // A failed read, or one `keep` refuses, is never kept: the next request tries again.
    p.then(
      (v) => {
        if (keep && !keep(v) && entries.get(key) === p) entries.delete(key);
      },
      () => {
        if (entries.get(key) === p) entries.delete(key);
      },
    );
    if (bounded) while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    return p;
  };
}

/**
 * Reads shared by every request for this workspace, version and day. With an
 * `epoch` (a collector run's minute), only by the requests of that
 * epoch: while a run writes, the version names data the run has moved past,
 * so a read is kept for its minute and never as the version's.
 */
export function sharedMemo(
  workspaceId: string,
  version: string,
  today: string,
  stats?: MemoStats,
  epoch = "",
): Memo {
  const space = `${workspaceId}|${version}|${today}|${epoch}`;
  let entries = spaces.get(space);
  if (entries) spaces.delete(space);
  else {
    entries = new Map();
    // The workspace's older versions and days, and the version's other
    // epochs, are never read again: free them now.
    for (const k of [...spaces.keys()]) {
      const [ws, v, day, e] = k.split("|");
      if (
        ws === workspaceId &&
        (BigInt(v) < BigInt(version) || day < today || (v === version && e !== epoch))
      )
        spaces.delete(k);
    }
  }
  spaces.set(space, entries);
  while (spaces.size > MAX_SPACES) spaces.delete(spaces.keys().next().value!);
  return memoOver(entries, true, stats);
}

/** Reads shared within one request only. */
export function requestMemo(stats?: MemoStats): Memo {
  return memoOver(new Map(), false, stats);
}

/** A cache key for a long argument list: the SHA-256 of its length-prefixed parts, never a lossy hash. */
export async function digest(parts: readonly string[]): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(parts.map((p) => `${p.length}:${p}`).join("")),
  );
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** For tests. */
export function clearSharedCache() {
  spaces.clear();
}
