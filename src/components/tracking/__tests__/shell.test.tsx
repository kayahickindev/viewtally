import "./dom-shims";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const path = vi.hoisted(() => ({ current: "/tracking" }));
const navigate = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn(async () => {}));
// The user's auth metadata.
const meta = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    children: ReactNode;
  }) => {
    let href = to;
    for (const [k, v] of Object.entries(params ?? {}))
      href = href.replace(`$${k}`, encodeURIComponent(v));
    if (search) href += `?${new URLSearchParams(search)}`;
    return (
      <a href={href} {...(rest as object)}>
        {children}
      </a>
    );
  },
  Outlet: () => <div>page</div>,
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: path.current } }),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: { id: "u1", email: "member@example.com", user_metadata: meta.current },
    signOut,
  }),
}));
// The server's copy of the metadata matches the session's here.
vi.mock("@/integrations/supabase/client", async (orig) => {
  const real = await orig<typeof import("@/integrations/supabase/client")>();
  return {
    supabase: new Proxy(real.supabase, {
      get: (t, k) =>
        k === "auth"
          ? {
              ...t.auth,
              getUser: async () => ({
                data: { user: { user_metadata: meta.current } },
                error: null,
              }),
            }
          : Reflect.get(t, k),
    }),
  };
});
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));
// The DM pages show only in the operator view (the user-facing pages are gone).
vi.mock("@/lib/tracking/shell-data", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking/shell-data")>()),
  useCollections: () => ({
    isLoading: false,
    isError: false,
    data: [
      { id: "c1", name: "Lima", createdAt: "2026-10-01T00:00:00Z" },
      { id: "c2", name: "Bravo", createdAt: "2026-10-05T00:00:00Z" },
      { id: "c3", name: "Lima/Sub", createdAt: "2026-10-03T00:00:00Z" },
    ],
  }),
  useMemberCount: () => ({ data: 3 }),
  // One group first, and a second to prove the list is not fixed.
  useCreatorGroups: () => ({
    isError: false,
    data: [
      { id: "g1", name: "Northwind Creators" },
      { id: "g2", name: "A very long creator group name that truncates" },
    ],
  }),
}));
vi.mock("@/lib/tracking/payouts/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking/payouts/client")>()),
  useCreatorsOverview: () => ({ data: undefined }),
}));
vi.mock("@/lib/tracking/api/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking/api/client")>()),
  // /api/v1/freshness as the route shapes it: the meter sums the platforms.
  useFreshness: () => ({
    isError: false,
    data: {
      now: new Date().toISOString(),
      cadence: "TikTok: every 3 h to day 7, then every 12 h",
      platforms: [
        {
          platform: "instagram",
          accounts: 13,
          videos: 1810,
          staleVideos: 4,
          lastRefreshedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        },
        {
          platform: "tiktok",
          accounts: 12,
          videos: 1813,
          staleVideos: 0,
          lastRefreshedAt: new Date(Date.now() - 17 * 60_000).toISOString(),
        },
        { platform: "facebook", accounts: 1, videos: 193, staleVideos: 127, lastRefreshedAt: null },
      ],
      accounts: [],
      singles: { videos: 0, staleVideos: 0, lastRefreshedAt: null },
      runs: [],
    },
  }),
}));
const ACME = {
  id: "w1",
  name: "Northwind",
  role: "member" as const,
  onboardingCompletedAt: null,
  logoUrl: null,
};
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ workspaces: [ACME], active: ACME, setActive: vi.fn(), loading: false }),
}));

import { SidebarProvider, readSidebarCookie, SIDEBAR_COOKIE_NAME } from "@/components/ui/sidebar";
import { AppSidebar, COLLECTION_MENU, GROUP_MENU, isActivePath, TRACKING_NAV } from "../AppSidebar";
import { AppShell } from "@/components/AppShell";
import { arrangeCollections } from "@/lib/tracking/shell-data";

const withQuery = (ui: ReactNode) => (
  <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>
);

function renderSidebar(role: "owner" | "member" | "viewer" = "member") {
  const ws = { ...ACME, role };
  return render(
    withQuery(
      <SidebarProvider defaultOpen>
        <AppSidebar
          workspaces={[ws]}
          active={ws}
          setActive={vi.fn()}
          startNewWorkspace={vi.fn()}
          onInvite={vi.fn()}
        />
      </SidebarProvider>,
    ),
  );
}

beforeEach(() => {
  path.current = "/tracking";
  meta.current = {};
  navigate.mockReset();
  document.cookie = `${SIDEBAR_COOKIE_NAME}=; max-age=0; path=/`;
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
});

