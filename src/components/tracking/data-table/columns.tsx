import type { ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Check, Copy, EllipsisVertical, FolderPlus, Minus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface RowMenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
}

/**
 * Row ⋮ menus. Videos have no "Stop Tracking
 * Video": the app never used it, and the collectors cannot skip one video of
 * a tracked account, so it could only ever be a dead control.
 */
export const VIDEO_ROW_MENU = ["Add to Collections", "Copy Link"] as const;
export const ACCOUNT_ROW_MENU = [
  "Add to Collections",
  "Copy Link",
  "Stop Tracking Account",
] as const;

/** The row-menu actions that change nothing, so a viewer keeps them. */
const READ_ONLY_ROW_ACTIONS: ReadonlySet<string> = new Set(["Copy Link"]);

/** A row menu's labels for this person: a viewer gets only the ones that change nothing. */
export function rowMenuFor<T extends string>(menu: readonly T[], canWrite: boolean): T[] {
  return canWrite ? [...menu] : menu.filter((l) => READ_ONLY_ROW_ACTIONS.has(l));
}

/** The leading icons for the row menus. */
const ROW_MENU_ICON: Record<string, ReactNode> = {
  "Add to Collections": <FolderPlus className="h-3.5 w-3.5" />,
  "Copy Link": <Copy className="h-3.5 w-3.5" />,
  "Stop Tracking Account": <X className="h-3.5 w-3.5" />,
};

/**
 * The table checkbox: 16 px, a 2 px slate-300 border on white,
 * blue when ticked. Clicks never reach the row.
 */
export function RowCheckbox({
  checked,
  onChange,
  label,
  className,
}: {
  checked: boolean | "indeterminate";
  onChange: (checked: boolean) => void;
  label: string;
  className?: string;
}) {
  const on = checked === true || checked === "indeterminate";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked === "indeterminate" ? "mixed" : checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(checked !== true);
      }}
      className={cn(
        "flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on
          ? "border-blue-500 bg-blue-500 text-white"
          : "border-slate-300 bg-background hover:border-slate-400 dark:border-slate-600 dark:hover:border-slate-500",
        className,
      )}
    >
      {checked === "indeterminate" ? (
        <Minus className="h-3 w-3" strokeWidth={3} />
      ) : checked ? (
        <Check className="h-3 w-3" strokeWidth={3} />
      ) : null}
    </button>
  );
}

/** The ⋮ beside a row's name. Clicks never reach the row (which opens the pane). */
export function RowMenu({
  items,
  label = "Row actions",
}: {
  items: readonly RowMenuItem[];
  label?: string;
}) {
  return (
    // Not modal: a modal menu hides the page from assistive tech while focus
    // can still reach the sidebar behind it (axe aria-hidden-focus).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <EllipsisVertical className="h-3.5 w-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="right"
        sideOffset={4}
        className="w-52 p-1"
        onClick={(e) => e.stopPropagation()}
      >
        {items.map((it) => (
          <DropdownMenuItem
            key={it.label}
            onSelect={it.onSelect}
            className={cn(
              "h-8 gap-3 px-3 text-xs",
              it.destructive && "text-red-600 focus:text-red-600 dark:text-red-400",
            )}
          >
            {it.icon ?? ROW_MENU_ICON[it.label]}
            {it.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The leading checkbox column with select-all over the loaded rows. */
export function selectColumn<T>(): ColumnDef<T, unknown> {
  return {
    id: "select",
    size: 40,
    enableSorting: false,
    header: ({ table }) => (
      <RowCheckbox
        label="Select all rows"
        checked={
          table.getIsAllRowsSelected()
            ? true
            : table.getIsSomeRowsSelected()
              ? "indeterminate"
              : false
        }
        onChange={(c) => table.toggleAllRowsSelected(c)}
      />
    ),
    cell: ({ row }) => (
      <RowCheckbox
        label="Select row"
        checked={row.getIsSelected()}
        onChange={(c) => row.toggleSelected(c)}
      />
    ),
  };
}
