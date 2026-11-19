// The few Supabase Management API calls the setup makes, and the pure merges
// behind them. Endpoints, fields and the bearer scheme follow
// https://supabase.com/docs/reference/api/introduction and the per-endpoint
// pages linked on each method. The token and every key stay inside this module's
// return values; nothing here prints.

export const MANAGEMENT_API = "https://api.supabase.com";
export const TOKEN_PAGE = "https://supabase.com/dashboard/account/tokens";
export const LOCAL_APP_URL = "http://localhost:8080";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Project {
  ref: string;
  name: string;
  region: string;
  status: string;
}

export interface ApiKey {
  name: string;
  api_key: string | null;
  type: "legacy" | "publishable" | "secret" | null;
  id?: string | null;
  secret_jwt_template?: Record<string, unknown> | null;
}

export interface PostgrestConfig {
  db_schema: string;
}

export interface AuthConfig {
  site_url: string | null;
  uri_allow_list: string | null;
  disable_signup: boolean | null;
}

export class ManagementApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Why a call failed, in words a first-time user can act on. */
function explain(status: number, what: string, detail: string): string {
  const tail = detail ? `: ${detail}` : "";
  if (status === 401)
    return `${what} was refused (401): the access token is wrong or expired. Create one at ${TOKEN_PAGE}${tail}`;
  if (status === 403)
    return `${what} was refused (403): the access token cannot manage this project${tail}`;
  if (status === 404) return `${what} found nothing (404): check the project ref${tail}`;
  if (status === 429) return `${what} hit the API rate limit (429); wait a minute and run again`;
  return `${what} failed (${status})${tail}`;
}

export class ManagementApi {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly base = MANAGEMENT_API,
  ) {}

  private async call<T>(method: "GET" | "PATCH", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = "";
      try {
        const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
        const msg = parsed.message ?? parsed.error;
        if (typeof msg === "string") detail = msg.slice(0, 300);
      } catch {}
      // The path never holds a secret; the query string is left out anyway.
      throw new ManagementApiError(
        explain(res.status, `${method} ${path.split("?")[0]}`, detail),
        res.status,
      );
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  /** https://supabase.com/docs/reference/api/v1-list-all-projects */
  async listProjects(): Promise<Project[]> {
    const rows = await this.call<Project[]>("GET", "/v1/projects");
    return rows.map(({ ref, name, region, status }) => ({ ref, name, region, status }));
  }

  /** https://supabase.com/docs/reference/api/v1-get-postgrest-service-config */
  getPostgrest(ref: string): Promise<PostgrestConfig> {
    return this.call("GET", `/v1/projects/${ref}/postgrest`);
  }

  /** https://supabase.com/docs/reference/api/v1-update-postgrest-service-config */
  async updatePostgrest(ref: string, patch: Partial<PostgrestConfig>): Promise<void> {
    await this.call("PATCH", `/v1/projects/${ref}/postgrest`, patch);
  }

  /** https://supabase.com/docs/reference/api/v1-get-auth-service-config */
  getAuthConfig(ref: string): Promise<AuthConfig> {
    return this.call("GET", `/v1/projects/${ref}/config/auth`);
  }

  /** https://supabase.com/docs/reference/api/v1-update-auth-service-config */
  async updateAuthConfig(ref: string, patch: Partial<AuthConfig>): Promise<void> {
    await this.call("PATCH", `/v1/projects/${ref}/config/auth`, patch);
  }

  /** https://supabase.com/docs/reference/api/v1-get-project-api-keys (reveal=true for the secret key) */
  getApiKeys(ref: string): Promise<ApiKey[]> {
    return this.call("GET", `/v1/projects/${ref}/api-keys?reveal=true`);
  }
}

/** A project ref is 20 lowercase letters. */
export function isProjectRef(value: string): boolean {
  return /^[a-z]{20}$/.test(value);
}

