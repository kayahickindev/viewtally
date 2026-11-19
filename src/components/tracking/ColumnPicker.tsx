import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface ColumnGroup {
  name: string;
  columns: readonly { id: string; label: string; description?: string }[];
}

/** All Videos' Add Columns catalog. */
export const VIDEO_COLUMN_GROUPS: readonly ColumnGroup[] = [
  {
    name: "Video",
    columns: [
      { id: "account", label: "Account Name" },
      { id: "platform", label: "Platform" },
      { id: "thumbnail", label: "Thumbnail", description: "The video's cover image" },
      { id: "caption", label: "Caption" },
    ],
  },
  { name: "Virality", columns: [{ id: "viralPerformance", label: "Viral Performance" }] },
  {
    name: "Views",
    columns: [
      { id: "views", label: "Views" },
      {
        id: "day30",
        label: "Views at Day 30",
        description: "Each video's count at the end of its upload day + 30, the number payouts use",
      },
      { id: "increase1d", label: "View Growth (24h)" },
      { id: "increase7d", label: "View Growth (7d)" },
      { id: "increase14d", label: "View Growth (14d)" },
      { id: "increase30d", label: "View Growth (30d)" },
    ],
  },
  {
    name: "Engagement",
    columns: [
      { id: "engagementRate", label: "Engagement Rate" },
      { id: "engagement", label: "Total Engagement" },
      { id: "likes", label: "Likes", description: "Likes the video has received" },
      { id: "comments", label: "Comments", description: "Comments the video has received" },
      { id: "saves", label: "Saves" },
      { id: "shares", label: "Shares" },
    ],
  },
  {
    name: "Metadata",
    columns: [
      { id: "uploadDay", label: "Upload Date", description: "The day the video was posted" },
      { id: "firstSeenAt", label: "First Tracked" },
      { id: "lastRefreshedAt", label: "Last Refreshed" },
      { id: "lengthSec", label: "Length" },
      { id: "sound", label: "Song" },
      { id: "tiktokShop", label: "TikTok Shop Link" },
      { id: "hashtags", label: "Hashtags" },
    ],
  },
  { name: "Grouping", columns: [{ id: "collections", label: "Collections" }] },
];

/** All Videos' default visible columns. */
export const VIDEO_DEFAULT_COLUMNS = [
  "account",
  "platform",
  "thumbnail",
  "caption",
  "views",
  "likes",
  "comments",
  "engagementRate",
  "viralPerformance",
  "uploadDay",
] as const;

/**
 * The table's "+" Add Columns panel: columns grouped with counts, Add Custom
 * Column at the top, Reset, All and Apply Changes at the bottom. Picks are a
 * draft until Apply.
 */
/** Columns that are always shown: Account Name is greyed out and cannot be unticked. */
const LOCKED = new Set(["account", "username"]);

export function ColumnPicker({
  groups,
  value,
  defaults,
  onApply,
  variant = "ghost",
  onOpen,
}: {
  groups: readonly ColumnGroup[];
  value: readonly string[];
  defaults: readonly string[];
  onApply: (visible: string[]) => void;
  /** "floating": a white bordered "+" over the table's right edge. */
  variant?: "ghost" | "floating";
  /** Called on open; All Videos scrolls the table to its end. */
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([...value]);
  const all = groups.flatMap((g) => g.columns.map((c) => c.id));
  const changed = [...draft].sort().join() !== [...value].sort().join();
  const toggle = (id: string) =>
    setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setDraft([...value]);
          onOpen?.();
        }
      }}
    >
      <PopoverTrigger asChild>
        {variant === "floating" ? (
          <button
            type="button"
            aria-label="Add Columns"
            className={cn(
              "inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border text-xs font-medium shadow-sm",
              open
                ? "border-primary bg-primary px-3 text-primary-foreground dark:border-purple-600 dark:bg-purple-600"
                : "w-9 border-border bg-background text-primary hover:bg-muted",
            )}
          >
            <Plus className="h-4 w-4" />
            {open && "Add Column"}
          </button>
        ) : (
          <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Add Columns">
            <Plus className="h-4 w-4" />
          </Button>
        )}
      </PopoverTrigger>
      {/* The panel: 360 px, a card per group, Account Name locked,
          Apply Changes enabled only once something changed. */}
      <PopoverContent align="end" className="w-[360px] p-0">
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <p className="text-sm font-semibold">Add Columns</p>
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <span>
                  <Button variant="outline" size="sm" className="h-8 text-xs" disabled>
                    Add Custom Column
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>Custom columns come later</TooltipContent>
            </Tooltip>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setOpen(false)}
              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="max-h-[400px] space-y-2 overflow-y-auto p-2">
          {groups.map((g) => (
            <div
              key={g.name}
              role="group"
              aria-label={g.name}
              className="rounded-lg border border-border px-4 py-3"
            >
              <p className="mb-1 flex items-center gap-2 text-xs font-semibold">
                {g.name}
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {g.columns.length}
                </span>
              </p>
              {g.columns.map((c) => {
                const locked = LOCKED.has(c.id);
                return (
                  <label
                    key={c.id}
                    className={cn(
                      "flex h-9 items-center gap-2.5 text-xs",
                      locked ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer",
                    )}
                    title={c.description}
                  >
                    <Checkbox
                      checked={locked || draft.includes(c.id)}
                      disabled={locked}
                      onCheckedChange={() => toggle(c.id)}
                      // Locked and ticked: slate in dark, where half-strength purple turns muddy.
                      className="dark:data-[state=checked]:disabled:border-slate-500 dark:data-[state=checked]:disabled:bg-slate-500"
                    />
                    {c.label}
                  </label>
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border p-3">
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setDraft([...defaults])}
            >
              Reset
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setDraft(all)}
            >
              All
            </Button>
          </div>
          <Button
            size="sm"
            className="h-8 text-xs"
            disabled={!changed}
            onClick={() => {
              // Keep the catalog's order, whatever order the boxes were ticked in.
              onApply(all.filter((id) => draft.includes(id) || LOCKED.has(id)));
              setOpen(false);
            }}
          >
            Apply Changes
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
