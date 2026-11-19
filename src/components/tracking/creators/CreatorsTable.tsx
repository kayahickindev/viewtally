import type { ReactNode } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatCompact } from "@/lib/tracking/metrics";
import {
  EMPTY,
  formatDate,
  formatFull,
  PLATFORM_ORDER,
  type Platform,
} from "@/lib/tracking/format";
import type { CreatorRow } from "@/lib/tracking/payouts/types";
import { PlatformIcon } from "../PlatformIcon";
import { money } from "./ProgramPanel";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

function Head({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <th
      scope="col"
      className={cn(
        "whitespace-nowrap border-b px-3 py-2 text-left text-xs font-normal text-muted-foreground",
        className,
      )}
    >
      {children}
    </th>
  );
}

/** The per-video ledger behind a creator's month: day-30 views, tier, bonus. */
function MilestoneBreakdown({ row, monthLabel }: { row: CreatorRow; monthLabel: string }) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="group flex flex-col items-start text-left"
              aria-label={`Milestone breakdown for ${row.creator.name}`}
              data-testid="milestone-cell"
            >
              <span className="flex items-center gap-1 font-medium tabular-nums text-foreground">
                {money(row.bonusCents)}
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground group-data-[state=open]:rotate-180" />
              </span>
              {row.unconfirmed > 0 && (
                <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  {row.unconfirmed} unconfirmed
                </span>
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Click to see each video's day-30 views and milestone.</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        className="w-[min(34rem,calc(100vw-2rem))] p-0"
        data-testid="milestone-breakdown"
      >
        <div className="border-b px-4 py-3">
          <p className="text-sm font-semibold">
            {row.creator.name} · {monthLabel}
          </p>
          <p className="text-xs text-muted-foreground">
            {row.posts} videos · {row.earningPosts} reached a milestone · {money(row.bonusCents)}
            {row.openWindows > 0 && ` · ${row.openWindows} still in their 30-day window`}
            {row.unconfirmed > 0 && ` · ${row.unconfirmed} unconfirmed`}
          </p>
        </div>
        <ul className="max-h-80 divide-y overflow-y-auto">
          {row.lines.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">
              No videos posted this month.
            </li>
          )}
          {row.lines.map((l) => (
            <li
              key={l.videoId}
              className={cn(
                "flex items-center gap-3 px-4 py-2 text-sm",
                !l.eligible && "opacity-60",
              )}
            >
              <PlatformIcon platform={l.platform as Platform} size={22} />
              <div className="min-w-0 flex-1">
                <a
                  href={l.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block truncate hover:underline"
                >
                  {l.caption?.split("\n")[0] || `@${l.handle}`}
                </a>
                <p className="text-xs text-muted-foreground">
                  @{l.handle} · Posted {formatDate(l.uploadDay)} ·{" "}
                  {l.unconfirmed ? (
                    <span className="font-medium text-amber-700 dark:text-amber-300">
                      day 30 not confirmed:{" "}
                      {l.capturedAt
                        ? `last read ${formatDate(l.capturedAt.slice(0, 10))}`
                        : "no read yet"}
                    </span>
                  ) : l.windowOpen ? (
                    `to date, window ends ${formatDate(l.windowEnd)}`
                  ) : (
                    "day 30"
                  )}
                  {!l.eligible && " · before the program's start"}
                </p>
              </div>
              <div className="text-right">
                <p
                  className="tabular-nums"
                  title={l.method === "missing" ? "No reading yet" : `Read: ${l.method}`}
                >
                  {l.views == null ? EMPTY : `${formatFull(l.views)} views`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {l.milestone ? `${formatCompact(l.milestone.views)} milestone` : "No milestone"}
                </p>
              </div>
              <span className="w-20 text-right font-medium tabular-nums">
                {money(l.milestoneCents)}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The month's creators: posts, day-30 views and milestone bonus. */
export function CreatorsTable({
  rows,
  monthLabel,
  onEdit,
}: {
  rows: CreatorRow[];
  monthLabel: string;
  /** Absent for anyone but an admin: no pencil. */
  onEdit?: (row: CreatorRow) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full min-w-[760px] border-collapse text-sm" data-testid="creators-table">
        <thead>
          <tr>
            <Head className="min-w-[18rem]">Creator</Head>
            <Head>Videos posted</Head>
            <Head>Reached a milestone</Head>
            <Head>Day-30 views</Head>
            <Head>Milestone bonus</Head>
            <Head>Windows</Head>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const platforms = PLATFORM_ORDER.filter((p) =>
              r.creator.accounts.some((a) => a.platform === p),
            );
            return (
              <tr
                key={r.creator.id}
                className={cn(
                  // Middle: the numbers line up with the creator's name.
                  "border-b align-middle last:border-0",
                  !r.active && "text-muted-foreground",
                )}
                data-testid="creator-row"
              >
                <td className="px-3 py-3">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground">
                      {initials(r.creator.name)}
                    </span>
                    <div className="min-w-[6.5rem] flex-1">
                      <p className="truncate font-medium" title={r.creator.name}>
                        {r.creator.name}
                      </p>
                      {!r.active && (
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px]">
                          Off-boarded
                        </span>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="flex gap-0.5">
                        {platforms.map((p) => (
                          <PlatformIcon key={p} platform={p} size={16} />
                        ))}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {r.creator.accounts.length}{" "}
                        {r.creator.accounts.length === 1 ? "account" : "accounts"}
                      </span>
                    </div>
                    {onEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label={`Edit creator ${r.creator.name}`}
                        onClick={() => onEdit(r)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </td>
                <td className="px-3 py-3 tabular-nums">{r.posts}</td>
                <td className="px-3 py-3 tabular-nums">{r.earningPosts}</td>
                <td className="px-3 py-3 tabular-nums">{formatFull(r.views)}</td>
                <td className="px-3 py-3">
                  <MilestoneBreakdown row={r} monthLabel={monthLabel} />
                </td>
                <td className="px-3 py-3 text-xs text-muted-foreground">
                  {r.openWindows > 0 ? `${r.openWindows} open` : r.posts ? "All closed" : EMPTY}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
