// The setup flow behind `bun run setup`. Every outside effect (HTTP, the
// Supabase CLI, files, prompts, the bootstrap) comes in through SetupDeps, so
// the whole flow runs in tests with fakes. Each step checks what is already in
// place first and reports "already done" when there is nothing to change.

import { mergeEnv, readEnv, type EnvReportLine, type EnvUpdate } from "./env-file";
import {
  LOCAL_APP_URL,
  ManagementApi,
  TOKEN_PAGE,
  authPatch,
  isProjectRef,
  mergeSchemas,
  normalizeAppUrl,
  pickApiKeys,
  projectUrl,
  type FetchLike,
  type Project,
} from "./management-api";
import { Output } from "./output";
import type { PrereqResult } from "./prereqs";

export interface SetupOptions {
  projectRef?: string;
  email?: string;
  workspace?: string;
  appUrl?: string;
  /** Answer yes to every confirmation and never prompt (CI). */
  yes: boolean;
  /** Replace values in .env that differ from the project's. */
  force: boolean;
  /** Print the plan; no network call, no file written. */
  dryRun: boolean;
}

export interface Prompter {
  text(question: string, fallback?: string): Promise<string>;
  /** Hidden input. */
  secret(question: string): Promise<string>;
  confirm(question: string, fallback: boolean): Promise<boolean>;
}

export interface SetupDeps {
  fetch: FetchLike;
  write: (line: string) => void;
  /** null when the setup must not ask anything (no terminal, or --yes). */
  prompt: Prompter | null;
  env: Record<string, string | undefined>;
  /** Reads a file relative to the repository root; null when it does not exist. */
  readFile: (path: string) => string | null;
  /** Writes a file relative to the repository root (owner-only when new). */
  writeFile: (path: string, text: string) => void;
  /** Runs the Supabase CLI and resolves with its exit code and output; each output line goes to onLine. */
  runSupabase: (
    args: string[],
    env: Record<string, string>,
    onLine: (line: string) => void,
  ) => Promise<{ code: number; output: string }>;
  prereqs: () => PrereqResult[];
  bootstrap: (input: {
    url: string;
    serviceKey: string;
    email: string;
    workspace: string;
  }) => Promise<{ userId: string; workspaceId: string }>;
  /** The workspace's name, or null when no workspace has this id. */
  findWorkspace: (input: { url: string; serviceKey: string; id: string }) => Promise<string | null>;
  randomSecret: () => string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** The schemas the app reads through the Data API. */
export const REQUIRED_SCHEMAS = ["public", "tracking"];
export const DEFAULT_WORKSPACE = "My Workspace";
const ENV_FILE = ".env";
const ENV_EXAMPLE = ".env.example";
const LINKED_REF_FILE = "supabase/.temp/project-ref";
const PROJECT_WAIT_MS = 10 * 60_000;
const PROJECT_POLL_MS = 10_000;
const STARTING = new Set(["COMING_UP", "RESTORING", "UPGRADING", "RESTARTING", "RESIZING"]);

/** .env names whose values are never printed. */
const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD/;

class SetupError extends Error {}

/**
 * The environment for the Supabase CLI: the access token and database password
 * it reads, without the app's own variables that bun loaded from .env.
 */
export function supabaseCliEnv(
  env: Record<string, string | undefined>,
  appNames: Iterable<string>,
  token: string,
  dbPassword: string,
): Record<string, string> {
  const drop = new Set(appNames);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !drop.has(k)) out[k] = v;
  out.SUPABASE_ACCESS_TOKEN = token;
  if (dbPassword) out.SUPABASE_DB_PASSWORD = dbPassword;
  else delete out.SUPABASE_DB_PASSWORD;
  return out;
}

function describeEnvReport(out: Output, report: EnvReportLine[]): void {
  const by = (action: EnvReportLine["action"]) =>
    report.filter((r) => r.action === action).map((r) => r.name);
  const set = [...by("set"), ...by("replaced")];
  if (set.length) out.info(`wrote ${set.join(", ")}`);
  if (by("unchanged").length) out.info(`already set: ${by("unchanged").join(", ")}`);
  for (const name of by("kept"))
    out.warn(`${name} already holds a different value; kept it (pass --force to replace it)`);
}

export async function runSetup(opts: SetupOptions, deps: SetupDeps): Promise<number> {
  const out = new Output(deps.write);
  try {
    if (opts.dryRun) {
      dryRun(opts, deps, out);
      return 0;
    }
    await setup(opts, deps, out);
    return 0;
  } catch (e) {
    out.line();
    out.line(`Setup stopped: ${e instanceof Error ? e.message : String(e)}`);
    if (!(e instanceof SetupError)) out.line("Fix the cause and run `bun run setup` again.");
    return 1;
  }
}

