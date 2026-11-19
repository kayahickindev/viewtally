// The shared data table behind All Videos, All Accounts and the collection
// tabs: @tanstack/react-table for columns, sorting
// and selection, @tanstack/react-virtual for rows, an infinite query for
// paging. The header is sticky inside the table's own scroller, and the next
// page loads when the last rows scroll into view, 100 rows at a time, with no
// pager.
//
// The measurements: fixed column widths with a
// sideways scroll, 42 px header cells on slate-50 with right and bottom rules,
// 80 px white rows, the first column pinned on the left with a shadow once the
// table scrolls sideways, the Add Columns header pinned on the right, and the
// selection as a floating bar at the bottom.
//
// A column sorts from its header only when it has an accessor (accessorKey or
// accessorFn); with manualSorting the accessor just enables the header and the
// caller re-queries.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type Column,
  type ColumnDef,
  type OnChangeFn,
  type RowSelectionState,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Loader2, X } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { EmptyState, showLoadError } from "../EmptyState";

/** Per-column layout hints, as `meta` on a column def. */
export interface DataTableColumnMeta {
  /** Pinned on the left while the table scrolls sideways (leading columns only). */
  sticky?: boolean;
  /** Extra classes on the column's body cells. */
  cellClassName?: string;
  /** This column's loading placeholder, shaped like its content (default: one bar). */
  skeleton?: ReactNode;
}

// Slate-50 as a solid colour, so pinned cells hide what scrolls beneath them.
const HOVER_BG = "bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]";
const ROW_HOVER_BG = "group-hover/row:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]";
/** A button on the floating selection bar: an icon, then its label. */
export const BULK_BUTTON =
  "inline-flex h-8 items-center gap-2 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-muted";
/** The table's empty and error spacing: 100 px under the header row. */
const TABLE_EMPTY = "bg-background [&>div]:pb-14 [&>div]:pt-[100px]";

export interface DataTableProps<T> {
  columns: ColumnDef<T, unknown>[];
  data: readonly T[];
  getRowId: (row: T) => string;
  /** Every row the query can reach. The selection bar does not show it. */
  total?: number;
  hasNextPage?: boolean;
  fetchNextPage?: () => void;
  isFetchingNextPage?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  /** Noun for the error toast: "Couldn't load {what}". */
  what?: string;
  /** Shown when there are no rows and no error. */
  empty?: ReactNode;
  /** Controlled sorting. With `manualSorting` the caller re-queries; otherwise rows sort in place. */
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  manualSorting?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  bulkActions?: (selectedIds: string[]) => ReactNode;
  columnVisibility?: VisibilityState;
  onRowClick?: (row: T) => void;
  activeRowId?: string | null;
  /** Rows tinted to be seen (All Videos' just-tracked rows). */
  highlightRowIds?: ReadonlySet<string>;
  /** Rows are 80 px (a 9:16 thumbnail at 64 px tall). */
  rowHeight?: number;
  /**
   * The fixed layout: every column at its own width, the table
   * scrolling sideways when they add up to more than the view (All Videos).
   * Off, the table fits the view as before.
   */
  fixedLayout?: boolean;
  /** Rows from the end that trigger the next page. */
  prefetchRows?: number;
  className?: string;
}

