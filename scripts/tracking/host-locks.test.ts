// @vitest-environment node
// read-tracked reads beside a collector run. It never takes the
// collector's lock (a read holding it at a slot would make the collect skip),
// only its own, which collect.ts reads to know another writer is alive.
// one lock rule for both (host-locks.ts).
import { spawn, spawnSync, type ChildProcess } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir, uptime } from "node:os";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COLLECT_LOCK,
  COLLECT_LOCK_REFRESH_MS,
  COLLECT_LOCK_STALE_MS,
  COLLECT_RUN_FILE,
  LockHeld,
  READ_TRACKED_LOCK,
  READ_TRACKED_LOCK_STALE_MS,
  collectorAlive,
  heldBy,
  readTrackedAlive,
  takeCollectLock,
  takeHostLock,
  takeReadTrackedLock,
} from "./host-locks";
import { STALE_RUN_MINUTES } from "../../src/lib/tracking/health";

// The boot check: a lock older than the host's uptime is from before this boot
// and free. A fresh CI runner has been up a few minutes, which would make a
// 29-minute-old lock free before the stale rule is reached, so this host has
// been up a week; the boot check's own test ages its lock past that.
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, uptime: () => 7 * 86_400 };
});

let dir: string | undefined;
const lockIn = () => {
  const d = mkdtempSync(join(tmpdir(), "read-tracked-lock-"));
  dir = d;
  return join(d, "read-tracked.lock");
};
let other: ChildProcess | undefined;
/** Another live process: a sleeping child. */
const livePid = () => {
  other = spawn("sleep", ["30"]);
  return other.pid!;
};
afterEach(() => {
  vi.restoreAllMocks();
  if (dir) rmSync(dir, { recursive: true, force: true });
  other?.kill();
  other = undefined;
});

/** A pid that is certainly dead: a child that has already exited. */
const deadPid = () => {
  const r = spawnSync("true");
  return r.pid;
};

describe("takeReadTrackedLock", () => {
  it("keeps the lock files in one place, and only host-locks names them", () => {
    expect(COLLECT_LOCK.endsWith("/.local/share/viewtally/collect.lock")).toBe(true);
    expect(COLLECT_RUN_FILE.endsWith("/.local/share/viewtally/collect.run")).toBe(true);
    expect(READ_TRACKED_LOCK.endsWith("/.local/share/viewtally/read-tracked.lock")).toBe(true);
    for (const f of ["collect.ts", "read-tracked.ts"]) {
      const src = readFileSync(join(__dirname, f), "utf8");
      expect(src).not.toContain("collect.lock");
      expect(src).not.toContain("read-tracked.lock");
    }
  });

  it("skips while another live read-tracked holds it, and leaves its lock alone", () => {
    const path = lockIn();
    const pid = livePid();
    writeFileSync(path, String(pid));
    expect(takeReadTrackedLock(path)).toBeNull();
    expect(readFileSync(path, "utf8")).toBe(String(pid));
  });

  it("takes a lock left by a killed run whose pid is now another live process", () => {
    // Its own pid: this process takes the lock only when it holds none.
    const own = lockIn();
    writeFileSync(own, String(process.pid));
    const release = takeReadTrackedLock(own);
    expect(release).not.toBeNull();
    release!();
    // Older than any run, or from before this boot.
    const old = join(dir!, "old.lock");
    writeFileSync(old, String(livePid()));
    const then = (Date.now() - READ_TRACKED_LOCK_STALE_MS - 60_000) / 1000;
    utimesSync(old, then, then);
    expect(takeReadTrackedLock(old)).not.toBeNull();
  });

  it("knows when a collector run holds collect.ts's lock", () => {
    const path = lockIn();
    expect(collectorAlive(path)).toBe(false);
    writeFileSync(path, String(livePid()));
    expect(collectorAlive(path)).toBe(true);
    writeFileSync(path, String(deadPid()));
    expect(collectorAlive(path)).toBe(false);
  });

  it("takes a free lock with its pid, as collect.ts reads it, and releases it", () => {
    const path = lockIn();
    const release = takeReadTrackedLock(path);
    expect(release).not.toBeNull();
    expect(readFileSync(path, "utf8")).toBe(String(process.pid));
    // While held, another process's taker gets nothing (collect.ts reads it as alive).
    const script = `import { takeReadTrackedLock } from ${JSON.stringify(join(__dirname, "host-locks.ts"))};
      process.stdout.write(String(takeReadTrackedLock(${JSON.stringify(path)}) === null));`;
    const r = spawnSync("bun", ["-e", script], { encoding: "utf8" });
    expect(r.stdout).toBe("true");
    release!();
    expect(existsSync(path)).toBe(false);
  });

  it("makes its folder when the host has none yet, instead of skipping every run", () => {
    const path = join(lockIn(), "..", "new", "folder", "read-tracked.lock");
    const release = takeReadTrackedLock(path);
    expect(release).not.toBeNull();
    release!();
  });

  it("clears a dead run's lock and takes it", () => {
    const path = lockIn();
    writeFileSync(path, String(deadPid()));
    const release = takeReadTrackedLock(path);
    expect(release).not.toBeNull();
    expect(readFileSync(path, "utf8")).toBe(String(process.pid));
    release!();
  });
});

/** Sets a file's times `ms` before now. */
const age = (path: string, ms: number) => {
  const t = (Date.now() - ms) / 1000;
  utimesSync(path, t, t);
};
/** A process under another user: signalling it is EPERM, whoever runs the tests. */
const OTHER_USERS_PID = 424242;
const eperm = () =>
  vi.spyOn(process, "kill").mockImplementation((pid) => {
    if (pid !== OTHER_USERS_PID) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });

