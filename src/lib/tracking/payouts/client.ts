// Browser client for /api/v1/creators. Reads go through react-query;
// roster writes post JSON and refresh every creators query.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authHeader } from "@/lib/auth-headers";
import { ApiError, apiGet, apiUrl } from "../api/client";
import type { CreatorsOverview } from "./types";

const KEY = ["tracking-api", "creators"] as const;

export async function apiPost<T>(path: string, workspaceId: string, body: unknown): Promise<T> {
  const res = await fetch(apiUrl(path, workspaceId), {
    method: "POST",
    headers: { ...(await authHeader()), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string };
  } | null;
  if (!res.ok)
    throw new ApiError(json?.error?.message ?? `${path} answered ${res.status}`, res.status);
  return json!.data as T;
}

export function useCreatorsOverview(workspaceId: string | undefined, week: string) {
  return useQuery({
    queryKey: [...KEY, "overview", workspaceId, week],
    enabled: !!workspaceId,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
    queryFn: () => apiGet<CreatorsOverview>("creators", workspaceId!, { week }),
  });
}

/** Adds a creator to the program (id null) or edits one: name, accounts, off-board. */
export function useSaveCreator(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (i: {
      id: string | null;
      name: string;
      accountIds: string[];
      offboard?: boolean;
    }) =>
      apiPost<{ id: string }>(i.id ? `creators/${i.id}` : "creators", workspaceId!, {
        name: i.name,
        accountIds: i.accountIds,
        offboard: i.offboard,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}
