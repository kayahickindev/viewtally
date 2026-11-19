import type { ReactNode } from "react";
import { AlertCircle, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// The list empty-state copy: All Videos' by default, All Accounts' with
// `list="accounts"`, and a collection's own tabs with `list` set to
// "collectionVideos" or "collectionAccounts", where the action adds content.
export const EMPTY_COPY = {
  filters: {
    title: "Nothing matches.",
    description:
      "No video fits these filters. Loosen or reset them, or track something new to fill the list.",
  },
  none: {
    title: "No videos yet.",
    description: "Track a video or an account to begin. It shows up here once you do.",
  },
  error: {
    title: "Couldn't load videos",
    description: "Something went wrong fetching this list.",
  },
} as const;

const ACCOUNT_FILTERS_COPY = {
  title: "Nothing matches.",
  description:
    "No account fits these filters. Loosen or reset them, or track something new to fill the list.",
} as const;

/** Each list's own filtered and get-started copy; the error copy is shared. */
const LIST_EMPTY_COPY = {
  videos: { filters: EMPTY_COPY.filters, none: EMPTY_COPY.none },
  accounts: {
    filters: ACCOUNT_FILTERS_COPY,
    none: {
      title: "No accounts yet.",
      description: "Track an account to begin. It shows up here once you do.",
    },
  },
  collectionVideos: {
    filters: EMPTY_COPY.filters,
    none: {
      title: "No videos yet.",
      description: "Add accounts or videos to this collection. They show up here once you do.",
    },
  },
  collectionAccounts: {
    filters: ACCOUNT_FILTERS_COPY,
    none: {
      title: "No accounts yet.",
      description: "Add accounts to this collection. They show up here once you do.",
    },
  },
} as const;

type EmptyList = keyof typeof LIST_EMPTY_COPY;

/** A collection's get-started action opens Add Content rather than tracking. */
const ADD_CONTENT_LABEL = "Add Content";

export type EmptyVariant = keyof typeof EMPTY_COPY;

/**
 * The list empty states. "filters" offers Reset Filters OR + Track; "none" is
 * the get-started state; "error" replaces "none" when the read failed, so a
 * broken read never tells the user to start tracking.
 */
export function EmptyState({
  variant = "none",
  list = "videos",
  title,
  description,
  onReset,
  onTrack,
  onRetry,
  trackLabel,
  icon,
  children,
  className,
}: {
  variant?: EmptyVariant;
  /** Whose copy: All Videos (default), All Accounts or a collection's tab. */
  list?: EmptyList;
  title?: string;
  description?: ReactNode;
  onReset?: () => void;
  onTrack?: () => void;
  onRetry?: () => void;
  trackLabel?: string;
  icon?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const copy = variant === "error" ? EMPTY_COPY.error : LIST_EMPTY_COPY[list][variant];
  const collection = list === "collectionVideos" || list === "collectionAccounts";
  // In a collection the get-started action adds content to it.
  const actionLabel =
    trackLabel ?? (collection && variant === "none" ? ADD_CONTENT_LABEL : "Track");
  // The empty state is type only: a 24px slate-700 title, the line
  // under it and text buttons in the brand colour. The error state keeps an
  // icon so a failed read never reads as "nothing here".
  const mark =
    icon ?? (variant === "error" ? <AlertCircle className="h-5 w-5 text-destructive" /> : null);
  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      data-testid={`empty-${variant}`}
      className={cn(
        "flex flex-col items-center justify-center gap-2 px-6 py-16 text-center",
        className,
      )}
    >
      {mark && (
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          {mark}
        </div>
      )}
      <div className="max-w-md space-y-2">
        {/* Balanced lines: no single word left alone on the last one. */}
        <h3 className="text-balance text-2xl font-semibold text-slate-700 dark:text-slate-200">
          {title ?? copy.title}
        </h3>
        <p className="text-balance text-sm text-muted-foreground">
          {description ?? copy.description}
        </p>
      </div>
      <div className="flex items-center gap-1 pt-6">
        {variant === "error" && onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        )}
        {variant === "filters" && onReset && (
          <Button variant="ghost" className={TEXT_BUTTON} onClick={onReset}>
            Reset Filters
          </Button>
        )}
        {variant === "filters" && onReset && onTrack && (
          <span className="text-xs text-slate-500 dark:text-slate-400">OR</span>
        )}
        {variant !== "error" && onTrack && (
          <Button variant="ghost" className={TEXT_BUTTON} onClick={onTrack}>
            <Plus className="h-4 w-4" />
            {actionLabel}
          </Button>
        )}
      </div>
      {children}
    </div>
  );
}

const TEXT_BUTTON = "h-10 px-5 text-primary hover:bg-primary/10 hover:text-primary";

/** The bottom-right red toast with Retry. */
export function showLoadError(what: string, retry?: () => void) {
  toast.error(`Couldn't load ${what}`, {
    id: `load-error-${what}`,
    description: EMPTY_COPY.error.description,
    // Ten seconds: long enough to reach Retry.
    duration: 10_000,
    action: retry ? { label: "Retry", onClick: retry } : undefined,
  });
}
