// A viewer sees the tracking pages read-only. Each page renders
// once as a viewer (no write control) and once as an owner (every one).
import "./dom-shims";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { configure } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AccountRow, VideoRow } from "@/lib/tracking/api/types";
import type { TeamRole } from "@/lib/tracking/api/team.types";

// Whole pages render slowly in jsdom while the full suite runs in parallel.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const role = vi.hoisted(() => ({ current: "viewer" as TeamRole }));
const routeParams = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const routeSearch = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children: ReactNode }) => {
    const { params: _p, search: _s, ...props } = rest as Record<string, unknown>;
    return (
      <a href={to} {...(props as object)}>
        {children}
      </a>
    );
  },
  useNavigate: () => vi.fn(),
  useRouter: () => ({ history: { back: vi.fn() } }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: "/tracking", search: {}, searchStr: "" } }),
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => routeParams.current,
    useSearch: () => routeSearch.current,
    useNavigate: () => vi.fn(),
  }),
  redirect: vi.fn(),
}));

const workspace = () => ({
  id: "w1",
  name: "Northwind",
  role: role.current,
  onboardingCompletedAt: null,
  logoUrl: null,
});
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({
    workspaces: [workspace()],
    active: workspace(),
    setActive: vi.fn(),
    loading: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { email: "alfa@example.com" }, signOut: vi.fn() }),
}));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));

const COLLECTION = { id: "c1", name: "Lima", createdAt: "2026-10-01T00:00:00Z" };
vi.mock("@/lib/tracking/shell-data", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking/shell-data")>()),
  useCollections: () => ({ isLoading: false, isError: false, data: [COLLECTION] }),
  useMemberCount: () => ({ data: 3 }),
}));

const VIDEO = {
  id: "v1",
  platform: "instagram",
  url: "https://www.instagram.com/reel/CReel100013/",
  caption: "a reel",
  account: { id: "a1", username: "limacreator" },
  uploadDay: "2026-09-07",
  firstSeenAt: "2026-09-07T20:00:00Z",
  lastRefreshedAt: "2026-10-29T10:00:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  views: 806_515,
  viewsIgOnly: 806_515,
  likes: 40_000,
  comments: 300,
  shares: null,
  saves: null,
  engagement: 40_300,
  engagementRate: 5,
  metricsFrom: null,
  metricsTo: null,
  outlierMultiplier: 3,
  viralLabel: "2x above usual",
  increase: { "1d": 0, "7d": 0, "14d": 0, "30d": 0 },
  day30: 827_731,
  thumbnailUrl: null,
  collectionIds: [],
} as unknown as VideoRow;

const ACCOUNT = {
  id: "a1",
  platform: "instagram",
  username: "limacreator",
  url: "https://www.instagram.com/limacreator/",
  trackingWindow: null,
  videosTracked: 1,
  videosOnPlatform: 1,
  views: 806_515,
  likes: 40_000,
  comments: 300,
  shares: null,
  saves: null,
  engagement: 40_300,
  engagementRate: 5,
  avgViewsPerVideo: 806_515,
  posting: { from: "2026-10-01", to: "2026-10-30", cells: [], total: 1, perDay: 0 },
  meanViews: 806_515,
  medianViews: 806_515,
  mostViewed: 806_515,
  percentOutperform10x: 0,
  percentOutperform25x: 0,
  viralVideos: 0,
  followers: 1000,
  following: 10,
  followersChange: null,
  lastRefreshedAt: "2026-10-29T10:00:00Z",
  paused: false,
  firstTrackedAt: "2026-09-07T20:00:00Z",
  firstVideoDay: "2026-09-07",
  lastVideoDay: "2026-09-07",
  pendingFirstRefresh: false,
  flags: { removed: false, private: false, empty: false },
} as unknown as AccountRow;

