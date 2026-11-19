import { createFileRoute } from "@tanstack/react-router";
import { changeRole, removeMember, teamHandler } from "@/lib/tracking/api/team.server";

export const Route = createFileRoute("/api/v1/team/$userId")({
  server: {
    handlers: {
      // { role: "owner" | "member" }
      PATCH: teamHandler(({ client, workspaceId, userId, body, params }) =>
        changeRole(client, workspaceId, userId, params.userId, body),
      ),
      DELETE: teamHandler(({ client, workspaceId, userId, params }) =>
        removeMember(client, workspaceId, userId, params.userId),
      ),
    },
  },
});