function printPrereqs(out: Output, results: PrereqResult[]): void {
  for (const r of results) {
    if (r.ok) out.info(`${r.name}: ${r.detail}`);
    else if (r.required) out.line(`    MISSING ${r.name}: ${r.detail}`);
    else out.warn(`${r.name}: ${r.detail}`);
  }
}

function appUrlFrom(opts: SetupOptions, envText: string | null): string | undefined {
  if (opts.appUrl) return normalizeAppUrl(opts.appUrl);
  const saved = envText ? readEnv(envText).get("APP_URL") : undefined;
  if (!saved) return undefined;
  try {
    return normalizeAppUrl(saved);
  } catch {
    return undefined;
  }
}

function dryRun(opts: SetupOptions, deps: SetupDeps, out: Output): void {
  out.line("Dry run: no network call is made and no file is written.");
  out.step("Prerequisites");
  printPrereqs(out, deps.prereqs());
  const ref = opts.projectRef ?? "<project ref>";
  const envText = deps.readFile(ENV_FILE);
  const appUrl = appUrlFrom(opts, envText);
  out.step("Plan");
  const plan = [
    deps.env.SUPABASE_ACCESS_TOKEN
      ? "Use the access token in SUPABASE_ACCESS_TOKEN."
      : `Ask for a Supabase access token (create one at ${TOKEN_PAGE}).`,
    opts.projectRef
      ? `Use project ${ref} (GET /v1/projects checks it exists and is running).`
      : "List your projects (GET /v1/projects) and ask which one to use.",
    `Run \`supabase link --project-ref ${ref}\`, then \`supabase db push --yes\` (applies supabase/migrations). ${
      deps.env.SUPABASE_DB_PASSWORD
        ? "The database password comes from SUPABASE_DB_PASSWORD."
        : "Without SUPABASE_DB_PASSWORD the CLI signs in with a temporary role through the access token."
    }`,
    `Data API: GET /v1/projects/${ref}/postgrest, then PATCH db_schema to add ${REQUIRED_SCHEMAS.join(", ")} after the schemas already exposed.`,
    `Auth: GET /v1/projects/${ref}/config/auth, then PATCH disable_signup=true, site_url=${
      appUrl ?? `${LOCAL_APP_URL} (unless a public URL is already set)`
    } and add ${[...(appUrl ? [`${appUrl}/auth`] : []), `${LOCAL_APP_URL}/auth`].join(", ")} to uri_allow_list.`,
    `Keys: GET /v1/projects/${ref}/api-keys?reveal=true, then ${
      envText === null ? "create .env from .env.example" : "update .env"
    } with SUPABASE_URL, VITE_SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, VITE_SUPABASE_PUBLISHABLE_KEY and SUPABASE_SERVICE_ROLE_KEY${
      appUrl ? ", APP_URL" : ""
    }, and generate CRON_SECRET and TRACKING_WARM_SECRET when empty. Values already set are kept${
      opts.force ? " (--force replaces them)" : ""
    }.`,
    `Bootstrap (scripts/bootstrap.ts): create or reuse ${opts.email ?? "<your email>"} as a confirmed user and owner of "${
      opts.workspace ?? DEFAULT_WORKSPACE
    }", then write PLATFORM_OPERATOR_USER_IDS and WORKSPACE_ID to .env.`,
  ];
  plan.forEach((p, i) => out.info(`${i + 1}. ${p}`));
}

async function askOrFail(
  deps: SetupDeps,
  missing: string,
  ask: (p: Prompter) => Promise<string>,
): Promise<string> {
  if (!deps.prompt) throw new SetupError(missing);
  const answer = (await ask(deps.prompt)).trim();
  if (!answer) throw new SetupError(missing);
  return answer;
}

async function chooseProject(
  opts: SetupOptions,
  deps: SetupDeps,
  out: Output,
  projects: Project[],
): Promise<Project> {
  if (opts.projectRef) {
    const found = projects.find((p) => p.ref === opts.projectRef);
    if (!found)
      throw new SetupError(
        `this access token's account has no project ${opts.projectRef}. Check the ref (Project Settings > General) or the token.`,
      );
    return found;
  }
  if (!projects.length)
    throw new SetupError(
      "this account has no Supabase project yet. Create one at https://supabase.com/dashboard/new and run again.",
    );
  if (!deps.prompt)
    throw new SetupError(
      `pass --project-ref=<ref>; this account has ${projects.map((p) => p.ref).join(", ")}`,
    );
  projects.forEach((p, i) => out.info(`${i + 1}) ${p.name}  ${p.ref}  ${p.region}  ${p.status}`));
  const answer = (await deps.prompt.text("Which project? Number or ref", "1")).trim();
  const byNumber = projects[Number.parseInt(answer, 10) - 1];
  const chosen = /^\d+$/.test(answer) ? byNumber : projects.find((p) => p.ref === answer);
  if (!chosen) throw new SetupError(`no project matches "${answer}"`);
  return chosen;
}

