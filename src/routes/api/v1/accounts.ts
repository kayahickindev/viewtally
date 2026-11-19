import { createFileRoute } from "@tanstack/react-router";
import { accountsWriteHandler, trackAccounts } from "@/lib/tracking/api/accounts-write.server";
import { sharedReadHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/accounts")({
  server: {
    handlers: {
      GET: sharedReadHandler("accounts"),
      // Track Accounts: { links: string[] } adds profile links for the collectors.
      POST: accountsWriteHandler(({ client, workspaceId, body }) =>
        trackAccounts(client, workspaceId, (body as { links?: unknown })?.links),
      ),
    },
  },
});