export function DataTable<T>({
  columns,
  data,
  getRowId,
  hasNextPage = false,
  fetchNextPage,
  isFetchingNextPage = false,
  isLoading = false,
  isError = false,
  onRetry,
  what = "videos",
  empty,
  sorting: sortingProp,
  onSortingChange,
  manualSorting = false,
  rowSelection: selectionProp,
  onRowSelectionChange,
  bulkActions,
  columnVisibility,
  onRowClick,
  activeRowId,
  highlightRowIds,
  rowHeight = 80,
  prefetchRows = 10,
  fixedLayout = false,
  className,
}: DataTableProps<T>) {
  const [sortingLocal, setSortingLocal] = useState<SortingState>([]);
  const [selectionLocal, setSelectionLocal] = useState<RowSelectionState>({});
  const sorting = sortingProp ?? sortingLocal;
  const rowSelection = selectionProp ?? selectionLocal;
  const rows = useMemo(() => [...data], [data]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrolledX, setScrolledX] = useState(false);
  const [viewWidth, setViewWidth] = useState(0);
  // Columns hidden past the right edge: the edge fades, so a column cut there
  // reads as more to scroll to rather than as a clipped cell.
  const [moreRight, setMoreRight] = useState(false);
  const [scrollbar, setScrollbar] = useState(0);
  const measureX = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setScrolledX(el.scrollLeft > 0);
    setViewWidth(el.clientWidth);
    setMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    setScrollbar(el.offsetWidth - el.clientWidth);
  }, []);
  useEffect(() => {
    measureX();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureX);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measureX, columnVisibility]);

  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => getRowId(r),
    state: { sorting, rowSelection, columnVisibility },
    onSortingChange: onSortingChange ?? setSortingLocal,
    onRowSelectionChange: onRowSelectionChange ?? setSelectionLocal,
    manualSorting,
    enableRowSelection: true,
    sortDescFirst: true,
    enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: manualSorting ? undefined : getSortedRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const virtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    // A first paint before the scroller is measured (SSR, tests) shows a screenful.
    initialRect: { width: 1200, height: 800 },
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.length ? items[items.length - 1].index : -1;

  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage || !fetchNextPage) return;
    if (lastIndex >= tableRows.length - prefetchRows) fetchNextPage();
  }, [lastIndex, tableRows.length, hasNextPage, isFetchingNextPage, fetchNextPage, prefetchRows]);

  // One toast per failure, with Retry; the table body shows the error state,
  // never the get-started empty state as well.
  useEffect(() => {
    if (isError) showLoadError(what, onRetry);
  }, [isError, what, onRetry]);

  const selectedIds = Object.keys(rowSelection).filter((k) => rowSelection[k]);
  const leafCount = table.getVisibleLeafColumns().length;
  const padTop = items.length ? items[0].start : 0;
  const padBottom = items.length ? virtualizer.getTotalSize() - items[items.length - 1].end : 0;

  // The floating Add Columns column (fixed layout): its full width when the
  // table scrolls anyway, else only what is left beside the other columns, so
  // the table never scrolls just to fit the "+" over the last header.
  const addCol = table.getVisibleLeafColumns().find((c) => c.id === "add");
  const others = table.getTotalSize() - (addCol?.getSize() ?? 0);
  const addWidth = !addCol
    ? 0
    : others >= viewWidth || !viewWidth
      ? addCol.getSize()
      : Math.min(addCol.getSize(), Math.max(44, viewWidth - others));
  const widthOf = (c: Column<T, unknown>) =>
    fixedLayout && c.id === "add" ? addWidth : c.getSize();

  // Left offsets of the pinned columns; the last one carries the edge shadow.
  const leaves = table.getVisibleLeafColumns();
  const pinned = new Map<string, { left: number; last: boolean }>();
  for (let i = 0, left = 0; i < leaves.length; i++) {
    const meta = leaves[i].columnDef.meta as DataTableColumnMeta | undefined;
    if (!meta?.sticky) break;
    pinned.set(leaves[i].id, { left, last: false });
    left += leaves[i].getSize();
  }
  const lastPinned = [...pinned.keys()].pop();
  if (lastPinned) pinned.get(lastPinned)!.last = true;
  const pinStyle = (c: Column<T, unknown>): CSSProperties | undefined => {
    const p = pinned.get(c.id);
    return p ? { position: "sticky", left: p.left, zIndex: 1 } : undefined;
  };
  const pinClass = (c: Column<T, unknown>) => {
    const p = pinned.get(c.id);
    if (!p) return undefined;
    return cn(p.last && scrolledX && "shadow-[6px_0_8px_-6px_rgb(15_23_42/0.18)]");
  };

  // An empty or failed list is one white page under the header, not a white
  // band over the grey table body.
  const blank = !rows.length && !isLoading;
  let body: ReactNode;
  if (isLoading && !rows.length) {
    body = Array.from({ length: 8 }, (_, i) => (
      <tr key={`sk-${i}`} style={{ height: rowHeight }} data-testid="row-skeleton">
        {table.getVisibleLeafColumns().map((c) => {
          const meta = c.columnDef.meta as DataTableColumnMeta | undefined;
          return (
            <td
              key={c.id}
              className={cn("border-b border-border bg-background px-2", pinClass(c))}
              style={{ width: c.getSize(), ...pinStyle(c) }}
            >
              {meta?.skeleton ?? <Skeleton className="h-4 w-full max-w-32" />}
            </td>
          );
        })}
      </tr>
    ));
  } else if (isError && !rows.length) {
    body = (
      <tr>
        <td colSpan={leafCount} className={TABLE_EMPTY}>
          <EmptyState variant="error" title={`Couldn't load ${what}`} onRetry={onRetry} />
        </td>
      </tr>
    );
  } else if (!rows.length) {
    body = (
      <tr>
        <td colSpan={leafCount} className={TABLE_EMPTY}>
          {empty ?? <EmptyState variant="none" />}
        </td>
      </tr>
    );
  } else {
    body = (
      <>
        {padTop > 0 && (
          <tr aria-hidden>
            <td colSpan={leafCount} style={{ height: padTop, padding: 0 }} />
          </tr>
        )}
        {items.map((vi) => {
          const row = tableRows[vi.index];
          const active = activeRowId != null && row.id === activeRowId;
          const highlighted = !active && !!highlightRowIds?.has(row.id);
          return (
            <tr
              key={row.id}
              data-index={vi.index}
              data-row-id={row.id}
              data-state={row.getIsSelected() ? "selected" : undefined}
              aria-selected={active || undefined}
              data-highlight={highlighted || undefined}
              style={{ height: rowHeight }}
              onClick={onRowClick ? () => onRowClick(row.original) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={
                onRowClick
                  ? (e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onRowClick(row.original);
                      }
                    }
                  : undefined
              }
              className={cn(
                "group/row",
                onRowClick &&
                  "cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              )}
            >
              {row.getVisibleCells().map((cell) => {
                const meta = cell.column.columnDef.meta as DataTableColumnMeta | undefined;
                return (
                  <td
                    key={cell.id}
                    // No rules between rows (tr borders do not draw in a
                    // separated table); the open row is tinted blue.
                    className={cn(
                      "px-2 align-middle text-sm transition-colors",
                      active
                        ? "bg-blue-50 dark:bg-blue-950/60"
                        : highlighted
                          ? "bg-purple-50 dark:bg-purple-500/15"
                          : cn("bg-background", onRowClick && ROW_HOVER_BG),
                      pinClass(cell.column),
                      meta?.cellClassName,
                    )}
                    style={{
                      width: widthOf(cell.column),
                      ...pinStyle(cell.column),
                    }}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                );
              })}
            </tr>
          );
        })}
        {padBottom > 0 && (
          <tr aria-hidden>
            <td colSpan={leafCount} style={{ height: padBottom, padding: 0 }} />
          </tr>
        )}
      </>
    );
  }

  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 flex-col",
        blank ? "bg-background" : "bg-muted/50",
        className,
      )}
      data-blank={blank || undefined}
    >
      {selectedIds.length > 0 && (
        <div
          role="toolbar"
          aria-label="Selected rows"
          className="absolute inset-x-0 bottom-4 z-20 mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-4 py-3 text-sm shadow-lg backdrop-blur dark:border-blue-500/30 dark:bg-blue-950/80"
        >
          <span className="mr-2 flex items-center gap-2 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-blue-500" aria-hidden />
            {selectedIds.length} {selectedIds.length === 1 ? "item" : "items"} selected
          </span>
          {bulkActions?.(selectedIds)}
          <button
            type="button"
            aria-label="Clear selection"
            onClick={() => table.resetRowSelection()}
            className="ml-1 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {fixedLayout && moreRight && rows.length > 0 && (
        <>
          {/* The header's fade, unless the floating Add Columns header already holds that edge. */}
          {!addCol && (
            <div
              aria-hidden
              data-testid="more-right-head"
              className="pointer-events-none absolute top-0 z-[11] h-[42px] w-12 bg-gradient-to-l from-[color-mix(in_oklab,var(--muted)_50%,var(--background))] to-transparent"
              style={{ right: scrollbar }}
            />
          )}
          <div
            aria-hidden
            data-testid="more-right"
            className="pointer-events-none absolute bottom-0 top-[42px] z-[3] w-12 bg-gradient-to-l from-background to-transparent"
            style={{ right: scrollbar }}
          />
        </>
      )}
      <div
        ref={scrollRef}
        onScroll={measureX}
        className="table-wrapper relative min-h-0 flex-1 overflow-auto"
        data-testid="table-scroller"
      >
        <table
          className={cn(
            "border-separate border-spacing-0 text-left",
            fixedLayout ? "table-fixed" : "w-full",
          )}
          // Fitted tables still never squeeze a column under its size: the
          // headers keep to two lines and the table scrolls sideways, as All
          // Accounts does.
          style={
            fixedLayout
              ? { width: others + addWidth, minWidth: "100%" }
              : { minWidth: table.getTotalSize() }
          }
        >
          <thead className="sticky top-0 z-10">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((h) => {
                  const sorted = h.column.getIsSorted();
                  const canSort = h.column.getCanSort();
                  // The Add Columns header floats over the right edge.
                  const floating = h.column.id === "add";
                  return (
                    <th
                      key={h.id}
                      scope="col"
                      aria-sort={
                        sorted === "asc"
                          ? "ascending"
                          : sorted === "desc"
                            ? "descending"
                            : undefined
                      }
                      className={cn(
                        "h-[42px] px-1 text-xs font-medium text-muted-foreground",
                        floating
                          ? cn(
                              "sticky right-0 z-[2] border-b border-border bg-transparent",
                              // When the table scrolls, the "+" keeps to the right edge and the
                              // header under it is cut there.
                              others >= viewWidth && "pr-2 text-right",
                            )
                          : "border-b border-r border-border",
                        !floating &&
                          (sorted
                            ? "bg-border font-semibold text-slate-700 dark:text-slate-200"
                            : HOVER_BG),
                        pinClass(h.column),
                      )}
                      style={{ width: widthOf(h.column), ...pinStyle(h.column) }}
                    >
                      {h.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={h.column.getToggleSortingHandler()}
                          className="flex h-full w-full items-center gap-1 text-left hover:text-foreground"
                        >
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          {sorted === "desc" && (
                            <ArrowDown className="ml-auto h-3.5 w-3.5 shrink-0 text-primary" />
                          )}
                          {sorted === "asc" && (
                            <ArrowUp className="ml-auto h-3.5 w-3.5 shrink-0 text-primary" />
                          )}
                        </button>
                      ) : (
                        flexRender(h.column.columnDef.header, h.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>{body}</tbody>
        </table>
        {isFetchingNextPage && (
          <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading more...
          </div>
        )}
      </div>
    </div>
  );
}
