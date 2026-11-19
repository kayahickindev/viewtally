// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  ManagementApi,
  authPatch,
  desiredSiteUrl,
  isProjectRef,
  mergeRedirects,
  mergeSchemas,
  normalizeAppUrl,
  pickApiKeys,
  type ApiKey,
} from "./management-api";

const TOKEN = "sbp_test_token_0123456789";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("mergeSchemas", () => {
  it("adds tracking after the exposed schemas and keeps their order", () => {
    expect(mergeSchemas("public,graphql_public", ["public", "tracking"])).toEqual({
      value: "public,graphql_public,tracking",
      changed: true,
    });
  });
  it("reports no change when everything is exposed, whatever the spacing", () => {
    expect(mergeSchemas("public, graphql_public, tracking", ["public", "tracking"])).toEqual({
      value: "public,graphql_public,tracking",
      changed: false,
    });
  });
  it("fills an empty or missing list", () => {
    expect(mergeSchemas("", ["public", "tracking"]).value).toBe("public,tracking");
    expect(mergeSchemas(null, ["public", "tracking"]).value).toBe("public,tracking");
  });
});

describe("mergeRedirects", () => {
  it("keeps what is there and adds the missing URLs once", () => {
    expect(
      mergeRedirects("https://other.example.com/cb", [
        "https://app.example.com/auth",
        "http://localhost:8080/auth",
        "http://localhost:8080/auth",
      ]),
    ).toEqual({
      value: "https://other.example.com/cb,https://app.example.com/auth,http://localhost:8080/auth",
      changed: true,
    });
  });
  it("treats a trailing slash as the same URL", () => {
    expect(mergeRedirects("http://localhost:8080/auth/", ["http://localhost:8080/auth"])).toEqual({
      value: "http://localhost:8080/auth/",
      changed: false,
    });
  });
});

describe("site URL and auth patch", () => {
  it("replaces a new project's localhost:3000 default with the local app", () => {
    expect(desiredSiteUrl("http://localhost:3000")).toBe("http://localhost:8080");
    expect(desiredSiteUrl(null)).toBe("http://localhost:8080");
  });
  it("keeps a public site URL already set when no app URL is given", () => {
    expect(desiredSiteUrl("https://app.example.com")).toBe("https://app.example.com");
    expect(desiredSiteUrl("https://app.example.com", "https://new.example.com")).toBe(
      "https://new.example.com",
    );
  });
  it("builds the smallest patch, and null when everything is in place", () => {
    const fresh = {
      site_url: "http://localhost:3000",
      uri_allow_list: "",
      disable_signup: false,
    };
    expect(authPatch(fresh, "https://app.example.com")).toEqual({
      disable_signup: true,
      site_url: "https://app.example.com",
      uri_allow_list: "https://app.example.com/auth,http://localhost:8080/auth",
    });
    expect(
      authPatch({
        site_url: "https://app.example.com",
        uri_allow_list: "https://app.example.com/auth,http://localhost:8080/auth",
        disable_signup: true,
      }),
    ).toBeNull();
    expect(
      authPatch(
        {
          site_url: "https://app.example.com",
          uri_allow_list: "http://localhost:8080/auth",
          disable_signup: true,
        },
        "https://app.example.com",
      ),
    ).toEqual({ uri_allow_list: "http://localhost:8080/auth,https://app.example.com/auth" });
  });
  it("normalizes the app URL to its origin and refuses anything else", () => {
    expect(normalizeAppUrl("https://app.example.com/")).toBe("https://app.example.com");
    expect(() => normalizeAppUrl("app.example.com")).toThrow(/not a URL/);
    expect(() => normalizeAppUrl("ftp://app.example.com")).toThrow(/https/);
    expect(() => normalizeAppUrl("https://app.example.com/auth")).toThrow(/origin/);
  });
  it("recognizes project refs", () => {
    expect(isProjectRef("abcdefghijklmnopqrst")).toBe(true);
    expect(isProjectRef("abc")).toBe(false);
    expect(isProjectRef("ABCDEFGHIJKLMNOPQRST")).toBe(false);
  });
});

describe("pickApiKeys", () => {
  const legacy: ApiKey[] = [
    { name: "anon", id: "anon", type: "legacy", api_key: "legacy-anon" },
    { name: "service_role", id: "service_role", type: "legacy", api_key: "legacy-service" },
  ];
  const modern: ApiKey[] = [
    { name: "default", type: "publishable", api_key: "sb_publishable_x" },
    {
      name: "default",
      type: "secret",
      api_key: "sb_secret_x",
      secret_jwt_template: { role: "service_role" },
    },
  ];
  it("prefers the publishable and secret keys", () => {
    expect(pickApiKeys([...legacy, ...modern])).toEqual({
      publishable: "sb_publishable_x",
      secret: "sb_secret_x",
    });
  });
  it("falls back to the legacy anon and service_role keys", () => {
    expect(pickApiKeys(legacy)).toEqual({ publishable: "legacy-anon", secret: "legacy-service" });
  });
  it("fails clearly when the secret key was not revealed", () => {
    expect(() =>
      pickApiKeys([modern[0], { ...modern[1], api_key: null }, { ...legacy[1], api_key: null }]),
    ).toThrow(/permission to read secret keys/);
  });
});

describe("ManagementApi", () => {
  it("sends the token as a bearer header to the documented paths", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200, { db_schema: "public" }),
    );
    const api = new ManagementApi(TOKEN, fetch);
    await api.getPostgrest("abcdefghijklmnopqrst");
    await api.updatePostgrest("abcdefghijklmnopqrst", { db_schema: "public,tracking" });
    await api.getAuthConfig("abcdefghijklmnopqrst");
    await api.updateAuthConfig("abcdefghijklmnopqrst", { disable_signup: true });
    await api.getApiKeys("abcdefghijklmnopqrst");
    const calls = fetch.mock.calls.map(([url, init]) => [init?.method, url, init?.body]);
    expect(calls).toEqual([
      ["GET", "https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/postgrest", undefined],
      [
        "PATCH",
        "https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/postgrest",
        '{"db_schema":"public,tracking"}',
      ],
      ["GET", "https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/config/auth", undefined],
      [
        "PATCH",
        "https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/config/auth",
        '{"disable_signup":true}',
      ],
      [
        "GET",
        "https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/api-keys?reveal=true",
        undefined,
      ],
    ]);
    for (const [, init] of fetch.mock.calls)
      expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("turns errors into plain advice without the token or the query string", async () => {
    const api = new ManagementApi(TOKEN, async () =>
      jsonResponse(401, { message: "Unauthorized" }),
    );
    const err = await api.getApiKeys("abcdefghijklmnopqrst").catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/access token is wrong or expired/);
    expect((err as Error).message).toMatch(/dashboard\/account\/tokens/);
    expect((err as Error).message).not.toContain(TOKEN);
    expect((err as Error).message).not.toContain("reveal");
  });

  it("keeps only the project fields it needs", async () => {
    const api = new ManagementApi(TOKEN, async () =>
      jsonResponse(200, [
        {
          ref: "abcdefghijklmnopqrst",
          name: "tracker",
          region: "us-east-1",
          status: "ACTIVE_HEALTHY",
          database: { host: "db.abcdefghijklmnopqrst.supabase.co" },
        },
      ]),
    );
    expect(await api.listProjects()).toEqual([
      {
        ref: "abcdefghijklmnopqrst",
        name: "tracker",
        region: "us-east-1",
        status: "ACTIVE_HEALTHY",
      },
    ]);
  });
});
