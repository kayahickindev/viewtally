import { cn } from "@/lib/utils";
import { formatCompact } from "@/lib/tracking/metrics";
import { formatDate, formatMoney } from "@/lib/tracking/format";
import type { MonthSummary, Program } from "@/lib/tracking/payouts/types";

export const money = (cents: number | null | undefined) =>
  formatMoney(cents == null ? null : cents / 100);

/** The one bonus program, read-only: its tiers and its window. */
export function ProgramCard({ program }: { program: Program }) {
  return (
    <section
      className="rounded-2xl border bg-card p-4"
      data-testid="program-card"
      aria-label="Bonus program"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">{program.name}</h2>
        <span className="text-xs text-muted-foreground">Bonus only · {program.currency}</span>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Each video earns the single highest milestone its views reach within{" "}
        {program.bonusWindowDays} days of posting, never stacked.
        {program.postedOnOrAfter &&
          ` Only videos posted on or after ${formatDate(program.postedOnOrAfter)}.`}{" "}
        Bonuses for a month's videos are paid on the 1st of the month after next.
      </p>
      <ol className="mt-3 grid grid-cols-3 gap-1.5 text-sm sm:grid-cols-5 xl:grid-cols-9">
        {program.milestones.map((m) => (
          <li
            key={m.views}
            data-testid="tier"
            className="flex flex-col rounded-lg bg-muted/70 px-2.5 py-1.5"
          >
            <span className="text-xs text-muted-foreground">{formatCompact(m.views)} views</span>
            <span className="font-medium tabular-nums">{money(m.cents)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function monthNote(m: MonthSummary): string {
  if (m.openWindows > 0)
    return `${m.openWindows} ${m.openWindows === 1 ? "window" : "windows"} open until ${formatDate(m.lastWindowEnd)}`;
  return `Pays ${formatDate(m.paysOn)}`;
}

/** Calendar posting months (the 1st to the last day, by UTC upload day), newest first; a month opens its ledger below. */
export function MonthList({
  months,
  selected,
  onSelect,
}: {
  months: MonthSummary[];
  selected: string;
  onSelect?: (week: string) => void;
}) {
  return (
    // Phones get a two-up grid so no month card is cut at the edge.
    <nav
      aria-label="Posting months"
      className="grid grid-cols-2 gap-2 pb-1 sm:flex sm:overflow-x-auto"
    >
      {months.map((m) => {
        const on = m.month === selected;
        return (
          <button
            key={m.month}
            type="button"
            data-testid="month-item"
            data-selected={on || undefined}
            aria-current={on ? "true" : undefined}
            onClick={() => onSelect?.(m.week)}
            className={cn(
              "flex min-w-0 flex-col gap-0.5 rounded-xl sm:min-w-[13rem] border px-3 py-2 text-left text-sm transition-colors",
              on ? "border-primary bg-card shadow-sm" : "bg-muted/50 hover:bg-card",
            )}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{m.name}</span>
              <span className="font-semibold tabular-nums">{money(m.bonusCents)}</span>
            </span>
            {/* The calendar month by upload day, UTC, not a week-aligned period. */}
            <span className="text-xs text-muted-foreground" data-testid="month-range">
              {m.range}
              {m.current && " · Current month"}
            </span>
            <span className="text-xs text-muted-foreground">
              {m.posts} posts · {m.earningPosts} earning
            </span>
            <span className="text-xs text-muted-foreground">{monthNote(m)}</span>
            {m.unconfirmed > 0 && (
              <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
                {m.unconfirmed} unconfirmed
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