describe("one lock rule for both jobs", () => {
  it("never takes an empty or garbled lock as held", () => {
    for (const body of ["", "0", "garbled", "-1"]) {
      const path = lockIn();
      writeFileSync(path, body);
      expect(heldBy(path, COLLECT_LOCK_STALE_MS)).toBeNull();
      expect(collectorAlive(path)).toBe(false);
      expect(readTrackedAlive(path)).toBe(false);
      const lock = takeCollectLock("run-a", path, join(dir!, "collect.run"));
      expect(readFileSync(path, "utf8")).toBe(String(process.pid));
      lock.release();
      rmSync(dir!, { recursive: true, force: true });
    }
  });

  it("counts a process under another user as alive (EPERM), and never deletes its lock", () => {
    eperm();
    const path = lockIn();
    writeFileSync(path, String(OTHER_USERS_PID));
    expect(heldBy(path, COLLECT_LOCK_STALE_MS)).toBe(OTHER_USERS_PID);
    expect(collectorAlive(path)).toBe(true);
    expect(() => takeCollectLock("run-a", path, join(dir!, "collect.run"))).toThrow(
      new LockHeld(`the previous run (pid ${OTHER_USERS_PID}) is still going`),
    );
    expect(takeReadTrackedLock(path)).toBeNull();
    expect(readFileSync(path, "utf8")).toBe(String(OTHER_USERS_PID));
  });

  it("takes a lock from before this boot whose pid a new process now has", () => {
    const path = lockIn();
    const pid = livePid();
    writeFileSync(path, String(pid));
    expect(collectorAlive(path)).toBe(true);
    // Written a minute before the boot: well within any stale age if the clock were all.
    age(path, uptime() * 1000 + 60_000);
    expect(heldBy(path, Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(collectorAlive(path)).toBe(false);
    const runFile = join(dir!, "collect.run");
    writeFileSync(runFile, "run-before-reboot");
    const lock = takeCollectLock("run-b", path, runFile);
    expect(lock.dead).toBe("run-before-reboot");
    expect(readFileSync(path, "utf8")).toBe(String(process.pid));
    expect(readFileSync(runFile, "utf8")).toBe("run-b");
    lock.release();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(runFile)).toBe(false);
  });

  it("holds a live collector's lock until the health sweep would call the run dead", () => {
    expect(COLLECT_LOCK_STALE_MS).toBe(STALE_RUN_MINUTES * 60_000);
    const path = lockIn();
    const runFile = join(dir!, "collect.run");
    writeFileSync(path, String(livePid()));
    // A run 29 minutes past its last refresh still holds; 31 minutes is a killed run's.
    age(path, COLLECT_LOCK_STALE_MS - 60_000);
    expect(() => takeCollectLock("run-a", path, runFile)).toThrow(LockHeld);
    age(path, COLLECT_LOCK_STALE_MS + 60_000);
    takeCollectLock("run-a", path, runFile).release();
  });

  it("refreshes the collector's lock while the run holds it, and stops on release", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const path = lockIn();
      const lock = takeCollectLock("run-a", path, join(dir!, "collect.run"));
      age(path, COLLECT_LOCK_STALE_MS + 60_000);
      vi.advanceTimersByTime(COLLECT_LOCK_REFRESH_MS);
      expect(Date.now() - statSync(path).mtimeMs).toBeLessThan(10_000);
      lock.release();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up after its tries instead of looping on a lock it cannot clear, and fails the run", () => {
    // A folder where the lock should be: never created, never unlinked.
    const path = lockIn();
    mkdirSync(path);
    expect(takeHostLock(path, READ_TRACKED_LOCK_STALE_MS)).toBeNull();
    // Not a skip: a lock that cannot be made fails the run.
    let thrown: unknown;
    try {
      takeCollectLock("run-a", path, join(dir!, "collect.run"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(LockHeld);
    expect((thrown as Error).message).toBe(`the collector lock ${path} could not be taken`);
  });
});

describe("read-tracked.ts beside a live collector", () => {
  it("looks while the collector holds its lock, at any time of day, and leaves that lock alone", async () => {
    const home = mkdtempSync(join(tmpdir(), "read-tracked-home-"));
    dir = home;
    mkdirSync(join(home, ".local/share/viewtally"), { recursive: true });
    const lock = join(home, ".local/share/viewtally/collect.lock");
    writeFileSync(lock, String(process.pid)); // a live "collector"
    // A local PostgREST stand-in: the workspace lookup answers, everything
    // else is a 500. A request past the lookup means look() went ahead.
    const paths: string[] = [];
    const server = createServer((req, res) => {
      const url = req.url ?? "";
      paths.push(url);
      if (url.startsWith("/rest/v1/workspaces")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ id: "ws-test" }]));
        return;
      }
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "test server: not served" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const out = await new Promise<string>((resolve) => {
        const child = spawn("bun", [join(__dirname, "read-tracked.ts"), "--once"], {
          env: {
            ...process.env,
            HOME: home,
            SUPABASE_URL: base,
            SUPABASE_SERVICE_ROLE_KEY: "test",
            WORKSPACE_ID: "ws-test",
            APP_URL: "http://127.0.0.1:9",
          },
        });
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.stderr.on("data", (d) => (text += d));
        child.on("close", () => resolve(text));
      });
      // The workspace resolved, and the look itself reached the database.
      expect(out).not.toContain("workspace lookup");
      expect(out).not.toContain("no such workspace");
      expect(paths.some((p) => p.startsWith("/rest/v1/workspaces"))).toBe(true);
      expect(paths.some((p) => p.startsWith("/rest/v1/videos"))).toBe(true);
      expect(out).toContain("read-tracked failed");
      expect(readFileSync(lock, "utf8")).toBe(String(process.pid));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 30_000);
});
