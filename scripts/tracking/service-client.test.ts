// @vitest-environment node
// The one service-role client for the tracking scripts: URL and key from the
// environment, no session stored or refreshed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ created: [] as unknown[][] }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => {
    fake.created.push(args);
    return { fake: true };
  },
}));

const { serviceClient, serviceRoleKey, supabaseUrl } = await import("./service-client");

const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };

beforeEach(() => {
  fake.created = [];
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});
afterEach(() => {
  for (const [name, value] of [
    ["SUPABASE_URL", saved.url],
    ["SUPABASE_SERVICE_ROLE_KEY", saved.key],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

describe("supabaseUrl", () => {
  it("takes SUPABASE_URL and refuses to guess without it", () => {
    expect(supabaseUrl({ SUPABASE_URL: "http://127.0.0.1:54321" })).toBe("http://127.0.0.1:54321");
    expect(() => supabaseUrl({})).toThrow(/SUPABASE_URL/);
    expect(() => supabaseUrl({ SUPABASE_URL: "" })).toThrow(/SUPABASE_URL/);
    process.env.SUPABASE_URL = "http://127.0.0.1:9";
    expect(supabaseUrl()).toBe("http://127.0.0.1:9");
  });
});

describe("serviceClient", () => {
  it("builds the service-role client with no stored session and no token refresh", () => {
    process.env.SUPABASE_URL = "http://127.0.0.1:54321";
    serviceClient("k");
    expect(fake.created).toEqual([
      ["http://127.0.0.1:54321", "k", { auth: { persistSession: false, autoRefreshToken: false } }],
    ]);
  });

  it("passes an explicit url and global options through, keeping auth off", () => {
    const headers = { "x-tracking-run": "r1" };
    serviceClient("k", { url: "http://local", global: { headers } });
    expect(fake.created).toEqual([
      [
        "http://local",
        "k",
        { auth: { persistSession: false, autoRefreshToken: false }, global: { headers } },
      ],
    ]);
  });
});

describe("serviceRoleKey", () => {
  it("takes SUPABASE_SERVICE_ROLE_KEY and fails clearly without it", async () => {
    expect(await serviceRoleKey({ SUPABASE_SERVICE_ROLE_KEY: "from-env" })).toBe("from-env");
    await expect(serviceRoleKey({})).rejects.toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });
});
