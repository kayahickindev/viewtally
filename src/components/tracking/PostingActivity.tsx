import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { daysBetween } from "@/lib/tracking/metrics";
import { formatTooltipDate } from "@/lib/tracking/format";
import { cn } from "@/lib/utils";

const WEEKDAY_LETTER = ["S", "M", "T", "W", "T", "F", "S"];

/** "13 in week · 1.9/day", "54 in 27d · 2.0/day", or "No posts last week". */
export function postingSummary(total: number, perDay: number, days: number): string {
  if (days === 7 && total === 0) return "No posts last week";
  const span = days === 7 ? "in week" : `in ${days}d`;
  return `${total} ${span} · ${perDay.toFixed(1)}/day`;
}

/**
 * Posting Activity mini bars: one solid green bar per UTC day, height relative
 * to the busiest day, a grey stub for a day without posts, the weekday letters
 * underneath, and "13 in week / 1.9 /day" beside the bars ("No posts last week"
 * above the stubs of an empty week). `cells` comes from `postingActivity()`.
 */
export function PostingActivity({
  cells,
  total,
  perDay,
}: {
  cells: readonly (readonly [string, number])[];
  total: number;
  perDay: number;
}) {
  const max = Math.max(1, ...cells.map(([, c]) => c));
  const days = cells.length ? daysBetween(cells[0][0], cells[cells.length - 1][0]) + 1 : 0;
  const week = cells.length <= 7;
  const span = days === 7 ? "in week" : `in ${days}d`;
  return (
    <div
      className="inline-flex items-center gap-2.5"
      data-testid="posting-activity"
      aria-label={postingSummary(total, perDay, days)}
    >
      <div className="flex flex-col items-center gap-0.5">
        {days === 7 && total === 0 && (
          <span className="pb-1 text-[11px] leading-none text-muted-foreground">
            No posts last week
          </span>
        )}
        <div className={cn("flex h-[18px] items-end", week ? "gap-[5px]" : "gap-[2px]")}>
          {cells.map(([day, count]) => (
            <Tooltip key={day}>
              <TooltipTrigger asChild>
                <span
                  role="img"
                  aria-label={`${formatTooltipDate(day)} · ${count} post${count === 1 ? "" : "s"}`}
                  className={cn("flex h-full flex-col justify-end", week ? "w-[15px]" : "w-1.5")}
                >
                  <span
                    className={cn(
                      "block w-full rounded-t-[3px]",
                      count ? "bg-green-500" : "bg-gray-300 dark:bg-gray-600",
                    )}
                    style={{ height: count ? `${Math.max(25, (count / max) * 100)}%` : "3px" }}
                  />
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {formatTooltipDate(day)} &middot; {count} post{count === 1 ? "" : "s"}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        {week && (
          <div className="flex gap-[5px] text-[9px] leading-none text-muted-foreground">
            {cells.map(([day]) => (
              <span key={day} className="w-[15px] text-center">
                {WEEKDAY_LETTER[new Date(`${day}T00:00:00Z`).getUTCDay()]}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-col whitespace-nowrap text-xs leading-4">
        <span className="border-b border-border pb-0.5">
          <span className="font-semibold text-green-700 dark:text-green-500">{total}</span>{" "}
          <span className="text-muted-foreground">{span}</span>
        </span>{" "}
        <span className="pt-0.5">
          <span className="font-semibold text-foreground">{perDay.toFixed(1)}</span>{" "}
          <span className="text-muted-foreground">/day</span>
        </span>
      </div>
    </div>
  );
}
