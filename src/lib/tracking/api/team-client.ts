// Browser calls behind Settings: the team and the workspace's name and timezone.

import { apiGet } from "./client";
import { send } from "./accounts-client";
import type { Team, TeamRole } from "./team.types";

export type { TeamMember, TeamRole } from "./team.types";

export const fetchTeam = (workspaceId: string) => apiGet<Team>("team", workspaceId);

export const inviteTeamMember = (workspaceId: string, email: string, role: TeamRole) =>
  send<{ ok: true }>("POST", "team", workspaceId, { email, role });

export const changeTeamRole = (workspaceId: string, userId: string, role: TeamRole) =>
  send<{ userId: string; role: TeamRole }>(
    "PATCH",
    `team/${encodeURIComponent(userId)}`,
    workspaceId,
    { role },
  );

export const removeTeamMember = (workspaceId: string, userId: string) =>
  send<{ userId: string }>("DELETE", `team/${encodeURIComponent(userId)}`, workspaceId, undefined);

/** Admin and Viewer, with Member between them for people who track and organize. */
export const ROLE_LABEL: Record<TeamRole, string> = {
  owner: "Admin",
  member: "Member",
  viewer: "Viewer",
};
