// Bearer header for the dashboard's own /api/* routes, which verify the
// caller's Supabase session server-side.
import { supabase } from "@/integrations/supabase/client";

export async function authHeader(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}
