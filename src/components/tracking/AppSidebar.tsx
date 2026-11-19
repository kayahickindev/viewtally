// The signed-in sidebar on the shadcn Sidebar: org switcher, the three
// tracking pages, the Collections and Creator Groups trees, the tracked-videos
// meter and the gear and panel buttons. Settings is in the gear's menu.

import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useMemo, useState, type ComponentType } from "react";
import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Folder,
  LayoutGrid,
  MoreHorizontal,
  Moon,
  Plus,
  Search,
  Settings,
  SquareActivity,
  Sun,
  User,
  UserPlus,
  Users,
  Video,
  Zap,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useTheme } from "@/lib/theme";
import type { Workspace } from "@/lib/workspace";
import { roleAccess } from "@/lib/workspace-role";
import { ROLE_LABEL } from "@/lib/tracking/api/team-client";
import {
  arrangeCollections,
  COLLECTION_SORTS,
  useCollections,
  useMemberCount,
  useCreatorGroups,
  type CollectionRow,
  type CollectionSort,
  type CreatorGroupRow,
} from "@/lib/tracking/shell-data";
import { useCreatorsOverview } from "@/lib/tracking/payouts/client";
import { downloadLedger } from "@/lib/tracking/payouts/csv";
import { AddCreatorDialog } from "./creators/dialogs";
import { freshnessTotals, useFreshness } from "@/lib/tracking/api/client";
import { formatInteger, formatRelative } from "@/lib/tracking/format";
import { creatorsWeek, readStored, writeStored, TRACKING_BASE } from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";
import { useCollectionDialogs } from "./collections/CollectionDialogs";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { BRAND } from "@/lib/brand";

type Icon = ComponentType<{ className?: string }>;

interface AppNavItem {
  to: string;
  label: string;
  icon: Icon;
  /** A count pill on the item; hidden at 0. */
  badge?: number;
}

export const TRACKING_NAV: readonly AppNavItem[] = [
  { to: TRACKING_BASE, label: "Overview", icon: SquareActivity },
  { to: `${TRACKING_BASE}/videos`, label: "All Videos", icon: Video },
  { to: `${TRACKING_BASE}/accounts`, label: "All Accounts", icon: User },
];

const RAIL_ONLY: readonly AppNavItem[] = [
  { to: `${TRACKING_BASE}/collections`, label: "Collections", icon: Folder },
  { to: `${TRACKING_BASE}/creators/all-creators`, label: "Creator Groups", icon: Users },
];

const COLLECTION_SORT_KEY = "sidebar-collections-sort";

/**
 * The collection row's "…" menu: Rename and Delete. Collections have no
 * pinning, smart filters, notifications or access settings, so the menu offers
 * nothing more.
 */
export const COLLECTION_MENU = ["Rename", "Delete Collection"] as const;

/** Row labels: 12px/500 slate-600 in a 14px button, slate-900 when active. */
/** The org switcher's rows: a menu item's look on a plain button. */
const SWITCHER_ITEM =
  "relative flex w-full cursor-default select-none items-center gap-2 rounded-md text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:bg-accent [&>svg]:size-4 [&>svg]:shrink-0";

const NAV_LABEL =
  "text-xs font-medium text-slate-600 data-[active=true]:text-slate-900 dark:text-slate-400 dark:hover:text-slate-50 dark:data-[active=true]:text-slate-50";

export function isActivePath(path: string, to: string): boolean {
  if (to === TRACKING_BASE) return path === to || path === `${to}/`;
  return path === to || path.startsWith(`${to}/`);
}

