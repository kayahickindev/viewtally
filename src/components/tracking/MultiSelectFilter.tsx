import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

// A drawn box, not a Checkbox: a button inside each option is a nested control
// (axe nested-interactive). The option carries the state as aria-checked; cmdk
// keeps aria-selected for the highlighted row.
function Box({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      data-state={checked ? "checked" : "unchecked"}
      className={cn("grid h-4 w-4 shrink-0 place-content-center border shadow-sm", BOX)}
    >
      {checked && <Check className="h-4 w-4" />}
    </span>
  );
}

const BOX =
  "rounded-[3px] border-slate-400 data-[state=checked]:border-slate-900 data-[state=checked]:bg-slate-900 data-[state=checked]:text-white dark:border-slate-500 dark:data-[state=checked]:border-slate-100 dark:data-[state=checked]:bg-slate-100 dark:data-[state=checked]:text-slate-900";

export interface MultiSelectOption {
  value: string;
  label: string;
  /** Grey suffix, e.g. "[18 videos]" for individually tracked sets. */
  hint?: string;
  icon?: ReactNode;
}

/**
 * The trigger text: the placeholder when nothing is picked (all), else one
 * label or a count. A filter whose empty pick means all reads the share,
 * "25/26 accounts", as on the Overview.
 */
export function multiSelectLabel(
  options: readonly MultiSelectOption[],
  value: readonly string[],
  placeholder: string,
  share = false,
): string {
  if (!value.length) return placeholder;
  if (value.length === 1) return options.find((o) => o.value === value[0])?.label ?? placeholder;
  if (share && options.length) {
    const noun = placeholder.replace(/^(All|Select)\s+/i, "").toLowerCase();
    return `${value.length}/${options.length} ${noun}`;
  }
  return `${value.length} selected`;
}

/**
 * The filter bar multi-select: searchable, Select All, one
 * checkbox per option, "Clear n selected" and Apply. With `confirm` the
 * picks are a draft until Apply; without it every click applies at once
 * (Select Collections). An empty selection means "all", and the chip's ×
 * clears back to it.
 */
