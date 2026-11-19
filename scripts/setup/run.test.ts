// @vitest-environment node
// The whole `bun run setup` flow against a fake Management API, a fake
// Supabase CLI and an in-memory file system: what it changes, that a second
// run changes nothing, and that no secret ever reaches the output.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readEnv } from "./env-file";
import type { PrereqResult } from "./prereqs";
import { runSetup, supabaseCliEnv, type Prompter, type SetupDeps, type SetupOptions } from "./run";

const REF = "abcdefghijklmnopqrst";
const TOKEN = "sbp_0123456789abcdef_token";
const DB_PASSWORD = "db-password-very-secret";
const PUBLISHABLE = "sb_publishable_AAAAAAAAAAAAAAAA";
const SECRET = "sb_secret_BBBBBBBBBBBBBBBBBBBB";
const LEGACY_SERVICE = "eyJhbGciOiJIUzI1NiJ9.legacy-service-role.sig";
const JWT_SECRET = "jwt-secret-from-postgrest-config";
const example = readFileSync(join(__dirname, "../../.env.example"), "utf8");

interface FakeProject {
  status: string;
  postgrest: { db_schema: string; max_rows: number; jwt_secret: string };
  auth: { site_url: string; uri_allow_list: string; disable_signup: boolean };
  linkedRef: string | null;
  migrated: boolean;
  users: Map<string, string>;
  workspaces: Map<string, string>;
}

function fakeWorld(over: { status?: string[] } = {}) {
  const statuses = over.status ?? ["ACTIVE_HEALTHY"];
  let listCalls = 0;
  const project: FakeProject = {
    status: statuses[0],
    postgrest: { db_schema: "public,graphql_public", max_rows: 1000, jwt_secret: JWT_SECRET },
    auth: { site_url: "http://localhost:3000", uri_allow_list: "", disable_signup: false },
    linkedRef: null,
    migrated: false,
    users: new Map(),
    workspaces: new Map(),
  };
  const files = new Map<string, string>([[".env.example", example]]);
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const lines: string[] = [];
  let secretCount = 0;

  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path: u.pathname + u.search, body });
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    if (auth !== `Bearer ${TOKEN}`)
      return new Response('{"message":"Unauthorized"}', { status: 401 });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u.pathname === "/v1/projects") {
      project.status = statuses[Math.min(listCalls++, statuses.length - 1)];
      return json([
        { ref: REF, name: "tracker", region: "us-east-1", status: project.status, database: {} },
      ]);
    }
    const base = `/v1/projects/${REF}`;
    if (u.pathname === `${base}/postgrest`) {
      if (method === "PATCH") Object.assign(project.postgrest, body);
      return json(project.postgrest);
    }
    if (u.pathname === `${base}/config/auth`) {
      if (method === "PATCH") Object.assign(project.auth, body);
      return json(project.auth);
    }
    if (u.pathname === `${base}/api-keys`) {
      const reveal = u.searchParams.get("reveal") === "true";
      return json([
        { name: "anon", id: "anon", type: "legacy", api_key: "eyJ.anon.sig" },
        { name: "service_role", id: "service_role", type: "legacy", api_key: LEGACY_SERVICE },
        { name: "default", type: "publishable", api_key: PUBLISHABLE },
        {
          name: "default",
          type: "secret",
          api_key: reveal ? SECRET : null,
          secret_jwt_template: { role: "service_role" },
        },
      ]);
    }
    return new Response('{"message":"not found"}', { status: 404 });
  });

  const runSupabase = vi.fn(
    async (args: string[], env: Record<string, string>, onLine: (l: string) => void) => {
      if (env.SUPABASE_ACCESS_TOKEN !== TOKEN) return { code: 1, output: "" };
      // A chatty CLI: even if it echoed the token, the output must hide it.
      onLine(`Using access token ${env.SUPABASE_ACCESS_TOKEN}`);
      if (args[0] === "link") {
        project.linkedRef = args[2];
        files.set("supabase/.temp/project-ref", args[2]);
        onLine("Finished supabase link.");
        return { code: 0, output: "Finished supabase link." };
      }
      if (args[0] === "db" && args[1] === "push") {
        const output = project.migrated
          ? "Remote database is up to date."
          : "Applying migration 20260101000000_baseline.sql...\nFinished supabase db push.";
        project.migrated = true;
        for (const l of output.split("\n")) onLine(l);
        return { code: 0, output };
      }
      return { code: 1, output: "unknown command" };
    },
  );

  const bootstrap = vi.fn(
    async (input: { email: string; workspace: string; serviceKey: string }) => {
      if (input.serviceKey !== SECRET) throw new Error("wrong key");
      if (!project.users.has(input.email))
        project.users.set(input.email, `user-${project.users.size + 1}`);
      let id = [...project.workspaces].find(([, name]) => name === input.workspace)?.[0];
      if (!id) {
        id = `ws-${project.workspaces.size + 1}`;
        project.workspaces.set(id, input.workspace);
      }
      return { userId: project.users.get(input.email)!, workspaceId: id };
    },
  );

  const deps = (over: Partial<SetupDeps> = {}): SetupDeps => ({
    fetch,
    write: (line) => lines.push(line),
    prompt: null,
    env: { SUPABASE_ACCESS_TOKEN: TOKEN, SUPABASE_DB_PASSWORD: DB_PASSWORD },
    readFile: (p) => files.get(p) ?? null,
    writeFile: (p, t) => void files.set(p, t),
    runSupabase,
    prereqs: (): PrereqResult[] => [
      { name: "bun", ok: true, required: true, detail: "1.3.14" },
      { name: "supabase CLI", ok: true, required: true, detail: "/usr/bin/supabase" },
      { name: "yt-dlp", ok: false, required: false, detail: "not found: install it" },
    ],
    bootstrap: async (i) => bootstrap(i),
    findWorkspace: async ({ id, serviceKey }) => {
      if (serviceKey !== SECRET) throw new Error("wrong key");
      return project.workspaces.get(id) ?? null;
    },
    randomSecret: () => `generated-secret-${++secretCount}-${"f".repeat(40)}`,
    sleep: async () => {},
    now: () => 0,
    ...over,
  });

  return { project, files, requests, lines, fetch, runSupabase, bootstrap, deps };
}