describe("sidebar shell", () => {
  it("is 224 px wide with a 48 px rail", () => {
    const { container } = renderSidebar();
    const wrapper = container.querySelector<HTMLElement>(".group\\/sidebar-wrapper")!;
    expect(wrapper.style.getPropertyValue("--sidebar-width")).toBe("14rem");
    expect(wrapper.style.getPropertyValue("--sidebar-width-icon")).toBe("3rem");
  });

  it("lists Overview, All Videos and All Accounts with the active pill", () => {
    path.current = "/tracking/videos";
    renderSidebar();
    expect(TRACKING_NAV.map((n) => n.label)).toEqual(["Overview", "All Videos", "All Accounts"]);
    const videos = screen.getByRole("link", { name: "All Videos" });
    expect(videos).toHaveAttribute("href", "/tracking/videos");
    expect(videos).toHaveAttribute("data-active", "true");
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("data-active", "false");
  });

  it("matches active paths without letting Overview swallow its children", () => {
    expect(isActivePath("/tracking", "/tracking")).toBe(true);
    expect(isActivePath("/tracking/videos", "/tracking")).toBe(false);
    expect(isActivePath("/tracking/collections/Lima", "/tracking/collections")).toBe(true);
  });

  it("opens the workspace switcher with the workspace list, members and the two actions", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Switch workspace" }));
    const menu = screen.getByTestId("org-switcher-menu");
    expect(menu).toHaveTextContent("Workspaces");
    expect(menu).toHaveTextContent("1 total");
    expect(menu).toHaveTextContent("Northwind");
    expect(menu).toHaveTextContent("3 members");
    expect(menu).toHaveTextContent("Active");
    expect(within(menu).getByText("View all workspaces")).toBeInTheDocument();
    expect(within(menu).getByText("Create workspace")).toBeInTheDocument();
  });

  it("expands Collections with search, sort, folder rows and each row's menu", () => {
    renderSidebar();
    expect(screen.getByRole("link", { name: "New collection" })).toHaveAttribute(
      "href",
      "/tracking/collections",
    );
    fireEvent.click(screen.getByRole("button", { name: "Collections" }));
    expect(screen.getByPlaceholderText("Search Collections")).toBeInTheDocument();
    const names = screen
      .getAllByRole("link")
      .map((a) => a.textContent)
      .filter((t) => ["Bravo", "Lima", "Lima/Sub"].includes(t!));
    expect(names).toEqual(["Bravo", "Lima", "Lima/Sub"]);
    expect(screen.getByRole("link", { name: "Lima/Sub" })).toHaveAttribute(
      "href",
      "/tracking/collections/Lima%2FSub",
    );
    fireEvent.change(screen.getByPlaceholderText("Search Collections"), {
      target: { value: "bra" },
    });
    expect(screen.queryByRole("link", { name: "Lima" })).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Bravo actions" }), {
      button: 0,
      ctrlKey: false,
    });
    for (const item of COLLECTION_MENU)
      expect(screen.getByRole("menuitem", { name: item })).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Rename",
      "Delete Collection",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(screen.getByTestId("rename-dialog")).toHaveTextContent("Edit Collection Name");
  });

  it("offers the four collection sorts", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Collections" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Sort collections" }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getAllByRole("menuitemradio").map((m) => m.textContent)).toEqual([
      "Name (A to Z)",
      "Name (Z to A)",
      "Created (newest first)",
      "Created (oldest first)",
    ]);
  });

  it("shows Creator Groups with its New badge, search and All Creators", () => {
    renderSidebar();
    const trigger = screen.getByRole("button", { name: /Creator Groups/ });
    expect(trigger).toHaveTextContent("New");
    fireEvent.click(trigger);
    expect(screen.getByPlaceholderText("Try a creator name...")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All Creators" })).toHaveAttribute(
      "href",
      "/tracking/creators/all-creators",
    );
  });

  it("lists every creator group under All Creators, by id, with the selected pill", () => {
    path.current = "/tracking/creators/g1";
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: /Creator Groups/ }));
    const tree = screen.getByTestId("creator-groups-tree");
    expect(
      within(tree)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual([
      "All Creators",
      "Northwind Creators",
      "A very long creator group name that truncates",
    ]);
    const group = screen.getByRole("link", { name: "Northwind Creators" });
    expect(group).toHaveAttribute("href", "/tracking/creators/g1");
    expect(group).toHaveAttribute("data-active", "true");
    expect(group).toHaveAttribute("aria-current", "page");
    expect(group.querySelector(".lucide-folder")).not.toBeNull();
    expect(group.querySelector(".truncate")).toHaveTextContent("Northwind Creators");
    expect(screen.getByRole("link", { name: "All Creators" })).toHaveAttribute(
      "data-active",
      "false",
    );
    expect(
      screen.getByRole("link", { name: "A very long creator group name that truncates" }),
    ).toHaveAttribute("data-active", "false");
    // The search narrows the group rows; All Creators stays.
    fireEvent.change(screen.getByPlaceholderText("Try a creator name..."), {
      target: { value: "long" },
    });
    expect(screen.queryByRole("link", { name: "Northwind Creators" })).toBeNull();
    expect(screen.getByRole("link", { name: "All Creators" })).toBeInTheDocument();
  });

  it.each([
    ["owner", ["Add Creator", "Download ledger CSV"]],
    ["member", ["Download ledger CSV"]],
    ["viewer", ["Download ledger CSV"]],
  ] as const)("gives the program's row a menu of existing actions, as %s", (role, items) => {
    renderSidebar(role);
    fireEvent.click(screen.getByRole("button", { name: /Creator Groups/ }));
    expect(GROUP_MENU).toEqual(["Add Creator", "Download ledger CSV"]);
    // Only the program (oldest group) has actions; no Rename or Delete exists for groups.
    expect(
      screen.queryByRole("button", {
        name: "A very long creator group name that truncates actions",
      }),
    ).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Northwind Creators actions" }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(items);
  });

  it("shows the tracked-videos count from /api/v1/freshness, linking to Settings", () => {
    renderSidebar();
    const meter = screen.getByTestId("storage-meter");
    expect(meter).toHaveTextContent("3,816");
    expect(meter).toHaveTextContent("Tracked Videos");
    expect(meter).toHaveTextContent("97% on schedule");
    expect(meter).toHaveAttribute(
      "title",
      "Updated 17 minutes ago. 131 behind schedule. TikTok: every 3 h to day 7, then every 12 h",
    );
    expect(meter).toHaveAttribute("href", "/tracking/settings");
    // No plan limit, so the bar is the share refreshed on schedule.
    expect(within(meter).getByRole("meter")).toHaveAttribute("aria-valuenow", "97");
  });

  it("opens the gear menu with Account, the email, Settings and Sign Out", () => {
    renderSidebar();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu" }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByText("Account")).toBeInTheDocument();
    expect(screen.getByText("member@example.com")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Settings" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    expect(navigate).toHaveBeenCalledWith({ to: "/tracking/settings" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign Out" }));
    expect(signOut).toHaveBeenCalled();
  });

  it("toggles on Cmd+B and keeps the state in the sidebar:state cookie", () => {
    const { container } = renderSidebar();
    const state = () =>
      container.querySelector("[data-state][data-side]")!.getAttribute("data-state");
    expect(state()).toBe("expanded");
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(state()).toBe("collapsed");
    expect(document.cookie).toContain("sidebar:state=false");
    expect(readSidebarCookie(true)).toBe(false);
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(readSidebarCookie(false)).toBe(true);
  });
});

