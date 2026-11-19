// All Videos' columns: the default set and every column of
// the Add Columns catalog, with header and cell tooltips. Widths, paddings
// and pills: Account Name 200
// (checkbox inside, pinned), Platform and Thumbnail 70, Caption 300, Views 88,
// Likes 75, Comments 88, Engagement Rate 100, Viral Performance 224, Upload
// Date 100 as a grey pill.

import { useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Search, X } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Day30Unknown, VideoRow } from "@/lib/tracking/api/types";
import {
  EMPTY,
  formatCompact,
  formatLensFull,
  formatAxisDate,
  formatDate,
  formatEr,
  formatFull,
  formatRelative,
  isErHigh,
  isViralHigh,
  viralLabel,
  viralTooltip,
} from "@/lib/tracking/format";
import { addDays } from "@/lib/shared/day-math";
import { hashtags } from "@/lib/tracking/videos-page";
import { cn } from "@/lib/utils";
import { PlatformGlyph } from "./PlatformGlyph";
import { StaleNote } from "../StaleNote";
import { Thumbnail } from "../Thumbnail";
import { RowCheckbox, RowMenu, type RowMenuItem } from "../data-table/columns";
import type { DataTableColumnMeta } from "../data-table/DataTable";

/** Header tooltips. */
const HEADER_TIP: Record<string, string> = {
  thumbnail: "The video's cover image",
  likes: "Likes the video has received",
  comments: "Comments the video has received",
  uploadDay: "The day the video was posted",
  viralPerformance: "This video's views against the median video on its account",
};

function header(id: string, label: string) {
  const tip = HEADER_TIP[id];
  const text = <span className="line-clamp-2 whitespace-normal leading-4">{label}</span>;
  const Header = () =>
    tip ? (
      <Tooltip>
        <TooltipTrigger asChild>{text}</TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </Tooltip>
    ) : (
      text
    );
  return Header;
}

/** The highlight pill: white, a coloured border and semibold 12 px text. */
function Pill({ tone, children }: { tone: "blue" | "purple"; children: ReactNode }) {
  return (
    <span
      data-pill={tone}
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full border bg-background px-2 py-0.5 text-xs font-semibold tabular-nums",
        tone === "blue"
          ? "border-blue-500 text-blue-600 dark:border-blue-400 dark:text-blue-400"
          : "border-purple-500 text-purple-600 dark:border-purple-400 dark:text-purple-300",
      )}
    >
      {children}
    </span>
  );
}

const meta = (m: DataTableColumnMeta) => m;

// Loading placeholders shaped like each cell, so the table keeps its rhythm
// while the first page loads (thumbnails show as grey 9:16 tiles).
const bar = (w: string) => <Skeleton className={cn("h-3.5", w)} />;
const SKELETON = {
  account: (
    <div className="flex items-center gap-2">
      <Skeleton className="h-4 w-4 rounded-[4px]" />
      {bar("w-24")}
    </div>
  ),
  platform: <Skeleton className="mx-auto h-[22px] w-[22px] rounded-md" />,
  thumbnail: <Skeleton className="mx-auto h-16 w-9 rounded-lg" />,
  caption: (
    <div className="space-y-2 px-2">
      {bar("w-11/12")}
      {bar("w-2/3")}
    </div>
  ),
  number: bar("w-10"),
  wide: <div className="px-4">{bar("w-32")}</div>,
  pill: <Skeleton className="mx-auto h-5 w-20 rounded-full" />,
};

const count = (n: number | null | undefined) => (n == null ? EMPTY : formatCompact(n));

const pending = (r: VideoRow) => !r.lastRefreshedAt;

/** A video tracked by link before its first read: no counts yet, so none are shown. */
function Pending() {
  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground" title="Pending first refresh">
      Pending
    </span>
  );
}

function increase(n: number) {
  return (
    <span className={cn("tabular-nums", n > 0 && "text-emerald-600 dark:text-emerald-400")}>
      {n > 0 ? "+" : ""}
      {n.toFixed(1)}%
    </span>
  );
}

/**
 * Views under "As of day 30": the payouts' reading (payout_views_at at the
 * ledger's upload day + 30), never the lens's own daily row, which
 * can differ when the imported upload day is not the UTC day. Before day 30
 * the cell shows today's count and the day it will settle.
 */
