import { useRef, useState, type RefObject } from "react";
import { ArrowDownUp, ArrowUpDown, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PanelBackdrop, usePanelOffsets } from "./data-table/panel";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface SortLevel {
  id: string;
  desc: boolean;
}

/** All Videos' sortable columns. */
export const VIDEO_SORT_COLUMNS = [
  { id: "account", label: "Account Name" },
  { id: "caption", label: "Caption" },
  { id: "views", label: "Views" },
  { id: "likes", label: "Likes" },
  { id: "comments", label: "Comments" },
  { id: "engagementRate", label: "Engagement Rate" },
  { id: "viralPerformance", label: "Viral Performance" },
  { id: "uploadDay", label: "Upload Date" },
] as const;

/** All Accounts' sortable columns. */
export const ACCOUNT_SORT_COLUMNS = [
  { id: "username", label: "Account Name" },
  { id: "videosTracked", label: "Videos Tracked" },
  { id: "views", label: "Total Views" },
  { id: "likes", label: "Total Likes" },
  { id: "comments", label: "Total Comments" },
  { id: "engagementRate", label: "Average Engagement Rate" },
  { id: "meanViews", label: "Average Views per Video" },
  { id: "percentOutperform10x", label: "Viral Performance Rate" },
  { id: "lastRefreshedAt", label: "Last Refreshed" },
] as const;

/**
 * "Multi-level Sorting": levels in priority order, each a
 * column and a direction; Add level, Remove Level, Reset all, Cancel and
 * Apply sorting. The trigger reads "Sort (n)". Levels are a draft until Apply.
 */
export function SortBuilder({
  columns,
  value,
  defaults,
  onApply,
  anchor,
  backdrop = false,
  triggerClassName,
}: {
  columns: readonly { id: string; label: string }[];
  value: readonly SortLevel[];
  defaults: readonly SortLevel[];
  onApply: (levels: SortLevel[]) => void;
  /** Open under this element instead of the trigger (All Videos: the header's right column). */
  anchor?: RefObject<HTMLElement | null>;
  /** Dim the page behind the panel. */
  backdrop?: boolean;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const offsets = usePanelOffsets(open, triggerRef, anchor);
  const [draft, setDraft] = useState<SortLevel[]>([...value]);
  const unused = columns.filter((c) => !draft.some((l) => l.id === c.id));
  const update = (i: number, patch: Partial<SortLevel>) =>
    setDraft((d) => d.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft([...value]);
      }}
    >
      {backdrop && <PanelBackdrop open={open} />}
      <PopoverTrigger asChild>
        {triggerClassName ? (
          <button type="button" ref={triggerRef} className={triggerClassName}>
            <ArrowUpDown className="h-3.5 w-3.5" />
            Sort ({value.length})
          </button>
        ) : (
          <Button ref={triggerRef} variant="outline" size="sm">
            <ArrowDownUp className="h-4 w-4" />
            Sort ({value.length})
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={offsets.sideOffset}
        alignOffset={offsets.alignOffset}
        avoidCollisions={!anchor}
        className={cn("w-[26rem] p-0", anchor && "rounded-lg shadow-xl")}
      >
        <div className="flex items-start justify-between gap-2 border-b border-border px-6 py-[18px]">
          <div>
            <p className="text-sm font-semibold">Multi-level Sorting</p>
            <p className="text-xs text-muted-foreground">
              Sort by multiple columns in priority order
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setOpen(false)}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 px-6 py-4">
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={!unused.length}
              onClick={() => setDraft((d) => [...d, { id: unused[0].id, desc: true }])}
            >
              <Plus className="h-4 w-4" />
              Add level
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={draft.length <= 1}
              onClick={() => setDraft((d) => d.slice(0, -1))}
            >
              <X className="h-4 w-4" />
              Remove Level
            </Button>
          </div>
          {draft.map((level, i) => (
            <div
              key={i}
              className="space-y-4 rounded-lg border border-border bg-slate-50 p-4 dark:bg-slate-900/60"
            >
              <p className="flex items-center gap-2 text-xs font-medium">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-200 text-xs dark:bg-slate-700">
                  {i + 1}
                </span>
                Sort Level {i + 1}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-2 text-xs text-muted-foreground">
                  Column
                  <Select value={level.id} onValueChange={(id) => update(i, { id })}>
                    <SelectTrigger
                      aria-label={`Sort level ${i + 1} column`}
                      className="h-8 bg-background text-xs text-foreground"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {columns
                        .filter((c) => c.id === level.id || !draft.some((l) => l.id === c.id))
                        .map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </label>
                <label className="flex flex-col gap-2 text-xs text-muted-foreground">
                  Direction
                  <Select
                    value={level.desc ? "desc" : "asc"}
                    onValueChange={(v) => update(i, { desc: v === "desc" })}
                  >
                    <SelectTrigger
                      aria-label={`Sort level ${i + 1} direction`}
                      className="h-8 bg-background text-xs text-foreground"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="asc">Ascending</SelectItem>
                      <SelectItem value="desc">Descending</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t border-border px-6 py-4">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground"
            onClick={() => setDraft([...defaults])}
          >
            Reset all
          </Button>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            {/* Apply sorting is near-black, not the brand purple. */}
            <Button
              size="sm"
              className="h-8 bg-slate-900 text-xs text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              onClick={() => {
                onApply(draft);
                setOpen(false);
              }}
            >
              Apply sorting
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