const videoRows = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock("@/lib/tracking/api/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking/api/client")>()),
  fetchVideos: async () => ({ rows: videoRows.current, total: videoRows.current.length }),
  fetchAccounts: async () => [],
  useFreshness: () => ({ data: undefined, isError: false }),
}));
const accountRows = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock("@/lib/tracking/api/accounts-client", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking/api/accounts-client")>()),
  fetchAccountRows: async () => accountRows.current,
}));

const creatorsView = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/tracking/payouts/client", async (orig) => ({
  ...(await orig<object>()),
  useCreatorsOverview: () => ({ data: creatorsView.current, isError: false }),
}));

import { AllVideos } from "../videos/AllVideos";
import { AllAccounts } from "../accounts/AllAccounts";
import { AppSidebar } from "../AppSidebar";
import { CreatorsPage } from "../creators/CreatorsPage";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Route as CollectionRoute } from "@/routes/_app/tracking/collections/$name";
import { Route as NewCollectionRoute } from "@/routes/_app/tracking/collections/index";

const AS = ["viewer", "owner"] as const;

function renderPage(ui: ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TooltipProvider>
        <SidebarProvider defaultOpen>{ui}</SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** Opens a Radix dropdown the way a mouse does in jsdom. */
function openMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
}

const menuItems = () => screen.queryAllByRole("menuitem").map((m) => m.textContent?.trim());

beforeEach(() => {
  localStorage.clear();
  videoRows.current = [VIDEO];
  accountRows.current = [ACCOUNT];
  routeParams.current = {};
  routeSearch.current = {};
});

describe.each(AS)("All Videos as %s", (as) => {
  beforeEach(() => {
    role.current = as;
  });
  const write = as === "owner";

  it(write ? "offers Track Videos and Add to Collections" : "offers no write control", async () => {
    renderPage(<AllVideos workspaceId="w1" search={{}} navigate={vi.fn()} />);
    await screen.findByText("limacreator");
    expect(!!screen.queryByTestId("track-videos")).toBe(write);
    // Export stays for everyone.
    expect(screen.getByRole("button", { name: /Advanced/ })).toBeInTheDocument();

    openMenu(screen.getAllByRole("button", { name: /actions/i })[0]);
    expect(menuItems()).toEqual(write ? ["Add to Collections", "Copy Link"] : ["Copy Link"]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    fireEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[0]);
    expect(!!screen.queryByRole("button", { name: /Add to Collections/ })).toBe(write);
    expect(screen.getByRole("button", { name: /Export CSV/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Copy Links/ })).toBeInTheDocument();
  });

  it(write ? "offers Track on the empty list" : "offers no Track on the empty list", async () => {
    videoRows.current = [];
    renderPage(<AllVideos workspaceId="w1" search={{}} navigate={vi.fn()} />);
    await screen.findByText(/No videos/i);
    expect(!!screen.queryByRole("button", { name: /^Track$/ })).toBe(write);
  });
});