export function AppSidebar({
  workspaces,
  active,
  setActive,
  startNewWorkspace,
  onInvite,
}: {
  workspaces: Workspace[];
  active: Workspace | null;
  setActive: (id: string) => void;
  startNewWorkspace: () => void;
  onInvite: () => void;
}) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { canWrite, isOwner } = roleAccess(active?.role);
  const { isMobile, setOpenMobile } = useSidebar();
  const closeOnMobile = () => isMobile && setOpenMobile(false);

  return (
    <Sidebar collapsible="icon" data-testid="app-sidebar">
      <SidebarHeader>
        <OrgSwitcher
          workspaces={workspaces}
          active={active}
          setActive={setActive}
          startNewWorkspace={startNewWorkspace}
        />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup className="pb-0">
          <SidebarMenu>
            {TRACKING_NAV.map((n) => (
              <NavRow
                key={n.to}
                item={n}
                active={isActivePath(path, n.to)}
                onPick={closeOnMobile}
              />
            ))}
          </SidebarMenu>
        </SidebarGroup>
        <CollectionsGroup
          workspaceId={active?.id}
          canWrite={canWrite}
          path={path}
          onPick={closeOnMobile}
        />
        {/* On the rail the two trees collapse to their icons. */}
        <SidebarGroup className="-mt-1 hidden pt-0 group-data-[collapsible=icon]:block">
          <SidebarMenu>
            {RAIL_ONLY.map((n) => (
              <NavRow
                key={n.to}
                item={n}
                active={isActivePath(path, n.to)}
                onPick={closeOnMobile}
              />
            ))}
          </SidebarMenu>
        </SidebarGroup>
        <CreatorGroupsGroup
          workspaceId={active?.id}
          canWrite={canWrite}
          isOwner={isOwner}
          path={path}
          onPick={closeOnMobile}
        />
      </SidebarContent>
      <SidebarFooter>
        <StorageMeter workspaceId={active?.id} onPick={closeOnMobile} />
        <FooterButtons onInvite={canWrite ? onInvite : undefined} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function NavRow({
  item,
  active,
  onPick,
}: {
  item: AppNavItem;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={item.label} className={NAV_LABEL}>
        <Link to={item.to} onClick={onPick}>
          <item.icon className="!size-5" />
          <span>{item.label}</span>
        </Link>
      </SidebarMenuButton>
      {!!item.badge && (
        <SidebarMenuBadge
          className="rounded-full bg-blue-500 px-1.5 text-white peer-hover/menu-button:text-white peer-data-[active=true]/menu-button:text-white"
          data-testid={`nav-badge-${item.label.toLowerCase()}`}
          aria-label={`${item.badge} unread`}
        >
          {item.badge > 99 ? "99+" : item.badge}
        </SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  );
}

// ---- org switcher ----------------------------------------------------------------

export function WorkspaceLogo({
  workspace,
  size = 40,
}: {
  workspace: Workspace | null;
  size?: number;
}) {
  if (workspace?.logoUrl)
    return (
      <img
        src={workspace.logoUrl}
        alt=""
        width={size}
        height={size}
        decoding="async"
        className="shrink-0 rounded-lg object-cover"
        style={{ width: size, height: size }}
      />
    );
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
      style={{ width: size, height: size }}
    >
      <Zap style={{ width: size / 2, height: size / 2 }} strokeWidth={2.5} />
    </div>
  );
}

function OrgSwitcher({
  workspaces,
  active,
  setActive,
  startNewWorkspace,
}: {
  workspaces: Workspace[];
  active: Workspace | null;
  setActive: (id: string) => void;
  startNewWorkspace: () => void;
}) {
  const navigate = useNavigate();
  const { isMobile } = useSidebar();
  const members = useMemberCount(active?.id);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState(false);
  const listed = workspaces.filter((w) =>
    w.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        {/* A popover, not a menu: a menu may not hold the filter box (axe). */}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="group/menu-button group-data-[collapsible=icon]:!size-8 group-data-[collapsible=icon]:[&_img]:!size-8 group-data-[collapsible=icon]:[&>div:first-child]:!size-8"
              aria-label="Switch workspace"
            >
              <WorkspaceLogo workspace={active} />
              <div className="grid min-w-0 flex-1 text-left">
                <span className="truncate text-xs font-medium text-sidebar-accent-foreground">
                  {active?.name ?? BRAND.name}
                </span>
                <span className="truncate text-[10px] leading-[12.5px] text-slate-600 dark:text-sidebar-foreground">
                  {BRAND.name}
                </span>
              </div>
              <ChevronDown className="ml-1.5 mr-3.5 !size-3.5 text-sidebar-foreground/70 transition-transform group-data-[state=open]/menu-button:-rotate-90 group-data-[collapsible=icon]:hidden" />
            </SidebarMenuButton>
          </PopoverTrigger>
          <PopoverContent
            side={isMobile ? "bottom" : "right"}
            align="start"
            sideOffset={isMobile ? 4 : 12}
            className="w-80 rounded-lg p-1 shadow-xl"
            aria-label="Workspaces"
            // Opens with focus on the panel, not the filter box, so it opens calm; Tab
            // reaches the box.
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              (e.currentTarget as HTMLElement | null)?.focus();
            }}
            data-testid="org-switcher-menu"
          >
            <div className="flex items-center justify-between px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <span>Workspaces</span>
              <span className="font-normal normal-case text-slate-500 dark:text-slate-400">
                {workspaces.length} total
              </span>
            </div>
            <div className="relative px-1 pb-1">
              <Search className="pointer-events-none absolute left-3.5 top-[calc(50%-2px)] h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Type to filter..."
                aria-label="Filter workspaces"
                className="h-8 pl-8 text-xs md:text-xs"
              />
            </div>
            <div className="-mx-1 my-1 h-px bg-border" />
            {listed.length > 0 ? (
              <p className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Active
              </p>
            ) : (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                No workspace matches
              </p>
            )}
            {listed.map((w) => {
              const isActive = w.id === active?.id;
              return (
                <button
                  type="button"
                  key={w.id}
                  aria-pressed={isActive}
                  onClick={() => {
                    setActive(w.id);
                    setOpen(false);
                  }}
                  className={cn(SWITCHER_ITEM, "p-2", isActive && "bg-accent")}
                >
                  <WorkspaceLogo workspace={w} size={32} />
                  <div className="grid min-w-0 flex-1">
                    <span className="truncate text-sm font-medium">{w.name}</span>
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      {isActive && (
                        <span className="rounded bg-emerald-100 px-1 font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                          Active
                        </span>
                      )}
                      {ROLE_LABEL[w.role]}
                      {isActive && members.data != null && (
                        <span className="flex items-center gap-0.5">
                          <Users className="!size-3" /> {members.data}{" "}
                          {members.data === 1 ? "member" : "members"}
                        </span>
                      )}
                    </span>
                  </div>
                  {isActive && <CircleCheck className="!size-5 fill-foreground text-background" />}
                </button>
              );
            })}
            <div className="-mx-1 my-1 h-px bg-border" />
            <button
              type="button"
              className={cn(SWITCHER_ITEM, "px-2.5 py-2.5")}
              onClick={() => {
                setOpen(false);
                navigate({ to: `${TRACKING_BASE}/workspaces` });
              }}
            >
              <LayoutGrid className="h-4 w-4 text-muted-foreground" />
              View all workspaces
            </button>
            <button
              type="button"
              className={cn(SWITCHER_ITEM, "px-2.5 py-2.5")}
              onClick={() => {
                setOpen(false);
                startNewWorkspace();
              }}
            >
              <span className="flex h-4 w-4 items-center justify-center rounded bg-foreground text-background">
                <Plus className="!size-3" strokeWidth={3} />
              </span>
              Create workspace
            </button>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

// ---- collections -----------------------------------------------------------------

const MENU_DIALOG = { Rename: "rename", "Delete Collection": "delete" } as const;

function CollectionsGroup({
  workspaceId,
  canWrite,
  path,
  onPick,
}: {
  workspaceId: string | undefined;
  /** False for a viewer: no "+" and no Rename or Delete. */
  canWrite: boolean;
  path: string;
  onPick: () => void;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSortState] = useState<CollectionSort>(() =>
    readStored<CollectionSort>(COLLECTION_SORT_KEY, "name-asc"),
  );
  const { data, isLoading, isError } = useCollections(workspaceId);
  const rows = useMemo(() => arrangeCollections(data ?? [], sort, query), [data, sort, query]);
  const dialogs = useCollectionDialogs(workspaceId, data ?? []);
  const setSort = (s: CollectionSort) => {
    setSortState(s);
    writeStored(COLLECTION_SORT_KEY, s);
  };
  const onMenu = (c: CollectionRow, action: (typeof COLLECTION_MENU)[number]) =>
    dialogs.open(MENU_DIALOG[action], c);

  return (
    <Collapsible
      defaultOpen={false}
      className="group/collapsible group-data-[collapsible=icon]:hidden"
    >
      <SidebarGroup className="-mt-1 px-2 py-0 group-data-[collapsible=icon]:hidden">
        <SidebarGroupLabel
          asChild
          className={cn(
            NAV_LABEL,
            "h-8 px-2 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          )}
        >
          <CollapsibleTrigger className="w-full whitespace-nowrap pr-9">
            <ChevronRight className="mr-2 !size-4 text-sidebar-foreground/70 transition-transform group-data-[state=open]/collapsible:rotate-90" />
            Collections
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        {canWrite && (
          <SidebarGroupAction asChild title="New collection" className="right-3 top-1 size-6">
            <Link to={`${TRACKING_BASE}/collections`} onClick={onPick} aria-label="New collection">
              <Plus />
            </Link>
          </SidebarGroupAction>
        )}
        <CollapsibleContent>
          <SidebarGroupContent className="space-y-1 pt-1">
            <div className="flex items-center gap-1">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <SidebarInput
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search Collections"
                  className="pl-7 text-xs"
                />
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-sidebar-accent"
                  aria-label="Sort collections"
                >
                  <ArrowDownUp className="h-3.5 w-3.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={sort}
                    onValueChange={(v) => setSort(v as CollectionSort)}
                  >
                    {COLLECTION_SORTS.map((s) => (
                      <DropdownMenuRadioItem key={s.key} value={s.key}>
                        {s.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <SidebarMenu className="max-h-64 overflow-y-auto" data-testid="collections-tree">
              {isLoading && <p className="px-2 py-1 text-xs text-muted-foreground">Loading...</p>}
              {isError && (
                <p className="px-2 py-1 text-xs text-destructive">Couldn't load collections</p>
              )}
              {!isLoading && !isError && rows.length === 0 && (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  {query ? "No matching collections" : "No collections yet"}
                </p>
              )}
              {rows.map((c) => {
                const to = `${TRACKING_BASE}/collections/${encodeURIComponent(c.name)}`;
                return (
                  <SidebarMenuItem key={c.id}>
                    <SidebarMenuButton asChild isActive={path === to} size="sm">
                      <Link
                        to={`${TRACKING_BASE}/collections/$name`}
                        params={{ name: c.name }}
                        onClick={onPick}
                      >
                        <Folder className="h-4 w-4" />
                        <span>{c.name}</span>
                      </Link>
                    </SidebarMenuButton>
                    {canWrite && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <SidebarMenuAction showOnHover aria-label={`${c.name} actions`}>
                            <MoreHorizontal />
                          </SidebarMenuAction>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="right" align="start">
                          {COLLECTION_MENU.map((a) => (
                            <DropdownMenuItem
                              key={a}
                              onClick={() => onMenu(c, a)}
                              className={a === "Delete Collection" ? "text-destructive" : undefined}
                            >
                              {a}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
      {dialogs.element}
    </Collapsible>
  );
}

// ---- creator groups ----------------------------------------------------------------

/**
 * The group row's "…" menu: the group actions the app has. Groups are
 * read-only and set up on the server, so there is no Rename or Delete; Add
 * Creator is owner-only, and both act on the bonus program, which is the
 * workspace's oldest group.
 */
export const GROUP_MENU = ["Add Creator", "Download ledger CSV"] as const;

/**
 * The group row (at 1x, sidebar 224 px):
 * the pill spans x 31 to 214, 19 px in from the search box (x 12 to 211) and
 * 3 px past its right edge; 28 px tall; an 18 px folder 8 px in; an 8 px gap; a
 * 12 px/500 label that truncates 8 px from the end; the slate-200 pill when
 * selected; the "…" 6 px from the right edge on hover.
 */
const GROUP_ROW =
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-xs font-medium text-slate-600 outline-none ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 data-[active=true]:bg-sidebar-accent data-[active=true]:text-slate-900 dark:text-slate-400 dark:hover:text-slate-50 dark:data-[active=true]:text-slate-50";

/**
 * Creator Groups: New badge, "+", search, All Creators, and under
 * it every creator group of the workspace.
 */
function CreatorGroupsGroup({
  workspaceId,
  canWrite,
  isOwner,
  path,
  onPick,
}: {
  workspaceId: string | undefined;
  /** False for a viewer: the "+" reads as New creator group, so it hides. */
  canWrite: boolean;
  /** Owner-only group actions (Add Creator) hide for everyone else. */
  isOwner: boolean;
  path: string;
  onPick: () => void;
}) {
  const [query, setQuery] = useState("");
  const allTo = `${TRACKING_BASE}/creators/all-creators`;
  const groups = useCreatorGroups(workspaceId);
  const q = query.trim().toLowerCase();
  const listed = (groups.data ?? []).filter((g) => !q || g.name.toLowerCase().includes(q));
  const programId = groups.data?.[0]?.id;
  return (
    <Collapsible
      defaultOpen={false}
      className="group/collapsible group-data-[collapsible=icon]:hidden"
    >
      <SidebarGroup className="-mt-1 px-2 py-0 group-data-[collapsible=icon]:hidden">
        <SidebarGroupLabel
          asChild
          className={cn(
            NAV_LABEL,
            "h-8 px-2 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          )}
        >
          <CollapsibleTrigger className="w-full whitespace-nowrap pr-9">
            <ChevronRight className="mr-2 !size-4 text-sidebar-foreground/70 transition-transform group-data-[state=open]/collapsible:rotate-90" />
            Creator Groups
            <span className="ml-auto rounded-md border border-primary px-1.5 py-px text-[10px] font-medium leading-4 text-purple-700 dark:text-purple-300">
              New
            </span>
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        {canWrite && (
          <SidebarGroupAction asChild title="New creator group" className="right-3 top-1 size-6">
            <Link to={allTo} onClick={onPick} aria-label="New creator group">
              <Plus />
            </Link>
          </SidebarGroupAction>
        )}
        <CollapsibleContent>
          {/* This search and list sit 12 px in from the sidebar's edges. */}
          <SidebarGroupContent className="space-y-2 px-1 pt-1">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <SidebarInput
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Try a creator name..."
                aria-label="Search creator groups"
                className="h-[30px] pl-7 text-xs"
              />
            </div>
            <SidebarMenu className="gap-0" data-testid="creator-groups-tree">
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={path === allTo}
                  size="sm"
                  className={cn(NAV_LABEL, "gap-1.5 px-[3px]")}
                >
                  <Link to={allTo} onClick={onPick}>
                    <Users className="!size-4" />
                    <span>All Creators</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {groups.isError && (
                <li className="py-1 pl-[19px] text-xs text-destructive">
                  Couldn&apos;t load creator groups
                </li>
              )}
              {listed.map((g) => (
                <GroupRow
                  key={g.id}
                  group={g}
                  workspaceId={workspaceId}
                  active={path === `${TRACKING_BASE}/creators/${g.id}`}
                  // Only the program has actions; any other group has none yet.
                  isProgram={g.id === programId}
                  isOwner={isOwner}
                  onPick={onPick}
                />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

function GroupRow({
  group,
  workspaceId,
  active,
  isProgram,
  isOwner,
  onPick,
}: {
  group: CreatorGroupRow;
  workspaceId: string | undefined;
  active: boolean;
  isProgram: boolean;
  isOwner: boolean;
  onPick: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // The program's current month loads once the menu is first opened.
  const [armed, setArmed] = useState(false);
  const [adding, setAdding] = useState(false);
  const view = useCreatorsOverview(armed ? workspaceId : undefined, creatorsWeek({})).data;
  const month = view?.selected;
  const earning = view?.rows.reduce((n, r) => n + r.earningPosts, 0) ?? 0;
  const actions = GROUP_MENU.filter((a) => a !== "Add Creator" || isOwner);
  return (
    <SidebarMenuItem className="-mr-[3px] ml-[19px]" data-testid="creator-group-row">
      <Link
        to={`${TRACKING_BASE}/creators/$group`}
        params={{ group: group.id }}
        onClick={onPick}
        data-active={active}
        aria-current={active ? "page" : undefined}
        title={group.name}
        className={GROUP_ROW}
      >
        <Folder className="size-[18px] shrink-0" />
        <span className="truncate">{group.name}</span>
      </Link>
      {isProgram && actions.length > 0 && (
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(o) => {
            setMenuOpen(o);
            if (o) setArmed(true);
          }}
        >
          <DropdownMenuTrigger
            aria-label={`${group.name} actions`}
            className={cn(
              // On the pill's colour, so a long label's tail never shows under the dots.
              "absolute right-1.5 top-[7.5px] flex size-4 items-center justify-center rounded-sm bg-sidebar-accent text-sidebar-foreground outline-none ring-sidebar-ring hover:text-sidebar-accent-foreground focus-visible:ring-2 [&>svg]:size-4",
              "opacity-0 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 data-[state=open]:opacity-100",
              // Touch has no hover, so the menu stays visible there (shadcn's showOnHover).
              "max-md:opacity-100",
            )}
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start">
            {actions.map((a) => (
              <DropdownMenuItem
                key={a}
                disabled={
                  !view ||
                  (a === "Download ledger CSV" && earning === 0) ||
                  (a === "Add Creator" && !view.program)
                }
                onClick={() => {
                  if (!view || !month) return;
                  if (a === "Add Creator") setAdding(true);
                  else downloadLedger(month.name, view);
                }}
              >
                {a}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {view && isOwner && (
        <AddCreatorDialog
          open={adding}
          onOpenChange={setAdding}
          workspaceId={workspaceId}
          view={view}
        />
      )}
    </SidebarMenuItem>
  );
}

// ---- footer ---------------------------------------------------------------------------

/**
 * The tracked-videos count. There is no plan limit, so the count stands alone and the bar shows something real instead:
 * the share of tracked videos refreshed on their cadence, with the last
 * refresh as its caption.
 */
function StorageMeter({
  workspaceId,
  onPick,
}: {
  workspaceId: string | undefined;
  onPick: () => void;
}) {
  const fresh = useFreshness(workspaceId);
  const totals = fresh.data ? freshnessTotals(fresh.data) : null;
  const freshShare = totals?.videos ? (totals.videos - totals.staleVideos) / totals.videos : 0;
  return (
    <Link
      to={`${TRACKING_BASE}/settings`}
      onClick={onPick}
      data-testid="storage-meter"
      title={
        totals
          ? [
              totals.lastRefreshedAt && `Updated ${formatRelative(totals.lastRefreshedAt)}.`,
              `${formatInteger(totals.staleVideos)} behind schedule.`,
              fresh.data!.cadence,
            ]
              .filter(Boolean)
              .join(" ")
          : undefined
      }
      className="mb-3.5 block rounded-md px-3 py-1 hover:bg-sidebar-accent/60 group-data-[collapsible=icon]:hidden"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-bold tabular-nums text-sidebar-accent-foreground">
          {totals ? (
            formatInteger(totals.videos)
          ) : fresh.isError ? (
            "\u2014"
          ) : (
            <Skeleton className="h-4 w-14" data-testid="storage-meter-loading" />
          )}
        </div>
        <span className="text-right text-[8px] leading-[10px] text-sidebar-foreground">
          Tracked Videos
          <br />
          {/* The bar's meaning, so a part-filled bar never reads as a quota. */}
          {totals ? `${Math.round(freshShare * 100)}% on schedule` : "No plan limit"}
        </span>
      </div>
      <div
        className="mt-1 h-2 overflow-hidden rounded-full border border-sidebar-border bg-background dark:bg-slate-800"
        role="meter"
        aria-label="Videos refreshed on schedule"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(freshShare * 100)}
      >
        <div
          className="h-full rounded-full bg-field transition-[width] duration-500 dark:bg-slate-500"
          style={{ width: `${freshShare * 100}%` }}
        />
      </div>
    </Link>
  );
}

const FOOTER_BUTTON =
  "flex size-9 items-center justify-center rounded-md text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:size-8";

function FooterButtons({ onInvite }: { onInvite?: () => void }) {
  const { user, signOut } = useAuth();
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  return (
    <div className="flex items-center gap-1 px-2 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-0">
      <DropdownMenu>
        <DropdownMenuTrigger className={FOOTER_BUTTON} aria-label="Account menu">
          <Settings className="size-5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          alignOffset={26}
          className="w-[250px] rounded-xl p-1"
        >
          <DropdownMenuLabel className="flex items-center gap-2.5">
            <span
              aria-hidden
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-500 text-xs font-semibold uppercase text-white"
            >
              {(user?.email ?? "?").slice(0, 2)}
            </span>
            <span className="grid min-w-0">
              <span>Account</span>
              <span className="truncate text-xs font-normal text-muted-foreground">
                {user?.email ?? ""}
              </span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => navigate({ to: `${TRACKING_BASE}/settings` })}>
            <Settings className="h-4 w-4" />
            Settings
          </DropdownMenuItem>
          {onInvite && (
            <DropdownMenuItem onClick={onInvite}>
              <UserPlus className="h-4 w-4" />
              Invite teammate
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={async () => {
              await signOut();
              navigate({ to: "/auth" });
            }}
          >
            Sign Out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SidebarTrigger
        className={cn(
          FOOTER_BUTTON,
          "md:ml-auto group-data-[collapsible=icon]:ml-0 [&_svg]:!size-5",
        )}
      />
    </div>
  );
}
