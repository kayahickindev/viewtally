import { createFileRoute } from "@tanstack/react-router";
import { inviteMember, listTeam, teamHandler } from "@/lib/tracking/api/team.server";

export const Route = createFileRoute("/api/v1/team")({
  server: {
    handlers: {
      GET: teamHandler(({ client, admin, workspaceId, userId }) =>
        listTeam(client, admin, workspaceId, userId),
      ),
      // { email, role? }: an owner invites by email (Supabase auth invite). The
      // link lands on /auth, which takes a signed-in person to the workspace;
      // an invitee should land in the app, not on the site root.
      POST: teamHandler(({ client, admin, workspaceId, userId, body, origin }) =>
        inviteMember(client, admin, workspaceId, userId, body, `${origin}/auth`),
      ),
    },
  },
});