describe.each(AS)("All Accounts as %s", (as) => {
  beforeEach(() => {
    role.current = as;
  });
  const write = as === "owner";

  it(write ? "offers Track, Add and Stop Tracking" : "offers no write control", async () => {
    renderPage(<AllAccounts workspaceId="w1" search={{}} navigate={vi.fn()} />);
    await screen.findByText("limacreator");
    expect(!!screen.queryByTestId("track-accounts")).toBe(write);
    expect(screen.getByRole("button", { name: /Advanced/ })).toBeInTheDocument();

    openMenu(screen.getByRole("button", { name: "Actions for limacreator" }));
    expect(menuItems()).toEqual(
      write ? ["Add to Collections", "Copy Link", "Stop Tracking Account"] : ["Copy Link"],
    );
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    fireEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[0]);
    expect(screen.getByRole("button", { name: "Copy Links" })).toBeInTheDocument();
    expect(!!screen.queryByRole("button", { name: "Add to Collections" })).toBe(write);
    expect(!!screen.queryByRole("button", { name: "Stop Tracking" })).toBe(write);
    // Each bulk action carries its icon, as on All Videos.
    for (const b of within(screen.getByRole("toolbar", { name: "Selected rows" }))
      .getAllByRole("button")
      .filter((b) => b.textContent))
      expect(b.querySelector("svg")).not.toBeNull();
  });

  it(write ? "offers Track on the empty list" : "offers no Track on the empty list", async () => {
    accountRows.current = [];
    renderPage(<AllAccounts workspaceId="w1" search={{}} navigate={vi.fn()} />);
    await screen.findByText("No accounts yet.");
    expect(
      screen.getByText("Track an account to begin. It shows up here once you do."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset Filters" })).toBeNull();
    expect(!!screen.queryByRole("button", { name: /^Track$/ })).toBe(write);
  });

  it("a filtered empty list says Nothing matches about accounts, and the count keeps the total", async () => {
    // No collector reads X, so the X toggle alone matches nothing.
    renderPage(<AllAccounts workspaceId="w1" search={{ platforms: "x" }} navigate={vi.fn()} />);
    await screen.findByText("Nothing matches.");
    expect(
      screen.getByText(
        "No account fits these filters. Loosen or reset them, or track something new to fill the list.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset Filters" })).toBeTruthy();
    expect(await screen.findByText("1 Tracked Accounts")).toBeTruthy();
    expect(screen.queryByText("0 Tracked Accounts")).toBeNull();
  });
});

describe.each(AS)("a collection as %s", (as) => {
  beforeEach(() => {
    role.current = as;
    routeParams.current = { name: "Lima" };
  });
  const write = as === "owner";
  const Page = CollectionRoute.options.component as () => ReactNode;

  it(write ? "offers Settings and Track & Add" : "offers neither Settings nor Track", async () => {
    routeSearch.current = { tab: "collections_videos" };
    renderPage(<Page />);
    await screen.findByText("limacreator");
    expect(screen.getByRole("navigation", { name: "Collection tabs" })).toBeInTheDocument();
    expect(!!screen.queryByRole("button", { name: "Settings" })).toBe(write);
    expect(!!screen.queryByRole("button", { name: /Track & Add/ })).toBe(write);
  });

  it(write ? "offers Track & Add on Accounts" : "offers no Track on Accounts", async () => {
    routeSearch.current = { tab: "collections_accounts" };
    renderPage(<Page />);
    await screen.findByText("limacreator");
    expect(!!screen.queryByRole("button", { name: /Track & Add/ })).toBe(write);
  });

  it("an empty collection's Videos tab asks for content, not for a filter reset", async () => {
    videoRows.current = [];
    routeSearch.current = { tab: "collections_videos" };
    renderPage(<Page />);
    await screen.findByText("No videos yet.");
    expect(
      screen.getByText("Add accounts or videos to this collection. They show up here once you do."),
    ).toBeTruthy();
    expect(screen.queryByText("Nothing matches.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset Filters" })).toBeNull();
    expect(!!screen.queryByRole("button", { name: "Add Content" })).toBe(write);
  });

  it("an empty collection's Accounts tab asks for content too", async () => {
    accountRows.current = [];
    routeSearch.current = { tab: "collections_accounts" };
    renderPage(<Page />);
    await screen.findByText("No accounts yet.");
    expect(
      screen.getByText("Add accounts to this collection. They show up here once you do."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset Filters" })).toBeNull();
    expect(!!screen.queryByRole("button", { name: "Add Content" })).toBe(write);
  });
});

describe.each(AS)("New Collection as %s", (as) => {
  beforeEach(() => {
    role.current = as;
  });
  const write = as === "owner";
  const Page = NewCollectionRoute.options.component as () => ReactNode;

  it(write ? "shows the form" : "says why instead of a form", () => {
    renderPage(<Page />);
    expect(!!screen.queryByTestId("create-collection")).toBe(write);
    expect(!!screen.queryByRole("textbox", { name: "Collection name" })).toBe(write);
    expect(!!screen.queryByTestId("collection-viewer-note")).toBe(!write);
  });
});

describe.each(AS)("the sidebar as %s", (as) => {
  beforeEach(() => {
    role.current = as;
  });
  const write = as === "owner";

  function renderSidebar() {
    return renderPage(
      <AppSidebar
        workspaces={[workspace()]}
        active={workspace()}
        setActive={vi.fn()}
        startNewWorkspace={vi.fn()}
        onInvite={vi.fn()}
      />,
    );
  }

  it(write ? "offers New collection, Rename and Delete" : "offers no collection writes", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Collections" }));
    expect(within(screen.getByTestId("collections-tree")).getByText("Lima")).toBeInTheDocument();
    expect(!!screen.queryByRole("link", { name: "New collection" })).toBe(write);
    expect(!!screen.queryByRole("link", { name: "New creator group" })).toBe(write);
    expect(!!screen.queryByRole("button", { name: "Lima actions" })).toBe(write);
  });

  it(write ? "offers Invite teammate" : "offers no Invite teammate", () => {
    renderSidebar();
    openMenu(screen.getByRole("button", { name: "Account menu" }));
    expect(menuItems().includes("Invite teammate")).toBe(write);
    expect(menuItems()).toContain("Settings");
  });

  it("labels the role as the Team page does", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Switch workspace" }));
    expect(
      within(screen.getByTestId("org-switcher-menu")).getByText(write ? "Admin" : "Viewer"),
    ).toBeInTheDocument();
  });
});

