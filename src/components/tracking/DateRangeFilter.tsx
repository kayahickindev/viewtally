import { useState } from "react";
import type { DateRange } from "react-day-picker";
import {
  Calendar as CalendarIcon,
  CalendarDays,
  Check,
  ChevronDown,
  Settings,
  X,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatDate, toDay } from "@/lib/tracking/format";
import {
  matchPreset,
  presetRange,
  PRESET_LABEL,
  QUICK_PRESETS,
  RELATIVE_PRESETS,
  type RelativePreset,
} from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";

export interface DayRange {
  from: string;
  to: string;
}

// The calendar works in local Dates; our days are UTC strings. Build the local
// Date from the day's parts so a day never shifts across a timezone.
export function dayToLocalDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function localDateToDay(date: Date): string {
  return toDay(new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())));
}

// The range fill on both calendars: a slate-800 start, slate-100 days between
// and a slate-500 end.
const RANGE_FILL =
  "[&_[data-range-end=true]]:!bg-slate-500 [&_[data-range-end=true]]:!text-white [&_[data-range-middle=true]]:!bg-slate-100 [&_[data-range-middle=true]]:!text-slate-900 [&_[data-range-start=true]]:!bg-slate-800 [&_[data-range-start=true]]:!text-white dark:[&_[data-range-middle=true]]:!bg-slate-800 dark:[&_[data-range-middle=true]]:!text-slate-100 dark:[&_[data-range-start=true]]:!bg-slate-100 dark:[&_[data-range-start=true]]:!text-slate-900 dark:[&_[data-range-end=true]]:!bg-slate-500";

// The month on both calendars: a 28 px caption, bold 28 px chevrons, 14 px
// weekdays and no fill on today.
const MONTH_CLASSES = {
  month: "flex w-full flex-col gap-2",
  month_caption: "flex h-7 w-full items-center justify-center pt-1",
  nav: "absolute inset-x-0 top-0 flex w-full items-center justify-between",
  button_previous: cn(buttonVariants({ variant: "ghost" }), "size-7 p-0"),
  button_next: cn(buttonVariants({ variant: "ghost" }), "size-7 p-0"),
  // A 9 x 16 px chevron path: lucide's at 28 px.
  chevron: "!size-7 text-slate-950 dark:text-slate-50",
  caption_label: "text-base font-medium select-none",
  weekday: "w-10 select-none text-sm font-normal text-muted-foreground",
  today: "",
};

export const CALENDAR_TITLE = "Only show videos uploaded in date range";
/** Every day in tracking runs midnight to midnight UTC. */
export const UTC_NOTE = "Days run in UTC.";

/** The one quiet line under each calendar that says which day a date means. */
function UtcNote({ className }: { className?: string }) {
  return (
    <p
      className={cn("text-[11px] leading-4 text-muted-foreground", className)}
      data-testid="utc-note"
    >
      {UTC_NOTE}
    </p>
  );
}
/** All Accounts' switch on the lens calendar (the `uploadedOnly` search param). */
export const ACCOUNTS_UPLOADED_TITLE =
  "Base account stats only on videos uploaded within the selected dates";

