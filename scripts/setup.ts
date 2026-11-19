#!/usr/bin/env bun
// One-command setup of Viewtally on an empty Supabase project:
//
//   bun run setup [--project-ref=<ref>] [--email=<you>] [--workspace=<name>] [--app-url=<url>] [--yes] [--force] [--dry-run]
//
// It checks the prerequisites, applies the database migration with the
// Supabase CLI, makes the dashboard changes through the Management API (expose
// the tracking schema, turn off sign-ups, set the sign-in URLs), writes .env
// with the project's URL and keys, and creates your owner account and first
// workspace with scripts/bootstrap.ts. Run it again at any time; finished steps
// report "already done". `--help` lists every flag. The flow itself lives in
// scripts/setup/run.ts; this file wires it to the real terminal, files and
// network. No secret is ever printed.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrap } from "./bootstrap";
import { parseSetupArgs, USAGE } from "./setup/args";
import { writePrivateFile } from "./setup/env-file";
import { checkPrereqs } from "./setup/prereqs";
import { terminalPrompter } from "./setup/prompt";
import { runSetup, type SetupDeps } from "./setup/run";
import { serviceClient } from "./tracking/service-client";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function which(program: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, program);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

function version(program: string, args: string[]): string | null {
  const r = spawnSync(program, args, { encoding: "utf8", timeout: 15_000 });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || r.stderr).trim().split("\n")[0]?.trim() || null;
}

function runSupabase(
  args: string[],
  env: Record<string, string>,
  onLine: (line: string) => void,
): Promise<{ code: number; output: string }> {
  return new Promise((done) => {
    const child = spawn("supabase", args, {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let pending = "";
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output += text;
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) onLine(line);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (e) => {
      onLine(e.message);
      done({ code: 127, output });
    });
    child.on("close", (code) => {
      if (pending.trim()) onLine(pending);
      done({ code: code ?? 1, output });
    });
  });
}

async function main(): Promise<number> {
  let opts;
  try {
    opts = parseSetupArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(USAGE);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  const interactive = Boolean(process.stdin.isTTY) && !opts.yes;
  const deps: SetupDeps = {
    fetch: (input, init) => fetch(input, init),
    write: (line) => console.log(line),
    prompt: interactive ? terminalPrompter : null,
    env: process.env,
    readFile: (path) => {
      const full = join(ROOT, path);
      return existsSync(full) ? readFileSync(full, "utf8") : null;
    },
    writeFile: (path, text) => writePrivateFile(join(ROOT, path), text),
    runSupabase,
    prereqs: () =>
      checkPrereqs({
        bunVersion: process.versions.bun,
        which,
        version,
        collectSource: readFileSync(join(ROOT, "scripts/tracking/collect.ts"), "utf8"),
        env: process.env,
      }),
    bootstrap: ({ url, serviceKey, email, workspace }) =>
      bootstrap(serviceClient(serviceKey, { url }), { email, workspace }),
    findWorkspace: async ({ url, serviceKey, id }) => {
      const { data, error } = await serviceClient(serviceKey, { url })
        .from("workspaces")
        .select("name")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(`workspace lookup: ${error.message}`);
      return data ? ((data.name as string | null) ?? id) : null;
    },
    randomSecret: () => randomBytes(32).toString("hex"),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
  return runSetup(opts, deps);
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  },
);