function Day30Views({ video, now }: { video: VideoRow; now: Date }) {
  const settles = video.uploadDay ? addDays(video.uploadDay, 30) : null;
  if (video.day30 != null)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="tabular-nums" data-day30="settled">
            {formatCompact(video.day30)}
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {formatFull(video.day30)} views at day 30
          {settles ? ` (${formatDate(settles)})` : ""}, the count payouts use
        </TooltipContent>
      </Tooltip>
    );
  // A video whose day-30 count cannot be known: tracking began after its
  // day 30, or nothing was read. Never today's count dressed as day 30's.
  const unknown = video.day30Unknown;
  if (unknown)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex flex-col" data-day30="unknown" tabIndex={0}>
            <span className="text-muted-foreground">Unknown</span>
            <span className="whitespace-nowrap text-[11px] leading-4 text-muted-foreground">
              {unknown.reason === "first_read_after_day_30" ? "Tracked after day 30" : "No reading"}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{day30UnknownTip(unknown, settles)}</TooltipContent>
      </Tooltip>
    );
  const open = settles != null && settles >= now.toISOString().slice(0, 10);
  return (
    <span
      className="flex flex-col"
      data-day30={open ? "open" : "missing"}
      title={
        open && settles
          ? `Today's count. Day 30 is ${formatDate(settles)}.`
          : "No reading at day 30, so payouts cannot use this video yet."
      }
    >
      <span className="tabular-nums">{formatCompact(video.views)}</span>
      <span className="whitespace-nowrap text-[11px] leading-4 text-muted-foreground">
        {open && settles ? `Day 30 on ${formatAxisDate(settles)}` : "Unknown"}
      </span>
    </span>
  );
}

/** The tooltip on an unknown day-30 cell: why, and the first read's date when there is one. */
export function day30UnknownTip(u: Day30Unknown, settles: string | null): string {
  const day = settles ? ` (${formatDate(settles)})` : "";
  if (u.reason === "first_read_after_day_30")
    return `Unknown: tracking began after day 30${day}. ${
      u.firstReadAt
        ? `First read ${formatDate(u.firstReadAt.slice(0, 10))}.`
        : "No earlier reading."
    }`;
  return `Unknown: no reading at day 30${day}.`;
}

/**
 * Account Name's magnifier opens an inline search in the header; it filters
 * by handle through the page search's "@".
 */
