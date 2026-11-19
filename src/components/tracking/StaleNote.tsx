// "last read Nh ago" under a row whose numbers are old: our own
// last read is more than 12 hours back, or the account is paused, so its
// counts have stopped moving. A row read within the 12 hours shows nothing.

import { cn } from "@/lib/utils";

const STALE_AFTER_HOURS = 12;

/** The label, or null when the row is fresh, never read, or read in the future. */
export function staleLabel(
  lastRefreshedAt: string | null | undefined,
  paused: boolean,
  now: Date,
): string | null {
  if (!lastRefreshedAt) return null;
  const ms = now.getTime() - new Date(lastRefreshedAt).getTime();
  if (Number.isNaN(ms) || ms < 0) return null;
  if (!paused && ms <= STALE_AFTER_HOURS * 3_600_000) return null;
  const hours = Math.floor(ms / 3_600_000);
  return hours < 48 ? `last read ${hours}h ago` : `last read ${Math.floor(hours / 24)}d ago`;
}

export function StaleNote({
  lastRefreshedAt,
  paused = false,
  now,
  className,
}: {
  lastRefreshedAt: string | null | undefined;
  paused?: boolean;
  now: Date;
  className?: string;
}) {
  const label = staleLabel(lastRefreshedAt, paused, now);
  if (!label) return null;
  return (
    <span
      className={cn(
        "block whitespace-nowrap text-[11px] font-normal leading-4 text-amber-600 dark:text-amber-400",
        className,
      )}
      title={paused ? "Paused: not read until it is resumed" : undefined}
      data-testid="stale-note"
    >
      {label}
    </span>
  );
}
