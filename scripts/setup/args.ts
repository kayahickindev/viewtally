// Command-line flags for `bun run setup`.

import { parseArgs } from "node:util";
import type { SetupOptions } from "./run";
import { BRAND } from "../../src/lib/brand";

export const USAGE = `Set up ${BRAND.name} on an empty Supabase project.

  bun run setup [flags]

Flags (each one is asked for when it is missing and a terminal is attached):
  --project-ref=<ref>   the Supabase project's 20-letter ref
  --email=<email>       your email; the owner account you sign in with
  --workspace=<name>    the first workspace's name (default "My Workspace")
  --app-url=<url>       the deployed app's address, like https://tracker.example.com
  --yes                 never ask; fail on anything missing (for CI)
  --force               replace values in .env that differ from the project's
  --dry-run             print the plan; no network call, nothing written
  --help                show this

Environment:
  SUPABASE_ACCESS_TOKEN  personal access token (https://supabase.com/dashboard/account/tokens)
  SUPABASE_DB_PASSWORD   database password; unset, the CLI signs in with a temporary role

Safe to run again: each step reports "already done" when nothing needs to change.`;

export function parseSetupArgs(argv: string[]): SetupOptions & { help: boolean } {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      "project-ref": { type: "string" },
      email: { type: "string" },
      workspace: { type: "string" },
      "app-url": { type: "string" },
      yes: { type: "boolean", short: "y", default: false },
      force: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const text = (v: string | undefined) => v?.trim() || undefined;
  return {
    projectRef: text(values["project-ref"]),
    email: text(values.email),
    workspace: text(values.workspace),
    appUrl: text(values["app-url"]),
    yes: values.yes ?? false,
    force: values.force ?? false,
    dryRun: values["dry-run"] ?? false,
    help: values.help ?? false,
  };
}
