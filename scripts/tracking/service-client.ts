// The one service-role client for the tracking scripts. Every script that
// writes or reads as the service role builds it here. The URL comes from
// SUPABASE_URL and the key from SUPABASE_SERVICE_ROLE_KEY (bun loads `.env`);
// the key is never logged.

import { createClient, type SupabaseClientOptions } from "@supabase/supabase-js";

/** SUPABASE_URL; a script cannot run without it. */
export function supabaseUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env.SUPABASE_URL;
  if (!url) throw new Error("SUPABASE_URL is not set (see .env.example)");
  return url;
}

/** SUPABASE_SERVICE_ROLE_KEY; a script cannot run without it. */
export async function serviceRoleKey(
  env: Record<string, string | undefined> = process.env,
): Promise<string> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set (see .env.example)");
  return key;
}

/** The service-role client: no stored session, no token refresh. */
export function serviceClient(
  key: string,
  options: { url?: string; global?: SupabaseClientOptions<"public">["global"] } = {},
) {
  return createClient(options.url ?? supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(options.global ? { global: options.global } : {}),
  });
}