const MONTH = {
  month: "2026-10",
  start: "2026-10-01",
  end: "2026-10-31",
  name: "October 2026",
  range: "Oct 1 - Oct 31",
  paysOn: "2026-12-01",
  week: "2026-W40",
  current: true,
  bonusCents: 2000,
  posts: 2,
  earningPosts: 1,
  openWindows: 0,
  lastWindowEnd: "2026-11-30",
  unconfirmed: 0,
};
const CREATORS_VIEW = {
  today: "2026-10-31",
  program: {
    id: "g1",
    name: "Northwind Creators",
    currency: "USD",
    postedOnOrAfter: "2026-08-01",
    bonusWindowDays: 30,
    milestones: [{ views: 10_000, cents: 1000 }],
  },
  months: [MONTH],
  selected: MONTH,
  rows: [
    {
      creator: {
        id: "lima",
        name: "Lima",
        groupId: "g1",
        offboardedAt: null,
        accounts: [{ id: "a1", platform: "instagram", handle: "limacreator" }],
      },
      active: true,
      posts: 2,
      earningPosts: 1,
      views: 108_776,
      bonusCents: 2000,
      openWindows: 0,
      unconfirmed: 0,
      lines: [],
    },
  ],
  outside: [],
  freeAccounts: [],
};

describe.each(["viewer", "member", "owner"] as const)("Creators as %s", (as) => {
  beforeEach(() => {
    role.current = as;
    creatorsView.current = CREATORS_VIEW;
  });
  // The creators API is owner-only, so only an admin is offered Add and Edit.
  const write = as === "owner";

  it(write ? "offers Add Creator and Edit" : "offers neither Add nor Edit", () => {
    renderPage(<CreatorsPage week="2026-W40" />);
    expect(screen.getByRole("button", { name: /Download ledger CSV/ })).toBeInTheDocument();
    expect(!!screen.queryByRole("button", { name: /Add Creator/ })).toBe(write);
    expect(!!screen.queryByRole("button", { name: "Edit creator Lima" })).toBe(write);
  });

  it(write ? "offers Add Creator on the empty roster" : "offers no Add on the empty roster", () => {
    creatorsView.current = { ...CREATORS_VIEW, rows: [] };
    renderPage(<CreatorsPage week="2026-W40" />);
    expect(screen.getByText("No creators in the program yet")).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /Add Creator/ }).length > 0).toBe(write);
  });
});