function AccountSearch({ query, onQuery }: { query: string; onQuery: (q: string) => void }) {
  const [open, setOpen] = useState(!!query);
  if (!open)
    return (
      <>
        <span className="flex-1 truncate">Account Name</span>
        <button
          type="button"
          aria-label="Search accounts"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
          className="flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-muted hover:text-foreground"
        >
          <Search className="h-3.5 w-3.5" />
        </button>
      </>
    );
  const close = () => {
    onQuery("");
    setOpen(false);
  };
  return (
    <span
      className="relative flex min-w-0 flex-1 items-center"
      onClick={(e) => e.stopPropagation()}
    >
      <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-muted-foreground" />
      <input
        autoFocus
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && close()}
        placeholder="Search accounts"
        aria-label="Search accounts"
        className="h-6 w-full min-w-0 rounded-md border border-border bg-background pl-5 pr-5 text-xs font-normal text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <button
        type="button"
        aria-label="Close account search"
        onClick={close}
        className="absolute right-1 text-muted-foreground hover:text-foreground"
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

interface VideoColumnOptions {
  rowMenu: (row: VideoRow) => readonly RowMenuItem[];
  collectionName: (id: string) => string | undefined;
  /** The header's account search: the text after "@" in the page search. */
  accountQuery?: string;
  onAccountQuery: (query: string) => void;
  now: Date;
  /** "As of day 30" is on: Views reads each video's day-30 count. */
  day30?: boolean;
  /** Paused accounts: their videos read "last read Nh ago" however recent. */
  pausedAccounts?: ReadonlySet<string>;
}

export function videoColumns(o: VideoColumnOptions): ColumnDef<VideoRow, unknown>[] {
  return [
    {
      id: "account",
      size: 200,
      meta: meta({ sticky: true, skeleton: SKELETON.account }),
      // The header holds the select-all box and the account search, so it does
      // not sort on click (nested controls); Sort (n) sorts by it.
      enableSorting: false,
      accessorFn: (r) => r.account.username,
      header: ({ table }) => (
        <span className="flex w-full items-center gap-2">
          <RowCheckbox
            label="Select all rows"
            className="rounded-[6px]"
            checked={
              table.getIsAllRowsSelected()
                ? true
                : table.getIsSomeRowsSelected()
                  ? "indeterminate"
                  : false
            }
            onChange={(c) => table.toggleAllRowsSelected(c)}
          />
          <span className="h-4 w-px bg-border" aria-hidden />
          <AccountSearch query={o.accountQuery ?? ""} onQuery={o.onAccountQuery} />
        </span>
      ),
      cell: ({ row }) => (
        <div className="flex w-full items-center justify-between">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <RowCheckbox
              label="Select row"
              checked={row.getIsSelected()}
              onChange={(c) => row.toggleSelected(c)}
            />
            <span className="flex min-w-0 flex-col">
              <span
                className="max-w-[120px] truncate font-medium"
                title={row.original.account.username}
              >
                {row.original.account.username}
              </span>
              <StaleNote
                lastRefreshedAt={row.original.lastRefreshedAt}
                paused={
                  !!row.original.account.id && !!o.pausedAccounts?.has(row.original.account.id)
                }
                now={o.now}
              />
            </span>
          </div>
          <div className="ml-2 flex min-w-8 shrink-0 justify-end">
            <RowMenu items={o.rowMenu(row.original)} label="Video actions" />
          </div>
        </div>
      ),
    },
    {
      id: "platform",
      meta: meta({ skeleton: SKELETON.platform }),
      header: header("platform", "Platform"),
      size: 70,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex justify-center">
          <PlatformGlyph platform={row.original.platform} size={26} />
        </div>
      ),
    },
    {
      id: "thumbnail",
      meta: meta({ skeleton: SKELETON.thumbnail }),
      header: header("thumbnail", "Thumbnail"),
      size: 70,
      enableSorting: false,
      cell: ({ row }) => (
        <Thumbnail src={row.original.thumbnailUrl} className="mx-auto h-16 w-9 rounded-lg" />
      ),
    },
    {
      id: "caption",
      meta: meta({ skeleton: SKELETON.caption }),
      header: header("caption", "Caption"),
      size: 300,
      accessorFn: (r) => r.caption ?? "",
      cell: ({ row }) => (
        <span className="line-clamp-2 whitespace-normal px-2 text-muted-foreground">
          {row.original.caption ?? ""}
        </span>
      ),
    },
    {
      id: "views",
      meta: meta({ skeleton: SKELETON.number }),
      header: header("views", o.day30 ? "Views at Day 30" : "Views"),
      // Under the lens the cell also prints "Day 30 on 11/29", which needs the room.
      size: o.day30 ? 112 : 88,
      accessorFn: (r) => r.views,
      cell: ({ row }) => {
        const r = row.original;
        if (pending(r)) return <Pending />;
        if (o.day30) return <Day30Views video={r} now={o.now} />;
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-block">
                {isViralHigh(r.outlierMultiplier) ? (
                  <Pill tone="purple">{formatCompact(r.views)}</Pill>
                ) : (
                  <span className="tabular-nums">{formatCompact(r.views)}</span>
                )}
              </span>
            </TooltipTrigger>
            <TooltipContent>{formatLensFull(r.views)}</TooltipContent>
          </Tooltip>
        );
      },
    },
    // Day 30 beside lifetime Views, outside the lens (the lens puts it in Views).
    ...(o.day30
      ? []
      : [
          {
            id: "day30",
            meta: meta({ skeleton: SKELETON.number }),
            header: header("day30", "Views at Day 30"),
            size: 100,
            enableSorting: false,
            cell: ({ row }) =>
              pending(row.original) ? <Pending /> : <Day30Views video={row.original} now={o.now} />,
          } satisfies ColumnDef<VideoRow, unknown>,
        ]),
    ...(
      [
        ["increase1d", "View Growth (24h)", "1d"],
        ["increase7d", "View Growth (7d)", "7d"],
        ["increase14d", "View Growth (14d)", "14d"],
        ["increase30d", "View Growth (30d)", "30d"],
      ] as const
    ).map(
      ([id, label, k]): ColumnDef<VideoRow, unknown> => ({
        id,
        header: header(id, label),
        size: 110,
        enableSorting: false,
        cell: ({ row }) => increase(row.original.increase[k]),
      }),
    ),
    {
      id: "likes",
      meta: meta({ skeleton: SKELETON.number }),
      header: header("likes", "Likes"),
      size: 75,
      accessorFn: (r) => r.likes,
      cell: ({ row }) =>
        pending(row.original) ? (
          EMPTY
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="tabular-nums">{count(row.original.likes)}</span>
            </TooltipTrigger>
            {row.original.likes != null && (
              <TooltipContent>{formatFull(row.original.likes)} likes</TooltipContent>
            )}
          </Tooltip>
        ),
    },
    {
      id: "comments",
      meta: meta({ skeleton: SKELETON.number }),
      header: header("comments", "Comments"),
      size: 88,
      accessorFn: (r) => r.comments,
      cell: ({ row }) =>
        pending(row.original) ? (
          EMPTY
        ) : (
          <span className="tabular-nums">{count(row.original.comments)}</span>
        ),
    },
    {
      id: "engagementRate",
      meta: meta({ skeleton: SKELETON.number }),
      header: header("engagementRate", "Engagement Rate"),
      size: 100,
      accessorFn: (r) => r.engagementRate,
      cell: ({ row }) => {
        const er = row.original.engagementRate;
        if (pending(row.original)) return EMPTY;
        return isErHigh(er) ? (
          <span data-er-high>
            <Pill tone="blue">{formatEr(er)}</Pill>
          </span>
        ) : (
          <span className="tabular-nums">{formatEr(er)}</span>
        );
      },
    },
    {
      id: "engagement",
      header: header("engagement", "Total Engagement"),
      size: 104,
      enableSorting: false,
      cell: ({ row }) => (
        <span className="tabular-nums">{formatCompact(row.original.engagement)}</span>
      ),
    },
    {
      id: "saves",
      header: header("saves", "Saves"),
      size: 72,
      enableSorting: false,
      cell: ({ row }) => <span className="tabular-nums">{count(row.original.saves)}</span>,
    },
    {
      id: "shares",
      header: header("shares", "Shares"),
      size: 72,
      enableSorting: false,
      cell: ({ row }) => <span className="tabular-nums">{count(row.original.shares)}</span>,
    },
    {
      id: "viralPerformance",
      meta: meta({ skeleton: SKELETON.wide }),
      header: header("viralPerformance", "Viral Performance"),
      size: 224,
      accessorFn: (r) => r.outlierMultiplier,
      cell: ({ row }) =>
        pending(row.original) ? (
          <Pending />
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="block px-4">
                {isViralHigh(row.original.outlierMultiplier) ? (
                  <Pill tone="purple">{viralLabel(row.original.outlierMultiplier)}</Pill>
                ) : (
                  <span className="whitespace-nowrap text-muted-foreground">
                    {viralLabel(row.original.outlierMultiplier)}
                  </span>
                )}
              </span>
            </TooltipTrigger>
            <TooltipContent>{viralTooltip(row.original.outlierMultiplier)}</TooltipContent>
          </Tooltip>
        ),
    },
    {
      id: "uploadDay",
      meta: meta({ skeleton: SKELETON.pill }),
      header: header("uploadDay", "Upload Date"),
      size: 100,
      accessorFn: (r) => r.uploadDay ?? "",
      cell: ({ row }) => (
        <div className="flex justify-center">
          <span className="whitespace-nowrap rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
            {formatDate(row.original.uploadDay)}
          </span>
        </div>
      ),
    },
    {
      id: "firstSeenAt",
      header: header("firstSeenAt", "First Tracked"),
      size: 112,
      enableSorting: false,
      cell: ({ row }) => formatDate(row.original.firstSeenAt.slice(0, 10)),
    },
    {
      id: "lastRefreshedAt",
      header: header("lastRefreshedAt", "Last Refreshed"),
      size: 128,
      enableSorting: false,
      cell: ({ row }) =>
        row.original.lastRefreshedAt ? (
          <span title={formatDate(row.original.lastRefreshedAt.slice(0, 10))}>
            {formatRelative(row.original.lastRefreshedAt, o.now)}
          </span>
        ) : (
          <Pending />
        ),
    },
    {
      id: "lengthSec",
      header: header("lengthSec", "Length"),
      size: 72,
      enableSorting: false,
      cell: ({ row }) =>
        row.original.lengthSec == null ? EMPTY : `${Math.round(row.original.lengthSec)}s`,
    },
    {
      id: "sound",
      header: header("sound", "Song"),
      size: 160,
      enableSorting: false,
      cell: ({ row }) => {
        const s = row.original.sound;
        if (!s.name) return EMPTY;
        return s.link ? (
          <a
            href={s.link}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="line-clamp-2 whitespace-normal hover:underline"
          >
            {s.name}
          </a>
        ) : (
          <span className="line-clamp-2 whitespace-normal">{s.name}</span>
        );
      },
    },
    {
      id: "tiktokShop",
      header: header("tiktokShop", "TikTok Shop Link"),
      size: 110,
      enableSorting: false,
      // The app posts no TikTok Shop videos; the collectors do not read shop links.
      cell: () => EMPTY,
    },
    {
      id: "hashtags",
      header: header("hashtags", "Hashtags"),
      size: 180,
      enableSorting: false,
      cell: ({ row }) => {
        const tags = hashtags(row.original.caption);
        return tags.length ? (
          <span className="line-clamp-2 whitespace-normal text-xs text-muted-foreground">
            {tags.join(" ")}
          </span>
        ) : (
          EMPTY
        );
      },
    },
    {
      id: "collections",
      header: header("collections", "Collections"),
      size: 160,
      enableSorting: false,
      cell: ({ row }) => {
        const names = row.original.collectionIds
          .map(o.collectionName)
          .filter((n): n is string => !!n);
        return names.length ? (
          <span className="line-clamp-2 whitespace-normal text-xs">{names.join(", ")}</span>
        ) : (
          EMPTY
        );
      },
    },
  ];
}
