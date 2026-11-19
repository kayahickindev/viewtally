// All Accounts' columns: the default set, the Add Columns
// catalog, header definitions and the cells, on /api/v1/accounts rows.

import { createContext, useContext, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { AlertTriangle, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AccountRow } from "@/lib/tracking/api/types";
import {
  EMPTY,
  formatCompactOrEmpty,
  formatLensFull,
  formatDate,
  formatFull,
  formatRate,
  formatRateStripped,
  formatRelative,
} from "@/lib/tracking/format";
import { videosTotal } from "@/lib/tracking/accounts-view";
import { cn } from "@/lib/utils";
import type { ColumnGroup } from "../ColumnPicker";
import { ACCOUNT_ROW_MENU, RowMenu, rowMenuFor, selectColumn } from "../data-table/columns";
import { PlatformIcon } from "../PlatformIcon";
import { PostingActivity } from "../PostingActivity";
import { StaleNote } from "../StaleNote";

/** All Accounts' Add Columns catalog. */
export const ACCOUNT_COLUMN_GROUPS: readonly ColumnGroup[] = [
  {
    name: "Account",
    columns: [
      { id: "username", label: "Account Name" },
      { id: "platform", label: "Platform" },
      { id: "videosTracked", label: "Videos Tracked" },
      { id: "followers", label: "Followers" },
      { id: "following", label: "Following" },
    ],
  },
  {
    name: "Virality",
    columns: [
      { id: "percentOutperform10x", label: "Viral Performance Rate" },
      { id: "percentOutperform25x", label: "High Viral Performance Rate" },
      { id: "viewsVsFollowers", label: "Views to Followers" },
    ],
  },
  {
    name: "Views",
    columns: [
      { id: "views", label: "Total Views" },
      { id: "meanViews", label: "Average Views per Video" },
      { id: "mostViewed", label: "Top Video Views" },
    ],
  },
  {
    name: "Engagement",
    columns: [
      { id: "engagementRate", label: "Average Engagement Rate" },
      { id: "engagement", label: "Total Engagement" },
      { id: "likes", label: "Total Likes" },
      { id: "comments", label: "Total Comments" },
      { id: "shares", label: "Total Shares" },
      { id: "saves", label: "Total Saves" },
    ],
  },
  {
    name: "Activity",
    columns: [
      { id: "posting", label: "Posting Activity" },
      { id: "postingTarget", label: "Posting Target" },
    ],
  },
  {
    name: "Metadata",
    columns: [
      { id: "firstVideoDay", label: "First Video Posted" },
      { id: "lastVideoDay", label: "Last Video Posted" },
      { id: "firstTrackedAt", label: "First Tracked" },
      { id: "lastRefreshedAt", label: "Last Refreshed" },
    ],
  },
  { name: "Grouping", columns: [{ id: "collections", label: "Collections" }] },
];

/** The columns shown by default. */
export const ACCOUNT_DEFAULT_COLUMNS = [
  "username",
  "platform",
  "videosTracked",
  "views",
  "likes",
  "comments",
  "engagementRate",
  "posting",
  "meanViews",
  "percentOutperform10x",
  "lastRefreshedAt",
] as const;

export const ACCOUNT_DEFAULT_SORT = [{ id: "lastRefreshedAt", desc: true }] as const;

/**
 * The highlight pill on Average Engagement Rate (blue) and Viral Performance
 * Rate (purple). No threshold was derived; every cell in the reference shots
 * fits "above 12%": 12.1% and up have the pill, 11.8% and below do not.
 */
const ACCOUNT_PILL_PCT = 12;

/** "Oct 1 - 27", or "Sep 28 - Oct 4" across a month. */
export function shortRange(from: string, to: string): string {
  const m = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const day = (d: string) => String(Number(d.slice(8, 10)));
  return m(from) === m(to)
    ? `${m(from)} ${day(from)} - ${day(to)}`
    : `${m(from)} ${day(from)} - ${m(to)} ${day(to)}`;
}

/**
 * The warning on a partly tracked account, in the row's tooltip and in the
 * detail pane: "Stats cover the newest 193 of 194 videos. 1 older video is not
 * tracked." It shows when the platform reports more videos than the collectors
 * hold; there is no window to widen, so it offers no way to track more.
 */
export function partialTrackingNote(tracked: number, total: number): string {
  const older = total - tracked;
  return `Stats cover the newest ${tracked} of ${total} videos. ${older} older ${older === 1 ? "video is" : "videos are"} not tracked.`;
}

export { videosTotal };

function Head({ label, tip }: { label: ReactNode; tip?: string }) {
  if (!tip) return <span className="whitespace-normal leading-tight">{label}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="whitespace-normal leading-tight">{label}</span>
      </TooltipTrigger>
      {/* One line; only a phone-width view wraps it. */}
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}

function Pill({
  on,
  tone,
  children,
}: {
  on: boolean;
  tone: "blue" | "purple";
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "whitespace-nowrap tabular-nums",
        on && "rounded-full border px-2 py-0.5",
        on && tone === "blue" && "border-blue-500 text-blue-600 dark:text-blue-400",
        on &&
          tone === "purple" &&
          "border-purple-500 text-purple-600 dark:border-purple-400 dark:text-purple-300",
      )}
    >
      {children}
    </span>
  );
}

