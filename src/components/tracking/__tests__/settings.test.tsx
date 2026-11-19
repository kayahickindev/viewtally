import "./dom-shims";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Team } from "@/lib/tracking/api/team.types";

const fetchTeam = vi.fn<(id: string) => Promise<Team>>();
vi.mock("@/lib/tracking/api/team-client", () => ({
  ROLE_LABEL: { owner: "Admin", member: "Viewer" },
  fetchTeam: (id: string) => fetchTeam(id),
  inviteTeamMember: vi.fn(),
  changeTeamRole: vi.fn(),
  removeTeamMember: vi.fn(),
}));
const workspaceRow = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ single: () => workspaceRow() }) }) }),
  },
}));
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ active: { id: "w1", role: "owner" }, refresh: vi.fn() }),
}));

import { TeamPanel } from "../settings/TeamPanel";
import { GeneralPanel, zoneLabel } from "../settings/GeneralPanel";

const renderWith = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

const member = (userId: string, role: "owner" | "member") => ({
  userId,
  email: `${userId}@example.com`,
  role,
  status: "active" as const,
  joinedAt: "2026-10-01T00:00:00Z",
});

describe("Settings > Team", () => {
  beforeEach(() => {
    fetchTeam.mockReset();
  });

  it("never tells an admin they are not one while the team loads", () => {
    fetchTeam.mockReturnValue(new Promise(() => {}));
    renderWith(<TeamPanel workspaceId="w1" />);
    expect(screen.getByTestId("team-loading")).toBeInTheDocument();
    expect(screen.queryByText(/Only an admin/)).toBeNull();
    expect(screen.queryByText(/0 total members/)).toBeNull();
  });

  it("shows the error with Retry instead of an empty team", async () => {
    fetchTeam.mockRejectedValue(new Error("boom"));
    renderWith(<TeamPanel workspaceId="w1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the team: boom");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/Only an admin/)).toBeNull();
  });

  it("offers no demote or remove on the last admin's row", async () => {
    fetchTeam.mockResolvedValue({
      members: [member("kilo", "owner"), member("alfa", "member")],
      me: { userId: "kilo", canManage: true, canInvite: true },
    });
    renderWith(<TeamPanel workspaceId="w1" />);
    const rows = await screen.findAllByTestId("team-row");
    const own = rows.find((r) => r.textContent?.includes("kilo@example.com"))!;
    const other = rows.find((r) => r.textContent?.includes("alfa@example.com"))!;
    expect(within(own).queryByRole("button", { name: "Change Role" })).toBeNull();
    expect(within(other).getByRole("button", { name: "Change Role" })).toBeInTheDocument();
    expect(screen.getByTestId("seat-summary")).toHaveTextContent("2 total members");
  });

  it("keeps the actions when another admin remains", async () => {
    fetchTeam.mockResolvedValue({
      members: [member("kilo", "owner"), member("golf", "owner")],
      me: { userId: "kilo", canManage: true, canInvite: true },
    });
    renderWith(<TeamPanel workspaceId="w1" />);
    const rows = await screen.findAllByTestId("team-row");
    for (const r of rows)
      expect(within(r).getByRole("button", { name: "Remove User" })).toBeInTheDocument();
  });
});

describe("Settings > General", () => {
  it("is never a savable blank form when the read fails", async () => {
    workspaceRow.mockResolvedValue({ data: null, error: new Error("blocked") });
    renderWith(<GeneralPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't load the workspace settings: blocked",
    );
    expect(screen.queryByLabelText("Workspace Name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull();
  });

  it("names the workspace, as the rest of the app does, never an organization", async () => {
    workspaceRow.mockResolvedValue({ data: { name: "Lima", timezone: "UTC" }, error: null });
    renderWith(<GeneralPanel />);
    expect(await screen.findByLabelText("Workspace Name")).toHaveValue("Lima");
    expect(screen.getByText("Workspace Settings")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Workspace Timezone" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/organi[sz]ation/i);
  });

  it("shows placeholders, not empty fields, while loading", () => {
    workspaceRow.mockReturnValue(new Promise(() => {}));
    renderWith(<GeneralPanel />);
    expect(screen.getByTestId("general-loading")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull();
  });
});

describe("zoneLabel", () => {
  it("reads as a timezone select: offset, long name, zone", () => {
    const at = new Date("2026-10-30T12:00:00Z");
    expect(zoneLabel("UTC", at)).toBe("+00:00 Coordinated Universal Time (UTC)");
    expect(zoneLabel("America/New_York", at)).toBe(
      "-04:00 Eastern Daylight Time (America/New_York)",
    );
    expect(zoneLabel("Not/AZone", at)).toBe("Not/AZone");
  });
});
