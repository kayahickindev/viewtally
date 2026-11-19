// The signed-in person's role in the active workspace, from their membership
// row. The server refuses a viewer's writes; this lets the UI
// hide those controls instead of offering ones that can only fail.

import type { TeamRole } from "@/lib/tracking/api/team.types";
import { useWorkspace } from "@/lib/workspace";

interface WorkspaceRole {
  role: TeamRole | null;
  /** Admin: also the team, the creator roster and the workspace settings. */
  isOwner: boolean;
  /** Owner or member: tracks, organizes collections and runs automations. */
  canWrite: boolean;
  isViewer: boolean;
}

export function roleAccess(role: TeamRole | null | undefined): WorkspaceRole {
  const r = role ?? null;
  return {
    role: r,
    isOwner: r === "owner",
    canWrite: r === "owner" || r === "member",
    isViewer: r === "viewer",
  };
}

export function useWorkspaceRole(): WorkspaceRole {
  return roleAccess(useWorkspace().active?.role);
}