async function waitUntilRunning(
  api: ManagementApi,
  deps: SetupDeps,
  out: Output,
  project: Project,
): Promise<void> {
  const deadline = deps.now() + PROJECT_WAIT_MS;
  let current = project;
  while (STARTING.has(current.status)) {
    if (deps.now() >= deadline)
      throw new SetupError(
        `project ${project.ref} is still ${current.status} after 10 minutes. Run again once the dashboard shows it running.`,
      );
    out.info(`project is ${current.status}; waiting for it to start`);
    await deps.sleep(PROJECT_POLL_MS);
    const again = (await api.listProjects()).find((p) => p.ref === project.ref);
    if (!again) throw new SetupError(`project ${project.ref} disappeared`);
    current = again;
  }
  if (current.status === "ACTIVE_UNHEALTHY")
    out.warn("the dashboard reports this project unhealthy; continuing");
  else if (current.status !== "ACTIVE_HEALTHY")
    throw new SetupError(
      `project ${project.ref} is ${current.status}. Restore or start it in the dashboard and run again.`,
    );
}

async function setup(opts: SetupOptions, deps: SetupDeps, out: Output): Promise<void> {
  out.step("Prerequisites");
  const prereqs = deps.prereqs();
  printPrereqs(out, prereqs);
  if (prereqs.some((r) => r.required && !r.ok))
    throw new SetupError("install what is missing above, then run `bun run setup` again.");

  out.step("Supabase access token");
  let token = deps.env.SUPABASE_ACCESS_TOKEN?.trim() ?? "";
  if (token) out.info("using SUPABASE_ACCESS_TOKEN");
  else {
    out.info(`Create a personal access token at ${TOKEN_PAGE} and paste it here.`);
    token = await askOrFail(
      deps,
      `set SUPABASE_ACCESS_TOKEN to a personal access token from ${TOKEN_PAGE}`,
      (p) => p.secret("Access token (hidden): "),
    );
  }
  out.secret(token);
  const api = new ManagementApi(token, deps.fetch);

  out.step("Project");
  if (opts.projectRef && !isProjectRef(opts.projectRef))
    throw new SetupError(`--project-ref takes the 20-letter ref, got "${opts.projectRef}"`);
  const project = await chooseProject(opts, deps, out, await api.listProjects());
  const ref = project.ref;
  out.info(`${project.name} (${ref})`);
  await waitUntilRunning(api, deps, out, project);
  if (deps.prompt) {
    const go = await deps.prompt.confirm(
      `Set up ${project.name}? This applies the database migration, exposes the tracking schema, turns off public sign-ups and sets the sign-in URLs.`,
      true,
    );
    if (!go) throw new SetupError("nothing changed.");
  }

  out.step("Database");
  let password = deps.env.SUPABASE_DB_PASSWORD ?? "";
  if (password) out.info("using SUPABASE_DB_PASSWORD");
  else if (deps.prompt) {
    password = await deps.prompt.secret(
      "Database password (hidden; press Enter to skip and let the CLI sign in with a temporary role): ",
    );
  }
  out.secret(password);
  const example = deps.readFile(ENV_EXAMPLE) ?? "";
  const cliEnv = supabaseCliEnv(deps.env, readEnv(example).keys(), token, password);
  const echo = (line: string) => out.info(`| ${line}`);
  if (deps.readFile(LINKED_REF_FILE)?.trim() === ref) out.info(`already linked to ${ref}`);
  else {
    const link = await deps.runSupabase(["link", "--project-ref", ref], cliEnv, echo);
    if (link.code !== 0)
      throw new SetupError(
        `\`supabase link\` failed (exit ${link.code}). If it asked for the database password, set SUPABASE_DB_PASSWORD (Project Settings > Database) and run again.`,
      );
    out.info(`linked to ${ref}`);
  }
  const push = await deps.runSupabase(["db", "push", "--yes"], cliEnv, echo);
  if (push.code !== 0)
    throw new SetupError(
      `\`supabase db push\` failed (exit ${push.code}). If the password was refused, set SUPABASE_DB_PASSWORD (Project Settings > Database) and run again.`,
    );
  out.info(
    /up to date/i.test(push.output)
      ? "already done: the database has the migration"
      : "applied the migration",
  );

  out.step("Data API");
  const rest = await api.getPostgrest(ref);
  const schemas = mergeSchemas(rest.db_schema, REQUIRED_SCHEMAS);
  if (schemas.changed) {
    await api.updatePostgrest(ref, { db_schema: schemas.value });
    out.info(`exposed schemas are now ${schemas.value}`);
  } else out.info(`already done: exposed schemas are ${schemas.value}`);

  out.step("Auth");
  const envBefore = deps.readFile(ENV_FILE);
  const appUrl = appUrlFrom(opts, envBefore);
  const auth = await api.getAuthConfig(ref);
  const patch = authPatch(auth, appUrl);
  if (patch) {
    await api.updateAuthConfig(ref, patch);
    if (patch.disable_signup) out.info("turned off public sign-ups (accounts are invite-only)");
    if (patch.site_url) out.info(`site URL is now ${patch.site_url}`);
    if (patch.uri_allow_list) out.info(`redirect URLs are now ${patch.uri_allow_list}`);
  } else out.info("already done: sign-ups off, site URL and redirect URLs in place");
  if (!appUrl)
    out.info(
      "no public app URL yet; after you deploy, run `bun run setup --app-url=https://<your app>`",
    );

  out.step(".env");
  const keys = pickApiKeys(await api.getApiKeys(ref));
  out.secret(keys.publishable);
  out.secret(keys.secret);
  const url = projectUrl(ref);
  const cron = deps.randomSecret();
  const warm = deps.randomSecret();
  out.secret(cron);
  out.secret(warm);
  const updates: Array<[string, EnvUpdate]> = [
    ["VITE_SUPABASE_URL", { kind: "value", value: url }],
    ["VITE_SUPABASE_PUBLISHABLE_KEY", { kind: "value", value: keys.publishable }],
    ["SUPABASE_URL", { kind: "value", value: url }],
    ["SUPABASE_PUBLISHABLE_KEY", { kind: "value", value: keys.publishable }],
    ["SUPABASE_SERVICE_ROLE_KEY", { kind: "value", value: keys.secret }],
    ["CRON_SECRET", { kind: "fill", value: cron }],
    ["TRACKING_WARM_SECRET", { kind: "fill", value: warm }],
    ...(appUrl ? [["APP_URL", { kind: "value", value: appUrl }] as [string, EnvUpdate]] : []),
  ];
  if (envBefore === null) out.info(".env did not exist; starting from .env.example");
  let envText = envBefore ?? example;
  for (const [name, v] of readEnv(envText)) if (SECRET_NAME.test(name)) out.secret(v);
  const merged = mergeEnv(envText, updates, { force: opts.force });
  if (merged.text !== envBefore) deps.writeFile(ENV_FILE, merged.text);
  envText = merged.text;
  describeEnvReport(out, merged.report);

  out.step("Owner and workspace");
  const current = readEnv(envText);
  const savedWorkspace = current.get("WORKSPACE_ID");
  let ownerEmail = opts.email;
  let done = false;
  if (
    !opts.email &&
    !opts.workspace &&
    savedWorkspace &&
    current.get("PLATFORM_OPERATOR_USER_IDS")
  ) {
    const name = await deps
      .findWorkspace({ url, serviceKey: keys.secret, id: savedWorkspace })
      .catch(() => null);
    if (name) {
      out.info(`already done: workspace "${name}" (${savedWorkspace})`);
      done = true;
    }
  }
  if (!done) {
    const email =
      opts.email ??
      (await askOrFail(deps, "pass --email=<your email> for the owner account", (p) =>
        p.text("Your email (you sign in with it): "),
      ));
    const workspace =
      opts.workspace ??
      (deps.prompt
        ? (await deps.prompt.text("Workspace name", DEFAULT_WORKSPACE)).trim() || DEFAULT_WORKSPACE
        : DEFAULT_WORKSPACE);
    ownerEmail = email;
    const ids = await deps.bootstrap({ url, serviceKey: keys.secret, email, workspace });
    const owner = mergeEnv(
      envText,
      [
        ["PLATFORM_OPERATOR_USER_IDS", { kind: "list-add", value: ids.userId }],
        ["WORKSPACE_ID", { kind: "value", value: ids.workspaceId }],
      ],
      { force: opts.force },
    );
    if (owner.text !== envText) deps.writeFile(ENV_FILE, owner.text);
    describeEnvReport(out, owner.report);
  }

  const prereqWarnings = prereqs.filter((r) => !r.ok && !r.required);
  out.step("Next steps");
  out.info(
    `bun run dev   then open ${LOCAL_APP_URL} and sign in with ${ownerEmail ?? "your email"}`,
  );
  if (prereqWarnings.length)
    out.info("install yt-dlp as shown under Prerequisites before collecting TikTok");
  out.info("bun scripts/tracking/collect.ts --dry-run   shows what one collect would read");
  out.info("bun scripts/tracking/collect.ts             reads once (TikTok is free)");
  out.info(
    'Deploy: use the "Deploy with Vercel" button in README.md and paste the Web app values from .env.',
  );
  if (!appUrl)
    out.info("Then run `bun run setup --app-url=https://<your app>` so sign-in links reach it.");
}