/**
 * State the header and cells read without rebuilding the columns. TanStack
 * renders a function header as a component, so new column defs remount it
 * and would close the search popover on every keystroke.
 */
interface AccountTableState {
  search: string;
  onSearch: (v: string) => void;
}
export const AccountTableContext = createContext<AccountTableState>({
  search: "",
  onSearch: () => {},
});

function AccountSearchHeader() {
  const { search: value, onSearch: onChange } = useContext(AccountTableContext);
  return (
    <div className="flex items-center justify-between gap-2">
      <Head label="Account Name" tip="The account's handle" />
      <Popover>
        <PopoverTrigger
          aria-label="Search accounts"
          className={cn("rounded p-0.5 hover:text-foreground", value && "text-primary")}
        >
          <Search className="h-3.5 w-3.5" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 p-2">
          <Input
            autoFocus
            placeholder="Search account name..."
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="h-8"
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

interface AccountColumnOptions {
  /** Range mode: the lens from/to. Posting shows the range; Viral Performance Rate drops out. */
  range: { from: string; to: string } | null;
  /**
   * "Base account stats only on videos uploaded within the selected dates": the count drops
   * its "/ total", and an account with no video in range shows dashes.
   */
  uploadedOnly?: boolean;
  onMenu: (row: AccountRow, action: (typeof ACCOUNT_ROW_MENU)[number]) => void;
  /** False for a viewer: the menu keeps only Copy Link. Default true. */
  canWrite?: boolean;
  now?: Date;
}

const num = (
  id: string,
  label: string,
  tip: string | undefined,
  get: (r: AccountRow) => number | null,
  size = 96,
): ColumnDef<AccountRow, unknown> => ({
  id,
  header: () => <Head label={label} tip={tip} />,
  size,
  accessorFn: (r) => get(r) ?? -1,
  cell: ({ row }) => {
    const v = get(row.original);
    return (
      <span
        className="whitespace-nowrap tabular-nums"
        title={v == null ? undefined : formatLensFull(v)}
      >
        {formatCompactOrEmpty(v)}
      </span>
    );
  },
});

/**
 * Fixed widths: every header fits in two lines,
 * and the table scrolls sideways past Average Views per Video.
 */
export function accountColumns(o: AccountColumnOptions): ColumnDef<AccountRow, unknown>[] {
  const none = (r: AccountRow) => !!o.uploadedOnly && r.videosTracked === 0;
  const metric =
    (get: (r: AccountRow) => number | null) =>
    (r: AccountRow): number | null =>
      none(r) ? null : get(r);
  const cols: ColumnDef<AccountRow, unknown>[] = [
    // The checkbox and the name stay pinned while the table scrolls sideways.
    // 32 px and a flush name: the name sits 32 px in and the header 36 px.
    { ...selectColumn<AccountRow>(), size: 32, meta: { sticky: true } },
    {
      id: "username",
      header: AccountSearchHeader,
      size: 168,
      meta: { sticky: true, cellClassName: "pl-0" },
      accessorFn: (r) => r.username.toLowerCase(),
      // The header holds the 🔍 search button, so it cannot also be the sort button;
      // Sort (n) still sorts by Account Name.
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex min-w-0 items-center justify-between gap-1">
          {/* A name is cut about 24 px short of the ⋮. */}
          <span className="flex min-w-0 flex-col pr-6">
            <span className="truncate font-medium" title={row.original.username}>
              {row.original.username}
            </span>
            <StaleNote
              lastRefreshedAt={row.original.lastRefreshedAt}
              paused={row.original.paused}
              now={o.now ?? new Date()}
            />
          </span>
          <RowMenu
            label={`Actions for ${row.original.username}`}
            items={rowMenuFor(ACCOUNT_ROW_MENU, o.canWrite ?? true).map((label) => ({
              label,
              destructive: label.startsWith("Stop"),
              onSelect: () => o.onMenu(row.original, label),
            }))}
          />
        </div>
      ),
    },
    {
      id: "platform",
      header: () => <Head label="Platform" tip="The platform the account posts on" />,
      size: 70,
      enableSorting: false,
      cell: ({ row }) => <PlatformIcon platform={row.original.platform} size={24} />,
    },
    {
      id: "videosTracked",
      header: () => (
        <Head
          label="Videos Tracked"
          tip="Videos tracked, out of every video the account has posted"
        />
      ),
      size: 122,
      accessorFn: (r) => r.videosTracked,
      cell: ({ row }) => {
        const r = row.original;
        const total = videosTotal(r);
        const partial = !o.uploadedOnly && r.videosTracked < total;
        return (
          <div
            className="flex items-center gap-1 whitespace-nowrap tabular-nums"
            data-testid="videos-tracked"
          >
            <span>
              {r.videosTracked}
              {!o.uploadedOnly && <span className="text-muted-foreground">/ {total}</span>}
            </span>
            {partial && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span aria-label="Partly tracked" role="img" className="inline-flex p-0.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-64">
                  {partialTrackingNote(r.videosTracked, total)}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        );
      },
    },
    num("followers", "Followers", undefined, (r) => r.followers),
    num("following", "Following", undefined, (r) => r.following),
    num(
      "views",
      "Total Views",
      "Views summed across the account's tracked videos",
      metric((r) => r.views),
      72,
    ),
    num(
      "likes",
      "Total Likes",
      "Likes summed across the account's tracked videos",
      metric((r) => r.likes),
      70,
    ),
    num(
      "comments",
      "Total Comments",
      "Comments summed across the account's tracked videos",
      metric((r) => r.comments),
      88,
    ),
    num(
      "shares",
      "Total Shares",
      undefined,
      metric((r) => r.shares),
    ),
    num(
      "saves",
      "Total Saves",
      undefined,
      metric((r) => r.saves),
    ),
    num(
      "engagement",
      "Total Engagement",
      undefined,
      metric((r) => r.engagement),
    ),
    {
      id: "engagementRate",
      header: () => (
        <Head
          label="Average Engagement Rate"
          tip="Likes, comments, shares and saves as a share of views, across tracked videos"
        />
      ),
      size: 130,
      accessorFn: (r) => r.engagementRate,
      cell: ({ row }) =>
        none(row.original) ? (
          <span className="text-muted-foreground">{EMPTY}</span>
        ) : (
          <Pill on={row.original.engagementRate > ACCOUNT_PILL_PCT} tone="blue">
            {formatRate(row.original.engagementRate)}
          </Pill>
        ),
    },
    {
      id: "posting",
      header: () => (
        <Head
          label={
            o.range
              ? `Posts for ${shortRange(o.range.from, o.range.to)}`
              : "Posting Activity (Last week)"
          }
          tip={`Videos this account posted. Period: ${o.range ? shortRange(o.range.from, o.range.to) : "Last week"}`}
        />
      ),
      size: o.range ? 260 : 220,
      enableSorting: false,
      cell: ({ row }) => {
        const p = row.original.posting;
        return (
          <div className="whitespace-nowrap">
            <PostingActivity cells={p.cells} total={p.total} perDay={p.perDay} />
          </div>
        );
      },
    },
    {
      id: "postingTarget",
      header: () => <Head label="Posting Target" />,
      size: 96,
      enableSorting: false,
      // A posting target would be an expected weekly post count set on creator groups;
      // nothing stores one, so the cell is always empty.
      cell: () => <span className="text-muted-foreground">{EMPTY}</span>,
    },
    num(
      "meanViews",
      "Average Views per Video",
      "Mean views of the account's tracked videos",
      metric((r) => r.avgViewsPerVideo),
      // 115 px breaks the header as "Average Views / per Video".
      115,
    ),
    num(
      "mostViewed",
      "Top Video Views",
      undefined,
      metric((r) => r.mostViewed),
    ),
    {
      id: "percentOutperform10x",
      header: () => (
        <Head
          label="Viral Performance Rate"
          tip="Share of tracked videos with at least 10 times the account's median views"
        />
      ),
      // Wide enough for "Viral Performance" on one line, so the header keeps to two.
      size: 130,
      // These values are centred under a left-aligned header.
      meta: { cellClassName: "text-center" },
      accessorFn: (r) => r.percentOutperform10x,
      cell: ({ row }) => (
        <Pill on={row.original.percentOutperform10x > ACCOUNT_PILL_PCT} tone="purple">
          {formatRateStripped(row.original.percentOutperform10x)}
        </Pill>
      ),
    },
    {
      id: "percentOutperform25x",
      header: () => (
        <Head
          label="High Viral Performance Rate"
          tip="Share of tracked videos with at least 25 times the account's median views"
        />
      ),
      size: 110,
      accessorFn: (r) => r.percentOutperform25x,
      cell: ({ row }) => formatRateStripped(row.original.percentOutperform25x),
    },
    {
      id: "viewsVsFollowers",
      header: () => <Head label="Views to Followers" />,
      size: 110,
      accessorFn: (r) => (r.followers ? r.avgViewsPerVideo / r.followers : -1),
      cell: ({ row }) => {
        const r = row.original;
        return r.followers ? formatRate((r.avgViewsPerVideo / r.followers) * 100) : EMPTY;
      },
    },
    ...(["firstVideoDay", "lastVideoDay"] as const).map(
      (id): ColumnDef<AccountRow, unknown> => ({
        id,
        header: () => (
          <Head label={id === "firstVideoDay" ? "First Video Posted" : "Last Video Posted"} />
        ),
        size: 104,
        accessorFn: (r) => r[id] ?? "",
        cell: ({ row }) => formatDate(row.original[id]),
      }),
    ),
    {
      id: "firstTrackedAt",
      header: () => <Head label="First Tracked" />,
      size: 104,
      accessorFn: (r) => r.firstTrackedAt ?? "",
      cell: ({ row }) => formatDate(row.original.firstTrackedAt),
    },
    {
      id: "collections",
      header: () => <Head label="Collections" />,
      size: 110,
      enableSorting: false,
      // Collections hold videos; accounts are not collection members.
      cell: () => <span className="text-muted-foreground">{EMPTY}</span>,
    },
    {
      id: "lastRefreshedAt",
      header: () => <Head label="Last Refreshed" />,
      size: 120,
      accessorFn: (r) => r.lastRefreshedAt ?? "",
      cell: ({ row }) => {
        const at = row.original.lastRefreshedAt;
        // Not read by design, so neither stale nor pending.
        if (row.original.paused)
          return (
            <span className="whitespace-nowrap text-muted-foreground" data-testid="paused-refresh">
              Paused
            </span>
          );
        if (!at)
          return (
            <span
              className="whitespace-nowrap text-xs text-amber-600 dark:text-amber-400"
              data-testid="pending-refresh"
            >
              Pending first refresh
            </span>
          );
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A grey pill. */}
              <span className="whitespace-nowrap rounded-full border border-border bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {formatRelative(at, o.now)}
              </span>
            </TooltipTrigger>
            <TooltipContent>{formatDate(at.slice(0, 10))}</TooltipContent>
          </Tooltip>
        );
      },
    },
  ];
  // With a lens, Viral Performance Rate is dropped.
  return o.range ? cols.filter((c) => c.id !== "percentOutperform10x") : cols;
}

/** Column order follows the catalog; the visible set is the user's pick. */
export function accountVisibility(visible: readonly string[]) {
  return Object.fromEntries(
    ACCOUNT_COLUMN_GROUPS.flatMap((g) => g.columns.map((c) => [c.id, visible.includes(c.id)])),
  );
}