function RangeCalendar({
  value,
  onApply,
  quickPresets,
  onSaveDefault,
  today,
  uploadedOnly,
}: {
  value: DayRange | null;
  onApply: (r: DayRange | null, uploadedOnly?: boolean) => void;
  quickPresets: boolean;
  onSaveDefault?: (r: DayRange) => void;
  today: string;
  /** The uploaded-in-range switch (the Overview's, or All Accounts' on the lens); undefined hides it. */
  uploadedOnly?: boolean;
}) {
  const [onlyUploaded, setOnlyUploaded] = useState(uploadedOnly ?? false);
  const [draft, setDraft] = useState<DateRange | undefined>(
    value ? { from: dayToLocalDate(value.from), to: dayToLocalDate(value.to) } : undefined,
  );
  const draftRange: DayRange | null =
    draft?.from && draft.to
      ? { from: localDateToDay(draft.from), to: localDateToDay(draft.to) }
      : draft?.from
        ? { from: localDateToDay(draft.from), to: localDateToDay(draft.from) }
        : null;
  if (uploadedOnly !== undefined && !quickPresets) {
    // The Overview calendar: the
    // title with its switch, one month with 33 px days, then Reset and Apply
    // full width. Apply stays grey until something changed.
    const changed =
      onlyUploaded !== uploadedOnly ||
      draftRange?.from !== value?.from ||
      draftRange?.to !== value?.to;
    return (
      <div className="w-[304px]" data-testid="range-calendar">
        <label className="flex items-start justify-between gap-3 border-b border-border p-4 text-xs font-medium text-slate-700 dark:text-slate-300">
          {CALENDAR_TITLE}
          <Switch
            checked={onlyUploaded}
            onCheckedChange={setOnlyUploaded}
            aria-label={CALENDAR_TITLE}
            className="mt-0.5 h-4 w-7 [&>span]:h-3 [&>span]:w-3 [&>span]:data-[state=checked]:translate-x-3 dark:data-[state=unchecked]:bg-slate-600 dark:[&>span]:bg-slate-100"
          />
        </label>
        <Calendar
          mode="range"
          selected={draft}
          onSelect={setDraft}
          defaultMonth={draft?.from ?? dayToLocalDate(today)}
          disabled={{ after: dayToLocalDate(today) }}
          today={dayToLocalDate(today)}
          className={cn(
            "mx-auto w-fit px-3 py-3 [--cell-size:2.5rem] [&_[data-day]]:text-sm",
            RANGE_FILL,
          )}
          classNames={MONTH_CLASSES}
        />
        <UtcNote className="px-4 pb-3 text-center" />
        <div className="grid grid-cols-[96px_1fr] gap-2 border-t border-border p-4">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 text-xs text-slate-500 dark:text-slate-400"
            onClick={() => setDraft(undefined)}
          >
            Reset
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-9 text-sm enabled:bg-slate-900 enabled:text-white enabled:hover:bg-slate-800 dark:enabled:bg-slate-100 dark:enabled:text-slate-900"
            disabled={!changed}
            onClick={() => onApply(draftRange, onlyUploaded)}
          >
            Apply
          </Button>
        </div>
      </div>
    );
  }
  if (quickPresets) {
    // The lens calendar: Quick Presets as a row of
    // chips on top, one month with 40 px days, then Reset and Apply. Apply
    // turns near-black once a range is picked.
    return (
      <div className="w-[334px]" data-testid="range-calendar">
        {uploadedOnly !== undefined && (
          // The Accounts row: 63 px, 12/15 px slate-600 text held to
          // 220 px, a 28 x 16 switch that turns green-500, and a 5% tint while it is on.
          <label className="flex cursor-pointer items-center justify-between gap-4 border-b border-border p-4 has-[[data-state=checked]]:bg-slate-900/5 dark:has-[[data-state=checked]]:bg-slate-100/5">
            <span className="max-w-[220px] text-xs font-medium leading-[15px] text-slate-600 dark:text-slate-300">
              {ACCOUNTS_UPLOADED_TITLE}
            </span>
            <Switch
              checked={onlyUploaded}
              onCheckedChange={setOnlyUploaded}
              aria-label={ACCOUNTS_UPLOADED_TITLE}
              className="h-4 w-7 border px-0.5 shadow-inner data-[state=checked]:bg-green-500 data-[state=unchecked]:bg-slate-300 dark:data-[state=unchecked]:bg-slate-600 [&>span]:h-3 [&>span]:w-3 [&>span]:bg-white [&>span]:shadow-md [&>span]:data-[state=checked]:translate-x-3"
            />
          </label>
        )}
        <div className="border-b border-border p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Quick Presets
            </span>
            {onSaveDefault && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!draftRange}
                onClick={() => draftRange && onSaveDefault(draftRange)}
                aria-label="Save as Default"
                title="Save as Default"
                // The words show once a range is picked; the gear always.
                className="h-8 w-auto min-w-8 gap-2 px-2 text-[11px] font-medium text-slate-500 disabled:opacity-70 dark:text-slate-400"
              >
                {draftRange && <span>Save as Default</span>}
                <Settings className="h-4 w-4" />
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            {QUICK_PRESETS.map((p) => (
              <Button
                key={p}
                variant="outline"
                size="sm"
                className="h-8 flex-1 px-2 text-xs font-medium"
                onClick={() => {
                  const r = presetRange(p, today);
                  setDraft({ from: dayToLocalDate(r.from), to: dayToLocalDate(r.to) });
                }}
              >
                {PRESET_LABEL[p]}
              </Button>
            ))}
          </div>
        </div>
        {/* The month: 40 px days at 14 px, 14 px weekdays, dark
            16 px chevrons, and no fill on today. */}
        <Calendar
          mode="range"
          selected={draft}
          onSelect={setDraft}
          defaultMonth={draft?.from ?? dayToLocalDate(today)}
          // The org's day, the one the Overview presets use, not the browser's.
          today={dayToLocalDate(today)}
          disabled={{ after: dayToLocalDate(today) }}
          className={cn(
            "mx-auto w-fit p-3 [--cell-size:2.5rem] [&_[data-day]]:text-sm",
            RANGE_FILL,
          )}
          classNames={MONTH_CLASSES}
        />
        <UtcNote className="px-4 pb-3 text-center" />
        <div className="grid grid-cols-[1fr_188px] gap-2 border-t border-border p-4">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 text-xs text-slate-500 dark:text-slate-400"
            onClick={() => setDraft(undefined)}
          >
            Reset
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-9 text-sm enabled:bg-slate-900 enabled:text-white enabled:hover:bg-slate-800 dark:enabled:bg-slate-100 dark:enabled:text-slate-900"
            disabled={!draftRange}
            onClick={() =>
              onApply(draftRange, uploadedOnly === undefined ? undefined : onlyUploaded)
            }
          >
            Apply
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p className="px-1 text-sm font-medium">{CALENDAR_TITLE}</p>
      <div className="flex gap-3">
        <Calendar
          mode="range"
          selected={draft}
          onSelect={setDraft}
          defaultMonth={draft?.from ?? dayToLocalDate(today)}
          // The org's day, the one the Overview presets use, not the browser's.
          today={dayToLocalDate(today)}
          disabled={{ after: dayToLocalDate(today) }}
        />
      </div>
      <UtcNote className="px-1" />
      <div className="flex justify-end gap-2 border-t border-border pt-2">
        <Button variant="ghost" size="sm" onClick={() => setDraft(undefined)}>
          Reset
        </Button>
        <Button size="sm" disabled={!draftRange} onClick={() => onApply(draftRange)}>
          Apply
        </Button>
      </div>
    </div>
  );
}

/**
 * The date range control. Overview (and the detail panes): the range button
 * with × plus the relative-preset select; clearing shows "Date Range" and
 * "Select relative range". Videos and Accounts (`variant="lens"`): the All
 * Time pill and "Select Date Range", whose calendar adds Quick Presets and
 * Save as Default, and on All Accounts the uploaded-in-range switch (`uploadedOnly`
 * set), which Apply hands to onChange with the range in one call.
 */
export function DateRangeFilter({
  value,
  onChange,
  variant = "overview",
  onSaveDefault,
  today = toDay(new Date()),
  uploadedOnly,
  onUploadedOnlyChange,
  className,
}: {
  value: DayRange | null;
  onChange: (range: DayRange | null, preset: RelativePreset | null, uploadedOnly?: boolean) => void;
  variant?: "overview" | "lens";
  onSaveDefault?: (r: DayRange) => void;
  today?: string;
  /**
   * Overview: "Only show videos uploaded in date range" (off by default). Lens: All
   * Accounts' "Base account stats only on videos uploaded within the selected dates".
   */
  uploadedOnly?: boolean;
  onUploadedOnlyChange?: (on: boolean) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const preset = matchPreset(value, today);
  const label = value ? `${formatDate(value.from)} - ${formatDate(value.to)}` : null;
  const apply = (r: DayRange | null, only?: boolean) => {
    if (only !== undefined && only !== uploadedOnly) onUploadedOnlyChange?.(only);
    // The lens hands its switch over with the range, so one navigation carries both.
    if (variant === "lens" && only !== undefined) onChange(r, matchPreset(r, today), only);
    else onChange(r, matchPreset(r, today));
    setOpen(false);
  };

  const calendar = (
    <PopoverContent
      className={cn(
        "w-auto",
        (variant === "overview" && onUploadedOnlyChange) || variant === "lens" ? "p-0" : "p-3",
      )}
      align={variant === "overview" && onUploadedOnlyChange ? "center" : "start"}
      // The lens calendar opens 13 px in from All Time and 8 px under it, at 960, 1440
      // and 1920 alike.
      // The Overview's sits 8 px under its chip. Both keep 20 px off the window's edge.
      collisionPadding={20}
      {...(variant === "lens"
        ? { alignOffset: 13, sideOffset: 8 }
        : variant === "overview" && onUploadedOnlyChange
          ? { sideOffset: 9 }
          : {})}
    >
      <RangeCalendar
        value={value}
        onApply={apply}
        quickPresets={variant === "lens"}
        onSaveDefault={onSaveDefault}
        today={today}
        uploadedOnly={
          variant === "overview" && onUploadedOnlyChange
            ? (uploadedOnly ?? false)
            : variant === "lens"
              ? uploadedOnly
              : undefined
        }
      />
    </PopoverContent>
  );

  const allTime = !value || preset === "allTime";
  // The Overview filter bar's 28 px controls; the detail panes keep theirs.
  const bar = onUploadedOnlyChange !== undefined;

  if (variant === "lens") {
    // The lens pair: 28 px, 12 px type. The active
    // side is the grey one: All Time while no range is set, else the range
    // button, which then holds its own ×.
    // The calendar opens under All Time, the group's left edge.
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <div className={cn("inline-flex items-center gap-2", className)}>
            <button
              type="button"
              aria-pressed={allTime}
              // All Time writes ?from=<today - 2 years>&to=<today>.
              onClick={() => onChange(presetRange("allTime", today), "allTime")}
              className={cn(
                "inline-flex h-7 items-center whitespace-nowrap rounded-md border px-[9px] text-xs font-medium transition-colors",
                allTime
                  ? "border-transparent bg-border text-slate-600 dark:text-slate-200"
                  : "border-input bg-background text-slate-600 hover:bg-muted dark:text-slate-300",
              )}
            >
              All Time
            </button>
            <div
              className={cn(
                "inline-flex h-7 w-[215px] items-center rounded-md border text-xs font-medium",
                allTime
                  ? "border-input bg-background text-muted-foreground"
                  : "border-transparent bg-border font-medium text-slate-700 dark:text-slate-100",
              )}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="flex h-full min-w-0 flex-1 items-center gap-2.5 whitespace-nowrap pl-2.5 pr-1 text-left data-[state=open]:text-slate-900 dark:data-[state=open]:text-slate-50"
                >
                  <CalendarIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  {allTime || !label ? "Select Date Range" : label}
                </button>
              </PopoverTrigger>
              {value && !allTime && (
                <button
                  type="button"
                  aria-label="Clear date range"
                  onClick={() => onChange(null, null)}
                  className="flex h-full items-center pl-1 pr-2.5 text-slate-500 hover:text-foreground dark:text-slate-400"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </PopoverAnchor>
        {calendar}
      </Popover>
    );
  }

  if (bar)
    return (
      <div className={cn("inline-flex items-center gap-2", className)}>
        <Popover open={open} onOpenChange={setOpen}>
          {/* Anchored on the whole chip, × included, so the calendar centres on it. */}
          <PopoverAnchor asChild>
            <div className="inline-flex h-7 items-center rounded-md border border-input bg-background text-xs font-semibold has-[[data-state=open]]:bg-slate-50 dark:has-[[data-state=open]]:bg-slate-900">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="flex h-full items-center gap-[13px] whitespace-nowrap pl-2.5 pr-1"
                >
                  <CalendarIcon className="h-4 w-4 text-muted-foreground" />
                  {label ?? <span className="font-medium text-muted-foreground">Date Range</span>}
                </button>
              </PopoverTrigger>
              {value && (
                <button
                  type="button"
                  onClick={() => onChange(null, null)}
                  aria-label="Clear date range"
                  className="flex h-full items-center pl-0.5 pr-2 text-slate-400 hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </PopoverAnchor>
          {calendar}
        </Popover>
        {/* A non-modal menu, not a Select: Radix's Select hides the page from assistive tech
            while its links stay focusable (axe aria-hidden-focus). It looks the same. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger
            aria-label="Relative range"
            className="flex h-7 w-auto items-center justify-between gap-2.5 whitespace-nowrap rounded-md border border-input bg-transparent pl-[13px] pr-[9px] text-xs font-medium text-slate-600 focus:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:text-slate-300"
          >
            <span className={cn(!preset && "text-muted-foreground")}>
              {preset ? PRESET_LABEL[preset] : "Select relative range"}
            </span>
            <ChevronDown className="h-4 w-4 opacity-50" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[170px] min-w-[170px] text-xs">
            {RELATIVE_PRESETS.map((p) => (
              <DropdownMenuItem
                key={p}
                role="menuitemradio"
                aria-checked={p === preset}
                onSelect={() => onChange(presetRange(p, today), p)}
                className="relative h-8 pl-2 pr-8 text-xs text-slate-600 dark:text-slate-300"
              >
                {PRESET_LABEL[p]}
                {p === preset && (
                  <Check className="absolute right-2 h-4 w-4 text-slate-400" aria-hidden />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );

  return (
    <div className={cn("inline-flex items-center gap-2", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <div className="inline-flex h-8 items-center rounded-md border border-input bg-background text-xs font-medium">
          <PopoverTrigger asChild>
            <button
              type="button"
              className="flex h-full items-center gap-1.5 whitespace-nowrap px-2.5"
            >
              <CalendarDays className="h-4 w-4 text-muted-foreground" />
              {label ?? <span className="text-muted-foreground">Date Range</span>}
            </button>
          </PopoverTrigger>
          {value && (
            <button
              type="button"
              onClick={() => onChange(null, null)}
              aria-label="Clear date range"
              className="flex h-full items-center pr-2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {calendar}
      </Popover>
      <Select
        value={preset ?? ""}
        onValueChange={(p) => {
          const r = presetRange(p as RelativePreset, today);
          onChange(r, p as RelativePreset);
        }}
      >
        <SelectTrigger
          icon="down"
          // As wide as its text, so "Select relative range" shows whole; never
          // narrower than a preset like "Last 7 days".
          className="h-8 w-auto min-w-[108px] gap-2 px-2.5 text-xs"
          aria-label="Relative range"
        >
          <SelectValue placeholder="Select relative range" />
        </SelectTrigger>
        <SelectContent>
          {RELATIVE_PRESETS.map((p) => (
            <SelectItem key={p} value={p}>
              {PRESET_LABEL[p]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
