// Shared handler for /api/v1/creators*: verifies the caller's Supabase session
// and workspace membership (?workspaceId=), then answers from tracking.* for
// that workspace only, as the tracking API does.

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { AuthError, authenticateAndScope, jsonError } from "@/lib/api-auth.server";
import { BadRequest } from "../api/scope";
import { createCreatorsApi, type CreatorsApi } from "./engine";
import { supabaseCreatorsSource } from "./supabase-source";

interface CreatorsRequest {
  api: CreatorsApi;
  query: URLSearchParams;
  params: Record<string, string>;
  body: unknown;
  userId: string;
}

export function creatorsHandler(run: (req: CreatorsRequest) => Promise<unknown>) {
  return async ({ request, params }: { request: Request; params?: Record<string, string> }) => {
    try {
      const url = new URL(request.url);
      const ctx = await authenticateAndScope(request, url.searchParams.get("workspaceId"));
      let body: unknown = null;
      if (request.method !== "GET") {
        // The roster is the workspace owner's to change.
        if (ctx.role !== "owner")
          throw new AuthError(403, "Only the workspace owner can change creators and payouts");
        try {
          body = await request.json();
        } catch {
          throw new BadRequest("the body must be JSON");
        }
      }
      const api = createCreatorsApi(
        // Tracking.* post-dates the generated Database types.
        supabaseCreatorsSource(supabaseAdmin as unknown as SupabaseClient, ctx.workspaceId),
      );
      const data = await run({
        api,
        query: url.searchParams,
        params: params ?? {},
        body,
        userId: ctx.userId,
      });
      return Response.json({ data });
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      if (!(e instanceof AuthError) && (status === 400 || status === 404 || status === 409))
        return Response.json({ error: { message: (e as Error).message } }, { status });
      return jsonError(e);
    }
  };
}
