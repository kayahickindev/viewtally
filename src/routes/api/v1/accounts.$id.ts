import { createFileRoute } from "@tanstack/react-router";
import { accountsWriteHandler, updateAccount } from "@/lib/tracking/api/accounts-write.server";
import { sharedReadHandler } from "@/lib/tracking/api/http.server";

export const Route = createFileRoute("/api/v1/accounts/$id")({
  server: {
    handlers: {
      GET: sharedReadHandler("accounts/$id"),
      // { status: "archived" }: Stop Tracking Account.
      PATCH: accountsWriteHandler(({ client, workspaceId, body, params }) =>
        updateAccount(client, workspaceId, params.id, body),
      ),
    },
  },
});