export function projectUrl(ref: string): string {
  return `https://${ref}.supabase.co`;
}

function csv(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The exposed-schema list with `required` added after what is there. The API
 * takes the whole list as one comma-separated string and replaces it, so the
 * existing schemas are always sent back.
 */
export function mergeSchemas(
  current: string | null | undefined,
  required: ReadonlyArray<string>,
): { value: string; changed: boolean } {
  const list = csv(current);
  const missing = required.filter((s) => !list.includes(s));
  return { value: [...list, ...missing].join(","), changed: missing.length > 0 };
}

function sameUrl(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

/** The redirect allow list (one comma-separated string) with `required` added. */
export function mergeRedirects(
  current: string | null | undefined,
  required: ReadonlyArray<string>,
): { value: string; changed: boolean } {
  const list = csv(current);
  const missing: string[] = [];
  for (const url of required)
    if (!list.some((u) => sameUrl(u, url)) && !missing.some((u) => sameUrl(u, url)))
      missing.push(url);
  return { value: [...list, ...missing].join(","), changed: missing.length > 0 };
}

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * The Site URL to keep: the app's public URL when one is given; otherwise a
 * public URL already set stays, and an empty or local one (a new project has
 * http://localhost:3000) becomes the local app.
 */
export function desiredSiteUrl(current: string | null | undefined, appUrl?: string): string {
  if (appUrl) return appUrl;
  if (current && !isLocalUrl(current)) return current;
  return LOCAL_APP_URL;
}

/** Validates and normalizes an app URL: http(s), no trailing slash, no path. */
export function normalizeAppUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`--app-url is not a URL: ${value}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`--app-url must start with https:// (got ${value})`);
  if (url.pathname !== "/" || url.search || url.hash)
    throw new Error(`--app-url takes the site's origin only, like https://tracker.example.com`);
  return url.origin;
}

/** The auth settings the app needs, as the smallest patch; null when all are in place. */
export function authPatch(current: AuthConfig, appUrl?: string): Partial<AuthConfig> | null {
  const patch: Partial<AuthConfig> = {};
  if (current.disable_signup !== true) patch.disable_signup = true;
  const site = desiredSiteUrl(current.site_url, appUrl);
  if (!current.site_url || !sameUrl(current.site_url, site)) patch.site_url = site;
  const wanted = [...(appUrl ? [`${appUrl}/auth`] : []), `${LOCAL_APP_URL}/auth`];
  const redirects = mergeRedirects(current.uri_allow_list, wanted);
  if (redirects.changed) patch.uri_allow_list = redirects.value;
  return Object.keys(patch).length ? patch : null;
}

function prefer(keys: ApiKey[], pick: (k: ApiKey) => boolean): ApiKey | undefined {
  const all = keys.filter(pick);
  return all.find((k) => k.name === "default") ?? all[0];
}

/**
 * The publishable key and the server key. New-style keys (publishable and
 * secret) win; a project that has only the legacy JWT keys gets anon and
 * service_role.
 */
export function pickApiKeys(keys: ApiKey[]): { publishable: string; secret: string } {
  const publishable =
    prefer(keys, (k) => k.type === "publishable") ??
    prefer(keys, (k) => k.type === "legacy" && (k.name === "anon" || k.id === "anon"));
  const secret =
    prefer(
      keys,
      (k) =>
        k.type === "secret" &&
        (k.secret_jwt_template?.role === undefined ||
          k.secret_jwt_template.role === "service_role"),
    ) ??
    prefer(
      keys,
      (k) => k.type === "legacy" && (k.name === "service_role" || k.id === "service_role"),
    );
  if (!publishable?.api_key) throw new Error("the project has no publishable (or anon) API key");
  if (!secret?.api_key)
    throw new Error(
      "the project's secret (or service_role) key was not returned; the access token needs permission to read secret keys",
    );
  return { publishable: publishable.api_key, secret: secret.api_key };
}