export function MultiSelectFilter({
  options,
  value,
  onChange,
  placeholder,
  searchPlaceholder = "Search...",
  confirm = true,
  clearable = true,
  emptyMeansAll = false,
  compact = false,
  upDown = false,
  className,
}: {
  options: readonly MultiSelectOption[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  searchPlaceholder?: string;
  confirm?: boolean;
  clearable?: boolean;
  /**
   * The Overview's filters: no pick means every option, so the list opens
   * with every box ticked ("Clear 26 selected") and picking them all again
   * applies as "all".
   */
  emptyMeansAll?: boolean;
  /** The Overview filter bar's 28 px chip: label | × | chevron. */
  compact?: boolean;
  /** A form select's up-and-down chevrons, as the Track dialog's collections picker. */
  upDown?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const expand = (v: readonly string[]) =>
    emptyMeansAll && !v.length ? options.map((o) => o.value) : [...v];
  const collapse = (v: string[]) =>
    emptyMeansAll && options.length > 0 && options.every((o) => v.includes(o.value)) ? [] : v;
  const [draft, setDraft] = useState<string[]>(() => expand(value));
  const picked = confirm ? draft : value;
  const pickedSet = useMemo(() => new Set(picked), [picked]);
  const allPicked = options.length > 0 && options.every((o) => pickedSet.has(o.value));

  const set = (next: string[]) => (confirm ? setDraft(next) : onChange(next));
  const toggle = (v: string) =>
    set(pickedSet.has(v) ? picked.filter((p) => p !== v) : [...picked, v]);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(expand(value));
      }}
    >
      <div
        className={cn(
          "inline-flex items-center rounded-md border border-input bg-background",
          compact ? "h-7 text-xs font-medium" : "h-8 text-sm",
          className,
        )}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-full min-w-0 flex-1 items-center gap-2 text-left",
              compact ? "pl-3.5 pr-2.5" : "px-3",
            )}
            aria-label={placeholder}
          >
            <span
              className={cn(
                "truncate",
                !value.length && (!compact || !clearable) && "text-muted-foreground",
              )}
            >
              {multiSelectLabel(options, value, placeholder, emptyMeansAll)}
            </span>
            {!compact && (!clearable || !value.length) ? (
              upDown ? (
                <ChevronsUpDown className="ml-auto h-3.5 w-3.5 shrink-0 text-slate-500" />
              ) : (
                <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-slate-400" />
              )
            ) : null}
            {compact && !clearable && (
              <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-slate-400" />
            )}
          </button>
        </PopoverTrigger>
        {compact && clearable ? (
          <>
            <button
              type="button"
              onClick={() => onChange([])}
              disabled={!value.length}
              aria-label={`Clear ${placeholder}`}
              className="flex h-full w-8 items-center justify-center border-l border-input text-slate-500 hover:text-foreground disabled:hover:text-slate-500 dark:text-slate-400"
            >
              <X className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-hidden
              onClick={() => {
                if (!open) setDraft(expand(value));
                setOpen(!open);
              }}
              className="flex h-full w-8 items-center justify-center border-l border-input text-slate-400"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          </>
        ) : (
          clearable &&
          value.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              aria-label={`Clear ${placeholder}`}
              className="flex h-full items-center border-l border-input px-2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )
        )}
      </div>
      <PopoverContent
        className={cn("p-0", compact && clearable ? "w-[315px]" : "w-[232px]")}
        align="start"
      >
        <Command
          className={cn(
            // The same list on every page: a bordered search with a blue focus
            // ring, 11 px rows, square near-black checkboxes.
            "[&_[cmdk-input-wrapper]]:border-b-0 [&_[cmdk-input-wrapper]]:px-2 [&_[cmdk-input-wrapper]]:pt-2 [&_[cmdk-input]]:h-7 [&_[cmdk-input]]:rounded-md [&_[cmdk-input]]:border [&_[cmdk-input]]:border-slate-200 [&_[cmdk-input]]:px-2 [&_[cmdk-input]]:text-[11px] [&_[cmdk-input]]:focus:border-blue-500 [&_[cmdk-input]]:focus:ring-2 [&_[cmdk-input]]:focus:ring-blue-500/30 dark:[&_[cmdk-input]]:border-slate-700 [&_[cmdk-item]]:py-2 [&_[cmdk-item]]:text-[11px]",
          )}
        >
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList className="max-h-72">
            <CommandEmpty>No results.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__select_all__"
                aria-checked={allPicked}
                onSelect={() => set(allPicked ? [] : options.map((o) => o.value))}
              >
                <Box checked={allPicked} />
                Select All
              </CommandItem>
              {options.map((o) => (
                <CommandItem
                  key={o.value}
                  value={`${o.label} ${o.hint ?? ""}`}
                  aria-checked={pickedSet.has(o.value)}
                  onSelect={() => toggle(o.value)}
                >
                  <Box checked={pickedSet.has(o.value)} />
                  {o.icon}
                  <span className="truncate">
                    {o.label}
                    {compact && o.hint && ` ${o.hint}`}
                  </span>
                  {!compact && o.hint && (
                    <span className="ml-auto text-xs text-muted-foreground">{o.hint}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
          {confirm && compact && (
            <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5">
              <button
                type="button"
                disabled={!draft.length}
                onClick={() => setDraft([])}
                className="text-xs font-medium text-red-600 disabled:text-muted-foreground dark:text-red-400"
              >
                Clear {draft.length} selected
              </button>
              <button
                type="button"
                onClick={() => {
                  onChange(collapse(draft));
                  setOpen(false);
                }}
                className="h-6 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                Apply
              </button>
            </div>
          )}
          {confirm && !compact && (
            <div className="flex items-center justify-between gap-2 border-t border-border p-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={!draft.length}
                onClick={() => setDraft([])}
              >
                Clear {draft.length} selected
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  onChange(collapse(draft));
                  setOpen(false);
                }}
              >
                Apply
              </Button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
