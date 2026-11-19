// The collector host's run locks: one rule
// for the collector's lock (collect.ts) and read-tracked's. A lock is a file created exclusively with the holder's pid as its
// first word. It is held while all of these are true:
//   - its pid is alive (EPERM counts: the process exists under another user);
//   - it was written in this boot (a reboot's new process may have the pid);
//   - it does not name this very process (which takes it only when it holds none);
//   - it was written or refreshed within the lock's stale age.
// Otherwise it is left over from a killed run, and is cleared and taken, at
// most `tries` times.
//
// read-tracked never takes the collector's lock (a read holding it at a slot
// would make the collect skip); it reads it to know a collector is running,
// and the collector reads read-tracked's to know another writer is alive.

import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, uptime } from "node:os";
import { dirname, join } from "node:path";
import { STALE_RUN_MINUTES } from "../../src/lib/tracking/health";
import { BEAT_MS } from "./run-marks";

const HOST_DIR = join(homedir(), ".local/share/viewtally");
/** Held by a live pid while a collector run is going. */
export const COLLECT_LOCK = join(HOST_DIR, "collect.lock");
/** Beside COLLECT_LOCK: the collector run that holds it. */
export const COLLECT_RUN_FILE = join(HOST_DIR, "collect.run");
/** Held while a read-tracked run reads. */
export const READ_TRACKED_LOCK = join(HOST_DIR, "read-tracked.lock");

/**
 * A read-tracked run holds its lock 5 minutes and the rollup after it, and
 * never refreshes it; past this the file is a killed run's.
 */
export const READ_TRACKED_LOCK_STALE_MS = 15 * 60_000;
/**
 * A collector run refreshes its lock every COLLECT_LOCK_REFRESH_MS for as long
 * as it runs (a full Instagram pass alone takes up to 46 minutes); a lock not
 * refreshed for as long as the health sweep calls a silent run dead is a
 * killed run's.
 */
export const COLLECT_LOCK_STALE_MS = STALE_RUN_MINUTES * 60_000;
export const COLLECT_LOCK_REFRESH_MS = BEAT_MS;

const alive = (pid: number) => {
  // An empty or garbled lock (a kill between create and write) names no
  // process: process.kill(0) would signal our own group and always succeed.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists under another user.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The pid holding the lock at `path` under the rule above, or null when none does. */
export function heldBy(path: string, staleMs: number, now = Date.now()): number | null {
  try {
    const pid = Number(readFileSync(path, "utf8").trim().split(/\s+/)[0]);
    const age = now - statSync(path).mtimeMs;
    const fromThisBoot = age < uptime() * 1000;
    if (pid === process.pid || !fromThisBoot || age > staleMs) return null;
    return alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** The lock's release, or null when a live process holds it (or it could not be taken in `tries`). */
export function takeHostLock(path: string, staleMs: number, tries = 3): (() => void) | null {
  if (tries <= 0) return null;
  // A missing folder would fail every create, and every run would skip.
  mkdirSync(dirname(path), { recursive: true });
  try {
    const fd = openSync(path, "wx");
    writeSync(fd, String(process.pid));
    closeSync(fd);
  } catch {
    if (heldBy(path, staleMs) != null) return null;
    try {
      unlinkSync(path);
    } catch {}
    return takeHostLock(path, staleMs, tries - 1);
  }
  return () => {
    try {
      unlinkSync(path);
    } catch {}
  };
}

/** read-tracked's lock: its release, or null when another live read-tracked run holds it. */
export function takeReadTrackedLock(path = READ_TRACKED_LOCK, tries = 3): (() => void) | null {
  return takeHostLock(path, READ_TRACKED_LOCK_STALE_MS, tries);
}

/** Whether a read-tracked run holds its lock on this host. */
export function readTrackedAlive(path = READ_TRACKED_LOCK): boolean {
  return heldBy(path, READ_TRACKED_LOCK_STALE_MS) != null;
}

/** Whether a collector run holds its lock on this host. */
export function collectorAlive(path = COLLECT_LOCK): boolean {
  return heldBy(path, COLLECT_LOCK_STALE_MS) != null;
}

export class LockHeld extends Error {}

/**
 * Takes this host's collector lock, or throws LockHeld while a live run
 * holds it (any other throw is a failed run). Beside it, the run
 * file names the collector run that holds it; whatever run it names when the
 * lock is taken is gone (no collector on this host is running), so its marks
 * end at once, even if it beat a moment ago. The lock is refreshed
 * until it is released.
 */
export function takeCollectLock(
  runId: string,
  path = COLLECT_LOCK,
  runFile = COLLECT_RUN_FILE,
): { release: () => void; dead?: string } {
  const releaseLock = takeHostLock(path, COLLECT_LOCK_STALE_MS);
  if (!releaseLock) {
    const pid = heldBy(path, COLLECT_LOCK_STALE_MS);
    // No live holder, yet no lock (an unwritable folder, a full disk): a
    // failed run (exit 1), never a quiet skip at every slot.
    if (pid == null) throw new Error(`the collector lock ${path} could not be taken`);
    throw new LockHeld(`the previous run (pid ${pid}) is still going`);
  }
  let dead: string | undefined;
  try {
    dead = readFileSync(runFile, "utf8").trim();
  } catch {}
  writeFileSync(runFile, runId);
  const refresh = setInterval(() => {
    try {
      const t = new Date();
      utimesSync(path, t, t);
    } catch {}
  }, COLLECT_LOCK_REFRESH_MS);
  refresh.unref?.();
  return {
    release: () => {
      clearInterval(refresh);
      try {
        unlinkSync(runFile);
      } catch {}
      releaseLock();
    },
    dead,
  };
}