const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  projectRef: REF,
  email: "Owner@Example.com",
  workspace: "Acme",
  yes: true,
  force: false,
  dryRun: false,
  ...over,
});

function expectNoSecrets(lines: string[]) {
  const all = lines.join("\n");
  for (const s of [
    TOKEN,
    DB_PASSWORD,
    PUBLISHABLE,
    SECRET,
    LEGACY_SERVICE,
    JWT_SECRET,
    "generated-secret-",
  ])
    expect(all).not.toContain(s);
}

describe("runSetup", () => {
  it("sets up a fresh project end to end and writes .env from .env.example", async () => {
    const w = fakeWorld();
    const code = await runSetup(opts({ appUrl: "https://app.example.com/" }), w.deps());
    expect(code, w.lines.join("\n")).toBe(0);

    expect(w.runSupabase.mock.calls.map((c) => c[0])).toEqual([
      ["link", "--project-ref", REF],
      ["db", "push", "--yes"],
    ]);
    expect(w.project.postgrest.db_schema).toBe("public,graphql_public,tracking");
    expect(w.project.auth).toEqual({
      site_url: "https://app.example.com",
      uri_allow_list: "https://app.example.com/auth,http://localhost:8080/auth",
      disable_signup: true,
    });
    expect(w.bootstrap).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `https://${REF}.supabase.co`,
        email: "Owner@Example.com",
        workspace: "Acme",
      }),
    );

    const env = readEnv(w.files.get(".env")!);
    expect(env.get("SUPABASE_URL")).toBe(`https://${REF}.supabase.co`);
    expect(env.get("VITE_SUPABASE_URL")).toBe(`https://${REF}.supabase.co`);
    expect(env.get("SUPABASE_PUBLISHABLE_KEY")).toBe(PUBLISHABLE);
    expect(env.get("VITE_SUPABASE_PUBLISHABLE_KEY")).toBe(PUBLISHABLE);
    expect(env.get("SUPABASE_SERVICE_ROLE_KEY")).toBe(SECRET);
    expect(env.get("CRON_SECRET")).toMatch(/^generated-secret-1-/);
    expect(env.get("TRACKING_WARM_SECRET")).toMatch(/^generated-secret-2-/);
    expect(env.get("APP_URL")).toBe("https://app.example.com");
    expect(env.get("PLATFORM_OPERATOR_USER_IDS")).toBe("user-1");
    expect(env.get("WORKSPACE_ID")).toBe("ws-1");
    // Every comment of .env.example survives.
    const comments = example.split("\n").filter((l) => l.startsWith("#"));
    const written = w.files.get(".env")!.split("\n");
    for (const c of comments) expect(written).toContain(c);

    expectNoSecrets(w.lines);
  });

  it("is idempotent: a second run reports already done and changes nothing", async () => {
    const w = fakeWorld();
    expect(await runSetup(opts(), w.deps())).toBe(0);
    const envAfterFirst = w.files.get(".env");
    const patchesAfterFirst = w.requests.filter((r) => r.method === "PATCH").length;
    w.lines.length = 0;

    // The second run gives no email or workspace: the saved WORKSPACE_ID is found.
    expect(await runSetup(opts({ email: undefined, workspace: undefined }), w.deps())).toBe(0);
    expect(w.files.get(".env")).toBe(envAfterFirst);
    expect(w.requests.filter((r) => r.method === "PATCH")).toHaveLength(patchesAfterFirst);
    expect(w.runSupabase.mock.calls.filter((c) => c[0][0] === "link")).toHaveLength(1);
    expect(w.bootstrap).toHaveBeenCalledTimes(1);
    const out = w.lines.join("\n");
    expect(out).toContain("already linked");
    expect(out).toContain("already done: the database has the migration");
    expect(out).toContain("already done: exposed schemas");
    expect(out).toContain("already done: sign-ups off");
    expect(out).toContain('already done: workspace "Acme" (ws-1)');
    expect(out).toContain("already set:");
    expectNoSecrets(w.lines);
  });

  it("running again with the same email and workspace reuses them", async () => {
    const w = fakeWorld();
    await runSetup(opts(), w.deps());
    const env = w.files.get(".env");
    await runSetup(opts(), w.deps());
    expect(w.files.get(".env")).toBe(env);
    expect(w.project.workspaces.size).toBe(1);
  });

  it("keeps values the user set in .env, warns by name, and replaces them with --force", async () => {
    const w = fakeWorld();
    w.files.set(
      ".env",
      "# my notes\nSUPABASE_URL=https://old.supabase.co\nCRON_SECRET=mine-123456\nCUSTOM=1\n",
    );
    expect(await runSetup(opts(), w.deps())).toBe(0);
    let env = w.files.get(".env")!;
    expect(
      env.startsWith(
        "# my notes\nSUPABASE_URL=https://old.supabase.co\nCRON_SECRET=mine-123456\nCUSTOM=1\n",
      ),
    ).toBe(true);
    expect(w.lines.join("\n")).toMatch(/WARN SUPABASE_URL already holds a different value/);
    expect(w.lines.join("\n")).not.toMatch(/WARN CRON_SECRET/);
    expectNoSecrets(w.lines);
    expect(w.lines.join("\n")).not.toContain("mine-123456");

    await runSetup(opts({ force: true }), w.deps());
    env = w.files.get(".env")!;
    expect(readEnv(env).get("SUPABASE_URL")).toBe(`https://${REF}.supabase.co`);
    expect(readEnv(env).get("CRON_SECRET")).toBe("mine-123456");
    expect(readEnv(env).get("CUSTOM")).toBe("1");
  });

  it("keeps a public site URL on a later run without --app-url, using APP_URL from .env", async () => {
    const w = fakeWorld();
    await runSetup(opts({ appUrl: "https://app.example.com" }), w.deps());
    await runSetup(opts(), w.deps());
    expect(w.project.auth.site_url).toBe("https://app.example.com");
  });

  it("waits for a project that is still starting", async () => {
    const w = fakeWorld({ status: ["COMING_UP", "COMING_UP", "ACTIVE_HEALTHY"] });
    const sleep = vi.fn(async () => {});
    expect(await runSetup(opts(), w.deps({ sleep }))).toBe(0);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("gives up on a project that never starts, with a deadline", async () => {
    const w = fakeWorld({ status: ["COMING_UP"] });
    let t = 0;
    const code = await runSetup(
      opts(),
      w.deps({ now: () => t, sleep: async (ms) => void (t += ms) }),
    );
    expect(code).toBe(1);
    expect(w.lines.join("\n")).toMatch(/still COMING_UP after 10 minutes/);
  });

  it("stops before any network call when a required tool is missing", async () => {
    const w = fakeWorld();
    const code = await runSetup(
      opts(),
      w.deps({
        prereqs: () => [
          { name: "supabase CLI", ok: false, required: true, detail: "not found: install it" },
        ],
      }),
    );
    expect(code).toBe(1);
    expect(w.fetch).not.toHaveBeenCalled();
    expect(w.lines.join("\n")).toContain("MISSING supabase CLI");
  });

  it("without a terminal, names what is missing instead of asking", async () => {
    const noToken = fakeWorld();
    expect(await runSetup(opts(), noToken.deps({ env: {} }))).toBe(1);
    expect(noToken.lines.join("\n")).toMatch(/set SUPABASE_ACCESS_TOKEN/);
    expect(noToken.fetch).not.toHaveBeenCalled();

    const noRef = fakeWorld();
    expect(await runSetup(opts({ projectRef: undefined }), noRef.deps())).toBe(1);
    expect(noRef.lines.join("\n")).toMatch(
      /pass --project-ref=<ref>; this account has abcdefghijklmnopqrst/,
    );

    const noEmail = fakeWorld();
    expect(await runSetup(opts({ email: undefined }), noEmail.deps())).toBe(1);
    expect(noEmail.lines.join("\n")).toMatch(/pass --email/);
  });

  it("asks for the token, project and owner in a terminal, hiding the token", async () => {
    const w = fakeWorld();
    const asked: string[] = [];
    const prompt: Prompter = {
      secret: async (q) => (asked.push(`secret:${q}`), q.startsWith("Access") ? TOKEN : ""),
      text: async (q, fallback) => {
        asked.push(`text:${q}`);
        if (q.startsWith("Which project")) return "1";
        if (q.startsWith("Your email")) return "me@example.com";
        return fallback ?? "";
      },
      confirm: async () => true,
    };
    const code = await runSetup(
      opts({ projectRef: undefined, email: undefined, workspace: undefined, yes: false }),
      w.deps({ prompt, env: {} }),
    );
    expect(code, w.lines.join("\n")).toBe(0);
    expect(asked.some((a) => a.startsWith("secret:Access token"))).toBe(true);
    expect(asked.some((a) => a.startsWith("secret:Database password"))).toBe(true);
    expect(w.project.workspaces.get("ws-1")).toBe("My Workspace");
    // No password given: the CLI gets no SUPABASE_DB_PASSWORD and signs in through the token.
    expect(w.runSupabase.mock.calls[0][1].SUPABASE_DB_PASSWORD).toBeUndefined();
    expectNoSecrets(w.lines);
  });

  it("stops without changing anything when the user declines", async () => {
    const w = fakeWorld();
    const prompt: Prompter = {
      secret: async () => "",
      text: async () => "",
      confirm: async () => false,
    };
    expect(await runSetup(opts({ yes: false }), w.deps({ prompt }))).toBe(1);
    expect(w.runSupabase).not.toHaveBeenCalled();
    expect(w.requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
  });

  it("hides the token in API errors", async () => {
    const w = fakeWorld();
    const code = await runSetup(
      opts(),
      w.deps({ env: { SUPABASE_ACCESS_TOKEN: "sbp_wrong_token_value" } }),
    );
    expect(code).toBe(1);
    const out = w.lines.join("\n");
    expect(out).toMatch(/access token is wrong or expired/);
    expect(out).not.toContain("sbp_wrong_token_value");
  });

  it("--dry-run prints the plan with no network call and no write", async () => {
    const w = fakeWorld();
    const writeFile = vi.fn();
    expect(await runSetup(opts({ dryRun: true }), w.deps({ writeFile }))).toBe(0);
    expect(w.fetch).not.toHaveBeenCalled();
    expect(w.runSupabase).not.toHaveBeenCalled();
    expect(w.bootstrap).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    const out = w.lines.join("\n");
    expect(out).toContain(`supabase link --project-ref ${REF}`);
    expect(out).toContain(`/v1/projects/${REF}/postgrest`);
    expect(out).toContain("create .env from .env.example");
    expectNoSecrets(w.lines);
  });
});

describe("supabaseCliEnv", () => {
  it("passes the token and password and drops the app's variables", () => {
    const env = supabaseCliEnv(
      {
        PATH: "/bin",
        SUPABASE_URL: "u",
        SUPABASE_SERVICE_ROLE_KEY: "k",
        SUPABASE_DB_PASSWORD: "old",
      },
      ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
      "tok",
      "",
    );
    expect(env).toEqual({ PATH: "/bin", SUPABASE_ACCESS_TOKEN: "tok" });
    expect(supabaseCliEnv({}, [], "tok", "pw")).toEqual({
      SUPABASE_ACCESS_TOKEN: "tok",
      SUPABASE_DB_PASSWORD: "pw",
    });
  });
});
