import { useRef, useState, type RefObject } from "react";
import { Download, Grid2x2, Menu, MoreVertical, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { PanelBackdrop, usePanelOffsets } from "./data-table/panel";

export const OPERATORS = ["=", ">", ">=", "<", "<="] as const;
export type Operator = (typeof OPERATORS)[number];

export interface MetricFilter {
  metric: string;
  op: Operator;
  value: number | null;
}

export interface AdvancedFilters {
  metrics: MetricFilter[];
  display: "table" | "grid";
  individualOnly: boolean;
  tiktokShopOnly: boolean;
  issues: string[];
  /** Accounts: hide when no posts in this many days; null = "Don't hide". */
  hideIfNoPostsIn: number | null;
}

export const EMPTY_FILTERS: AdvancedFilters = {
  metrics: [],
  display: "table",
  individualOnly: false,
  tiktokShopOnly: false,
  issues: [],
  hideIfNoPostsIn: null,
};

export const VIDEO_FILTER_METRICS = [
  "Views",
  "Likes",
  "Comments",
  "Shares",
  "Saves",
  "Length",
  "Engagement",
];
export const ACCOUNT_FILTER_METRICS = [
  "Views",
  "Likes",
  "Comments",
  "Shares",
  "Saves",
  "Avg Views",
  "Engagement",
];
export const VIDEO_ISSUES = [
  { id: "private", label: "Private" },
  { id: "notSafe", label: "Not safe (NSFW)" },
  { id: "removed", label: "Removed" },
];
export const ACCOUNT_ISSUES = [
  { id: "private", label: "Private" },
  { id: "empty", label: "Empty" },
  { id: "removed", label: "No longer exists" },
];
export const HIDE_IF_NO_POSTS = [null, 7, 14, 30, 60, 90] as const;

/** A row passes when every complete metric rule holds; incomplete rules are ignored. */
export function matchesMetricFilters(
  rules: readonly MetricFilter[],
  get: (metric: string) => number | null | undefined,
): boolean {
  return rules.every((r) => {
    if (r.value == null) return true;
    const v = get(r.metric);
    if (v == null) return false;
    switch (r.op) {
      case "=":
        return v === r.value;
      case ">":
        return v > r.value;
      case ">=":
        return v >= r.value;
      case "<":
        return v < r.value;
      case "<=":
        return v <= r.value;
    }
  });
}

/** How many filters are active, for the trigger's badge. */
export function activeFilterCount(f: AdvancedFilters): number {
  return (
    f.metrics.filter((m) => m.value != null).length +
    (f.individualOnly ? 1 : 0) +
    (f.tiktokShopOnly ? 1 : 0) +
    f.issues.length +
    (f.hideIfNoPostsIn ? 1 : 0)
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

/**
 * "Advanced Filters". Metric rules are a draft
 * applied with Apply (disabled until every row has a number); display, the
 * checkboxes and "Hide if no posts in" apply at once. Each section shows only
 * when its prop is given, so Videos and Accounts share the panel.
 */
export function FilterBuilder({
  value,
  onChange,
  metrics,
  display = false,
  individual = false,
  tiktokShop = false,
  issues,
  hideIfNoPosts = false,
  onExport,
  exportLabel = "Export Video Data",
  anchor,
  backdrop = false,
  triggerClassName,
}: {
  value: AdvancedFilters;
  onChange: (next: AdvancedFilters) => void;
  metrics: readonly string[];
  display?: boolean;
  individual?: boolean;
  tiktokShop?: boolean;
  issues?: readonly { id: string; label: string }[];
  hideIfNoPosts?: boolean;
  onExport?: () => void;
  exportLabel?: string;
  /** Open under this element instead of the trigger. */
  anchor?: RefObject<HTMLElement | null>;
  /** Dim the page behind the panel. */
  backdrop?: boolean;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const offsets = usePanelOffsets(open, triggerRef, anchor);
  const [rules, setRules] = useState<MetricFilter[]>(value.metrics);
  const valid = rules.every((r) => r.value != null && Number.isFinite(r.value));
  const dirty = JSON.stringify(rules) !== JSON.stringify(value.metrics);
  const count = activeFilterCount(value);
  const setRule = (i: number, patch: Partial<MetricFilter>) =>
    setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setRules(value.metrics);
      }}
    >
      {backdrop && <PanelBackdrop open={open} />}
      <PopoverTrigger asChild>
        <Button ref={triggerRef} variant="outline" size="sm" className={triggerClassName}>
          {open ? <X className="h-3.5 w-3.5" /> : <MoreVertical className="h-3.5 w-3.5" />}
          Advanced
          {count > 0 && (
            <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">
              {count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={offsets.sideOffset}
        alignOffset={offsets.alignOffset}
        avoidCollisions={!anchor}
        className={cn("w-[26rem] p-0", anchor && "rounded-lg shadow-xl")}
      >
        <div className="flex items-center justify-between border-b border-border px-6 py-5">
          <p className="text-sm font-semibold">Advanced Filters</p>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setOpen(false)}
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="max-h-[70vh] space-y-4 overflow-y-auto px-6 py-4">
          <Section title="Metrics">
            {rules.length > 0 && (
              <div className="space-y-2 rounded-lg border border-border p-2">
                {rules.map((r, i) => (
                  <div key={i} className="flex items-center gap-2" data-testid="metric-rule">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-muted text-xs">
                      {i + 1}
                    </span>
                    <Select value={r.metric} onValueChange={(metric) => setRule(i, { metric })}>
                      <SelectTrigger className="h-8 w-28" aria-label={`Rule ${i + 1} metric`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {metrics.map((m) => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={r.op} onValueChange={(op) => setRule(i, { op: op as Operator })}>
                      <SelectTrigger className="h-8 w-16" aria-label={`Rule ${i + 1} operator`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {OPERATORS.map((o) => (
                          <SelectItem key={o} value={o}>
                            {o}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      type="number"
                      inputMode="decimal"
                      placeholder="Number"
                      aria-label={`Rule ${i + 1} number`}
                      className="h-8 flex-1"
                      value={r.value ?? ""}
                      onChange={(e) =>
                        setRule(i, { value: e.target.value === "" ? null : Number(e.target.value) })
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      aria-label={`Remove rule ${i + 1}`}
                      onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() =>
                  setRules((rs) => [...rs, { metric: metrics[0], op: "=", value: null }])
                }
              >
                <Plus className="h-4 w-4" />
                Add Filter
              </Button>
              <Button
                size="sm"
                disabled={!dirty || !valid}
                onClick={() => onChange({ ...value, metrics: rules })}
              >
                Apply
              </Button>
            </div>
          </Section>
          {hideIfNoPosts && (
            <Section title="Activity">
              {/* Label left, a small select right. */}
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                Hide if no posts in
                <Select
                  value={String(value.hideIfNoPostsIn ?? "none")}
                  onValueChange={(v) =>
                    onChange({ ...value, hideIfNoPostsIn: v === "none" ? null : Number(v) })
                  }
                >
                  <SelectTrigger
                    className="h-[26px] flex-1 text-xs"
                    aria-label="Hide if no posts in"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HIDE_IF_NO_POSTS.map((d) => (
                      <SelectItem key={String(d)} value={String(d ?? "none")}>
                        {d == null ? "Don't hide" : `${d} days`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <p className="text-xs text-muted-foreground">
                Hides accounts with no posts in the selected period, including accounts that never
                posted.
              </p>
            </Section>
          )}
          {display && (
            <Section title="Display">
              <div className="flex gap-2">
                {(["table", "grid"] as const).map((d) => (
                  <Button
                    key={d}
                    variant="outline"
                    size="sm"
                    aria-pressed={value.display === d}
                    className={cn("h-7 text-xs", value.display === d && "bg-muted")}
                    onClick={() => onChange({ ...value, display: d })}
                  >
                    {d === "table" ? (
                      <Menu className="h-3.5 w-3.5" />
                    ) : (
                      <Grid2x2 className="h-3.5 w-3.5" />
                    )}
                    {d === "table" ? "Table" : "Grid"}
                  </Button>
                ))}
              </div>
            </Section>
          )}
          {individual && (
            <Section title="Individual Videos">
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <Checkbox
                  checked={value.individualOnly}
                  onCheckedChange={(c) => onChange({ ...value, individualOnly: c === true })}
                />
                Only show individually tracked videos and posts
              </label>
            </Section>
          )}
          {tiktokShop && (
            <Section title="Tiktok Shop">
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <Checkbox
                  checked={value.tiktokShopOnly}
                  onCheckedChange={(c) => onChange({ ...value, tiktokShopOnly: c === true })}
                />
                Only show Tiktok Shop videos
              </label>
            </Section>
          )}
          {issues && (
            <Section title="Issues">
              {issues.map((iss) => (
                <label
                  key={iss.id}
                  className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"
                >
                  <Checkbox
                    checked={value.issues.includes(iss.id)}
                    onCheckedChange={(c) =>
                      onChange({
                        ...value,
                        issues: c
                          ? [...value.issues, iss.id]
                          : value.issues.filter((x) => x !== iss.id),
                      })
                    }
                  />
                  {iss.label}
                </label>
              ))}
            </Section>
          )}
          {onExport && (
            <Section title="Export Options">
              <Button variant="outline" size="sm" className="w-full" onClick={onExport}>
                <Download className="h-4 w-4" />
                {exportLabel}
              </Button>
            </Section>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