describe("AppShell", () => {
  it("starts collapsed when the cookie says so", () => {
    document.cookie = `${SIDEBAR_COOKIE_NAME}=false; path=/`;
    const { container } = render(withQuery(<AppShell />));
    expect(container.querySelector("[data-state][data-side]")).toHaveAttribute(
      "data-state",
      "collapsed",
    );
    expect(screen.getByText("page")).toBeInTheDocument();
  });

  it("gives phone width a visible Sheet trigger with the full menu", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    render(withQuery(<AppShell />));
    const trigger = screen.getByRole("button", { name: "Open navigation" });
    expect(trigger).toBeVisible();
    fireEvent.click(trigger);
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("link", { name: "All Videos" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("link", { name: "Launch" })).toBeNull();
  });

  it("has only the tracker's pages and no DM section", () => {
    render(withQuery(<AppShell />));
    for (const label of ["Automations", "Contacts", "Inbox", "DM stats"])
      expect(screen.queryByRole("link", { name: label })).toBeNull();
    // Settings stays reachable from the gear.
    expect(screen.getByRole("button", { name: "Account menu" })).toBeInTheDocument();
  });
});

describe("collection ordering", () => {
  const rows = [
    { id: "a", name: "Lima", createdAt: "2026-10-01" },
    { id: "b", name: "Bravo", createdAt: "2026-10-05" },
    { id: "c", name: "Tango", createdAt: "2026-10-03" },
  ];
  it("sorts four ways, searches, and keeps pinned rows on top", () => {
    expect(arrangeCollections(rows, "name-asc").map((r) => r.name)).toEqual([
      "Bravo",
      "Lima",
      "Tango",
    ]);
    expect(arrangeCollections(rows, "name-desc").map((r) => r.name)).toEqual([
      "Tango",
      "Lima",
      "Bravo",
    ]);
    expect(arrangeCollections(rows, "created-desc").map((r) => r.name)).toEqual([
      "Bravo",
      "Tango",
      "Lima",
    ]);
    expect(arrangeCollections(rows, "created-asc").map((r) => r.name)).toEqual([
      "Lima",
      "Tango",
      "Bravo",
    ]);
    expect(arrangeCollections(rows, "name-asc", "o").map((r) => r.name)).toEqual([
      "Bravo",
      "Tango",
    ]);
    expect(arrangeCollections(rows, "name-asc", "", ["c"]).map((r) => r.name)).toEqual([
      "Tango",
      "Bravo",
      "Lima",
    ]);
  });
});
