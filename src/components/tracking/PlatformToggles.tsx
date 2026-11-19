import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PLATFORM_LABEL, PLATFORM_ORDER, type Platform } from "@/lib/tracking/format";
import { PlatformGlyph } from "./videos/PlatformGlyph";

/** "Filter by Platform": six icon toggles, several on at once, in a fixed order. */
export function PlatformToggles({
  value,
  onChange,
  platforms = PLATFORM_ORDER,
}: {
  value: readonly Platform[];
  onChange: (next: Platform[]) => void;
  platforms?: readonly Platform[];
}) {
  return (
    <ToggleGroup
      type="multiple"
      aria-label="Filter by Platform"
      value={[...value]}
      onValueChange={(v) => onChange(PLATFORM_ORDER.filter((p) => v.includes(p)))}
      className="gap-2"
    >
      {platforms.map((p) => (
        <Tooltip key={p}>
          <TooltipTrigger asChild>
            <ToggleGroupItem
              value={p}
              aria-label={PLATFORM_LABEL[p]}
              // A 28 px white tile with a slate-200 rule; on, the tile turns
              // slate-200. Keyed on aria-pressed: the tooltip trigger overwrites data-state.
              className="h-7 w-7 min-w-7 rounded-lg border border-border bg-background p-0 hover:bg-muted aria-pressed:border-slate-300 aria-pressed:bg-slate-200 dark:aria-pressed:border-slate-600 dark:aria-pressed:bg-slate-700 [&_svg]:size-[26px]"
            >
              <PlatformGlyph platform={p} size={24} decorative />
            </ToggleGroupItem>
          </TooltipTrigger>
          <TooltipContent>{PLATFORM_LABEL[p]}</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}
