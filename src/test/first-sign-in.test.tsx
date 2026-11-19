// First sign-in and the create-workspace path: a member of
// an existing workspace lands in it; a user with no workspace lands on
// /tracking/workspaces with the create dialog open; the dialog creates the
// workspace with the name through the store and lands on /tracking.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/lib/workspace";

const navigate = vi.hoisted(() => vi.fn());
const setActive = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn(async () => {}));
const ws = vi.hoisted(() => ({ workspaces: [] as Workspace[], activeId: null as string | null }));
const here = vi.hoisted(() => ({ pathname: "/tracking", searchStr: "" }));
const rpc = vi.hoisted(() => vi.fn());
const updates = vi.hoisted(() => [] as { table: string; values: unknown; id: string }[]);

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => navigate,
  // _app keeps the current page as the sign-in return path.
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: here }),
  Link: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc,
    from: (table: string) => ({
      update: (values: unknown) => ({
        eq: async (_col: string, id: string) => {
          updates.push({ table, values, id });
          return { error: null };
        },
      }),
    }),
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "kilo" }, loading: false }) }));
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({
    workspaces: ws.workspaces,
    active: ws.workspaces.find((w) => w.id === ws.activeId) ?? null,
    setActive,
    refresh,
    loading: false,
  }),
}));
vi.mock("@/components/AppShell", () => ({
  AppShell: () => <div>app shell</div>,
  FullPageLoader: () => <div>loading</div>,
}));

import { Route } from "@/routes/_app";
import { CreateWorkspaceDialog } from "@/components/tracking/CreateWorkspaceDialog";

const component = (route: unknown) =>
  (route as { options: { component: ComponentType } }).options.component;
const AppLayout = component(Route);

const ACME: Workspace = {
  id: "ws-first",
  name: "Northwind",
  role: "owner",
  onboardingCompletedAt: null,
  logoUrl: null,
};

beforeEach(() => {
  navigate.mockReset();
  setActive.mockReset();
  refresh.mockClear();
  rpc.mockReset();
  updates.length = 0;
  ws.workspaces = [];
  ws.activeId = null;
  here.pathname = "/tracking";
  here.searchStr = "";
});

describe("first sign-in", () => {
  it("lands a member of an existing workspace in it", () => {
    ws.workspaces = [ACME];
    ws.activeId = ACME.id;
    render(<AppLayout />);
    expect(screen.getByText("app shell")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sends a user with no workspace to the workspaces page with the create dialog", () => {
    render(<AppLayout />);
    expect(screen.getByText("loading")).toBeTruthy();
    expect(navigate).toHaveBeenCalledWith({
      to: "/tracking/workspaces",
      search: { create: true },
    });
  });

  it("renders the workspaces page for a user with no workspace instead of looping", () => {
    here.pathname = "/tracking/workspaces";
    here.searchStr = "?create=true";
    render(<AppLayout />);
    expect(screen.getByText("app shell")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("the create-workspace dialog", () => {
  it("creates the workspace with the name, marks it onboarded and lands on /tracking", async () => {
    rpc.mockResolvedValue({ data: "ws-new", error: null });
    const onOpenChange = vi.fn();
    render(<CreateWorkspaceDialog open onOpenChange={onOpenChange} />);
    const create = screen.getByRole("button", { name: "Create" });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Workspace name"), {
      target: { value: "  Acme  " },
    });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/tracking" }));
    expect(rpc).toHaveBeenCalledWith("create_workspace_with_owner", {
      p_workspace_name: "Acme",
      p_load_demo_data: false,
    });
    expect(updates).toEqual([
      {
        table: "workspaces",
        id: "ws-new",
        values: { onboarding_completed_at: expect.any(String) },
      },
    ]);
    expect(refresh).toHaveBeenCalled();
    expect(setActive).toHaveBeenCalledWith("ws-new");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("stays open and creates nothing when the insert fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "nope" } });
    const onOpenChange = vi.fn();
    render(<CreateWorkspaceDialog open onOpenChange={onOpenChange} />);
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "Acme" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Create" })).toBeEnabled());
    expect(updates).toEqual([]);
    expect(navigate).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
