// Shapes of /api/v1/team, shared by the server and the Settings page.

/** owner is Admin; viewer reads and writes nothing; member writes all but the team, roster and settings. */
export type TeamRole = "owner" | "member" | "viewer";

export interface TeamMember {
  userId: string;
  email: string;
  role: TeamRole;
  /** "invited" until the person first signs in. */
  status: "active" | "invited";
  joinedAt: string;
}

export interface Team {
  members: TeamMember[];
  /** The caller's own user id and whether they may change roles or remove, and invite (operator workspaces only). */
  me: { userId: string; canManage: boolean; canInvite: boolean };
}
