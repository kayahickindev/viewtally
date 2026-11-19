import type { CSSProperties } from "react";
import { formatCompact, formatLensFull } from "@/lib/tracking/format";
import { cn } from "@/lib/utils";

/**
 * One KPI card: title, grey range label top right, a large
 * compact value. The selected card gets the 2 px purple border and drives the
 * chart. A null value reads "-" (range cleared).
 *
 * `strip` is the Overview's measured card: 186 x 76, 12 px labels in
 * slate-600 and slate-400, a 24 px slate-600 value, purple-600 when selected
 * and blue-200 when it is the chart's comparison series.
 */
export function KpiTile({
  title,
  rangeLabel,
  value,
  selected = false,
  onSelect,
  strip = false,
  loading = false,
  compareColor,
  className,
}: {
  title: string;
  rangeLabel?: string;
  value: number | null;
  selected?: boolean | "compare";
  onSelect?: () => void;
  strip?: boolean;
  /** Strip only: a shimmer bar where the value lands. */
  loading?: boolean;
  /** Strip only: the comparison series' color for the card's border. */
  compareColor?: { light: string; dark: string };
  className?: string;
}) {
  if (strip) {
    const body = (
      <>
        <div className="flex items-start justify-between gap-2 text-xs font-medium">
          <span className="whitespace-nowrap text-slate-600 dark:text-slate-300">{title}</span>
          {/* slate-500 rather than slate-400, for 4.5:1 on white. */}
          {rangeLabel && (
            <span className="truncate whitespace-nowrap text-slate-500 dark:text-slate-400">
              {rangeLabel}
            </span>
          )}
        </div>
        {loading ? (
          <span
            className="mt-[18px] block h-6 w-20 animate-pulse rounded bg-slate-100 dark:bg-slate-800"
            data-testid="kpi-loading"
          />
        ) : (
          <span
            className="mt-[18px] block text-2xl font-medium leading-6 text-slate-600 tabular-nums dark:text-slate-200"
            title={value == null ? undefined : formatLensFull(value)}
          >
            {value == null ? "-" : formatCompact(value)}
          </span>
        )}
      </>
    );
    const cls = cn(
      "flex h-[76px] w-[186px] shrink-0 flex-col justify-start rounded-md border bg-card px-[9px] pt-[9px] text-left transition-colors",
      selected === true
        ? "border-2 border-purple-600 px-2 pt-2 dark:border-purple-400"
        : selected === "compare"
          ? "border-2 border-[var(--kpi-compare-light)] px-2 pt-2 dark:border-[var(--kpi-compare-dark)]"
          : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700",
      className,
    );
    if (!onSelect) return <div className={cls}>{body}</div>;
    return (
      <button
        type="button"
        aria-pressed={selected === true || selected === "compare"}
        data-selected={selected || undefined}
        onClick={onSelect}
        // A click must not scroll the strip to the focused card; the strip stays put.
        onMouseDown={(e) => e.preventDefault()}
        style={
          compareColor
            ? ({
                "--kpi-compare-light": compareColor.light,
                "--kpi-compare-dark": compareColor.dark,
              } as CSSProperties)
            : undefined
        }
        className={cls}
      >
        {body}
      </button>
    );
  }

  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        {rangeLabel && <span className="truncate text-xs text-muted-foreground">{rangeLabel}</span>}
      </div>
      <span
        className="mt-2 block text-2xl font-medium tabular-nums"
        title={value == null ? undefined : formatLensFull(value)}
      >
        {value == null ? "-" : formatCompact(value)}
      </span>
    </>
  );
  const cls = cn(
    "min-w-0 rounded-lg border bg-card p-3 text-left text-card-foreground transition-colors",
    selected ? "border-2 border-primary p-[11px]" : "border-border hover:border-primary/40",
    className,
  );
  if (!onSelect) return <div className={cls}>{body}</div>;
  return (
    <button type="button" aria-pressed={!!selected} onClick={onSelect} className={cls}>
      {body}
    </button>
  );
}
