// All Accounts with the account detail pane (2.5) and Track
// Accounts; scoped to one collection, it is that collection's
// Accounts tab (2.6). The
// lens (from, to, uploadedOnly) and the platform toggles live in the URL; search, sort and
// Advanced filters stay in memory.

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SortingState, Updater } from "@tanstack/react-table";
import { CheckCircle2, ExternalLink, FolderPlus, X } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useWorkspaceRole } from "@/lib/workspace-role";
import {
  ACCOUNT_FILTER_METRICS,
  BULK_BUTTON,
  ACCOUNT_ISSUES,
  ACCOUNT_SORT_COLUMNS,
  ColumnPicker,
  DataTable,
  DateRangeFilter,
  DetailPane,
  EMPTY_FILTERS,
  EmptyState,
  FilterBuilder,
  MultiSelectFilter,
  PlatformToggles,
  SortBuilder,
  type AdvancedFilters,
} from "@/components/tracking";
import {
  ACCOUNT_COLUMN_GROUPS,
  ACCOUNT_DEFAULT_COLUMNS,
  ACCOUNT_DEFAULT_SORT,
  accountColumns,
  AccountTableContext,
  accountVisibility,
} from "@/components/tracking/accounts/account-columns";
import {
  AccountDetailPane,
  AccountPaneHeader,
  type AccountTab,
} from "@/components/tracking/accounts/AccountDetailPane";
import { BulkUploadDialog } from "@/components/tracking/BulkUploadDialog";
import { AccountCollectionsDialog } from "@/components/tracking/accounts/AccountCollectionsDialog";
import {
  fetchAccountRows,
  stopTrackingAccount,
  trackAccountLinks,
} from "@/lib/tracking/api/accounts-client";
import { PLATFORMS, type AccountRow, type Platform as ApiPlatform } from "@/lib/tracking/api/types";
import { toDay, type Platform } from "@/lib/tracking/format";
import { download } from "@/lib/csv";
import { accountsCsv, filterAccounts } from "@/lib/tracking/accounts-view";
import { formatPlatforms, parsePlatforms, type LensSearch } from "@/lib/tracking/url-state";
import { useCollections, type CollectionRow } from "@/lib/tracking/shell-data";
import {
  applyMembership,
  checkCollectionName,
  createCollection,
  refreshCollectionReads,
} from "@/lib/tracking/collections";
import { cn } from "@/lib/utils";

export interface AccountsSearch extends LensSearch {
  platforms?: string;
  /** The column a header click sorts by, descending; absent for the default (Last Refreshed). */
  sort?: string;
  /** "Base account stats only on videos uploaded within the selected dates": ?uploadedOnly=true. */
  uploadedOnly?: boolean;
}

function Group({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <span className="text-[11px] font-semibold leading-[16.5px] text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

/**
 * True once the table's own scroller shows its last row (or has nothing to
 * scroll), so "You've reached the end" never shows over hidden rows.
 */
function useScrolledToEnd(rows: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(false);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[data-testid="table-scroller"]');
    if (!el) return;
    const check = () => setAtEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 4);
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", check);
      ro.disconnect();
    };
  }, [rows]);
  return { ref, atEnd };
}

export function AllAccounts({
  workspaceId: ws,
  search,
  navigate: setSearch,
  collection,
  onTrackAndAdd,
}: {
  workspaceId: string;
  search: AccountsSearch;
  navigate: (patch: Partial<AccountsSearch>) => void;
  /** A collection's Accounts tab: the accounts with videos in it, Track & Add instead of Track Accounts. */
  collection?: CollectionRow;
  onTrackAndAdd?: () => void;
}) {
  const qc = useQueryClient();
  const { canWrite } = useWorkspaceRole();
  const today = toDay(new Date());

  const range = search.from && search.to ? { from: search.from, to: search.to } : null;
  // All Accounts only: a collection's tab does not keep the switch in its URL.
  const uploadedOnly = !!range && !!search.uploadedOnly;
  const platforms = parsePlatforms(search.platforms);
  const apiPlatforms = platforms.filter((p): p is ApiPlatform =>
    (PLATFORMS as readonly string[]).includes(p),
  );
  const [pickedCollections, setCollectionIds] = useState<string[]>([]);
  const rightRef = useRef<HTMLDivElement>(null);
  const collectionIds = collection ? [collection.id] : pickedCollections;
  const [sorting, setSortingState] = useState<SortingState>(
    search.sort ? [{ id: search.sort, desc: true }] : [...ACCOUNT_DEFAULT_SORT],
  );
  const setSorting = (u: Updater<SortingState>) => {
    const next = typeof u === "function" ? u(sorting) : u;
    setSortingState(next);
    const first = next[0]?.id;
    // A header click writes ?sort=<column> and Back restores it.
    if (!collection)
      setSearch({ sort: first && first !== ACCOUNT_DEFAULT_SORT[0].id ? first : undefined });
  };
  const [filters, setFilters] = useState<AdvancedFilters>(EMPTY_FILTERS);
  const [nameSearch, setNameSearch] = useState("");
  const [visible, setVisible] = useState<string[]>([...ACCOUNT_DEFAULT_COLUMNS]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<AccountTab>("analytics");
  const [trackOpen, setTrackOpen] = useState(false);
  const [stopping, setStopping] = useState<AccountRow[] | null>(null);
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const [collectFor, setCollectFor] = useState<AccountRow[] | null>(null);

  // Snapchat and X have toggles, but no collector reads them, so they match nothing.
  const onlyUntracked = platforms.length > 0 && apiPlatforms.length === 0;
  const queryKey = [
    "tracking-api",
    "accounts",
    ws,
    range?.from,
    range?.to,
    apiPlatforms,
    collectionIds,
    uploadedOnly,
  ];
  const q = useQuery({
    queryKey,
    enabled: !!ws && !onlyUntracked,
    queryFn: () =>
      fetchAccountRows(ws, {
        ...range,
        platforms: apiPlatforms,
        collectionIds,
        onlyUploadedInRange: uploadedOnly || undefined,
      }),
  });
  const all = useMemo(() => (onlyUntracked ? [] : (q.data ?? [])), [onlyUntracked, q.data]);
  // The count names every tracked account in scope (the workspace, or the
  // collection), like Tracked Videos, so a platform or collection filter
  // never reads "0 Tracked Accounts". Unfiltered, the list itself is that scope.
  const scopeIds = collection ? [collection.id] : [];
  const narrowed = platforms.length > 0 || pickedCollections.length > 0;
  const scopeQ = useQuery({
    // The collection page's Accounts (n) count reads the same key.
    queryKey: ["tracking-api", "accounts", ws, undefined, undefined, [], scopeIds],
    enabled: !!ws && narrowed,
    queryFn: () => fetchAccountRows(ws, { platforms: [], collectionIds: scopeIds }),
  });
  const trackedCount = narrowed ? scopeQ.data?.length : q.data ? all.length : undefined;
  const collections = useCollections(ws);
  const rows = useMemo(
    () => filterAccounts(all, filters, nameSearch, today),
    [all, filters, nameSearch, today],
  );
  const end = useScrolledToEnd(rows.length);
  const open = rows.find((r) => r.id === openId) ?? all.find((r) => r.id === openId) ?? null;

  const refresh = () => qc.invalidateQueries({ queryKey: ["tracking-api"] });

  const columns = useMemo(
    () =>
      accountColumns({
        range,
        uploadedOnly,
        canWrite,
        onMenu: (row, action) => {
          if (action === "Copy Link") {
            void navigator.clipboard?.writeText(row.url);
            toast.success("Link copied");
          } else if (action === "Stop Tracking Account") setStopping([row]);
          else setCollectFor([row]);
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [range?.from, range?.to, uploadedOnly, ws, canWrite],
  );

  const anyFilter =
    !!nameSearch ||
    platforms.length > 0 ||
    pickedCollections.length > 0 ||
    filters !== EMPTY_FILTERS;
  const track = () => (collection ? onTrackAndAdd?.() : setTrackOpen(true));
  const onTrack = canWrite ? track : undefined;

  return (
    <>
      <div className="flex h-full min-h-[600px] flex-col">
        {/* The filter band: the count, then the filter groups
            with Sort, then Track Accounts over Advanced. Under about 1200 px the count takes
            its own line and the groups wrap. */}
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-4 rounded-lg bg-muted/50 px-3 pb-3 pt-[11px] transition-opacity",
            // The band greys out while the account pane is open, all but Track
            // Accounts, which keeps its colour.
            open && "pointer-events-none [&_[data-dims]]:opacity-40",
          )}
          aria-disabled={!!open || undefined}
          data-testid="accounts-header"
        >
          <p
            data-dims
            className="flex basis-full items-center gap-1.5 whitespace-nowrap text-xs font-medium xl:basis-auto"
            data-testid="accounts-count"
          >
            <CheckCircle2 className="h-4 w-4 fill-green-500 text-background" />
            {trackedCount != null ? `${trackedCount} Tracked Accounts` : "Tracked Accounts"}
          </p>
          <div className="flex flex-1 items-end justify-end gap-x-2">
            <div data-dims className="flex flex-wrap items-end gap-x-4 gap-y-4">
              <Group label="Filter by Platform">
                <PlatformToggles
                  value={platforms as Platform[]}
                  onChange={(p) => setSearch({ platforms: formatPlatforms(p) })}
                />
              </Group>
              <Group label="Filter Metrics by Date Range">
                <DateRangeFilter
                  variant="lens"
                  value={range}
                  today={today}
                  uploadedOnly={collection ? undefined : uploadedOnly}
                  // All Time clears the lens: lifetime totals, as the label says, not a
                  // two-year window. The switch goes with it.
                  onChange={(r, preset, only) =>
                    setSearch(
                      preset === "allTime" || !r
                        ? { from: undefined, to: undefined, uploadedOnly: undefined }
                        : {
                            from: r.from,
                            to: r.to,
                            uploadedOnly: (only ?? uploadedOnly) || undefined,
                          },
                    )
                  }
                  onSaveDefault={() =>
                    toast.message("Default ranges are a workspace setting (Settings > Workspace)")
                  }
                />
              </Group>
              <div className="flex items-end gap-4">
                <Group label="Filter by Collection" className={collection ? "hidden" : undefined}>
                  <MultiSelectFilter
                    placeholder="Select Collections"
                    options={[...(collections.data ?? [])]
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((c) => ({ value: c.id, label: c.name }))}
                    value={collectionIds}
                    onChange={setCollectionIds}
                    confirm={false}
                    clearable={false}
                    searchPlaceholder="Search collections..."
                    className="h-7 w-[165px] rounded-md bg-background text-xs font-medium text-muted-foreground"
                  />
                </Group>
                {/* The same controls as All Videos: Sort (1) is a filled grey
                    button, and Sort and Advanced open level with the table header
                    over a washed page. */}
                <SortBuilder
                  columns={ACCOUNT_SORT_COLUMNS}
                  value={sorting}
                  defaults={[...ACCOUNT_DEFAULT_SORT]}
                  onApply={setSorting}
                  anchor={rightRef}
                  backdrop
                  triggerClassName="inline-flex h-7 items-center gap-2 rounded-md border border-border bg-border px-3 text-xs font-medium text-slate-600 hover:bg-slate-300/60 dark:text-slate-300 dark:hover:bg-slate-700"
                />
              </div>
            </div>
            <div ref={rightRef} className="flex w-[133px] shrink-0 flex-col gap-1">
              {canWrite && (
                <Button
                  onClick={track}
                  className="h-7 w-full gap-2 rounded-md px-3 text-xs font-semibold"
                  data-testid="track-accounts"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
                  {collection ? "Track & Add" : "Track Accounts"}
                </Button>
              )}
              <div data-dims>
                <FilterBuilder
                  anchor={rightRef}
                  backdrop
                  triggerClassName="h-7 w-full gap-2 rounded-md px-3 text-xs font-medium"
                  value={filters}
                  onChange={setFilters}
                  metrics={ACCOUNT_FILTER_METRICS}
                  issues={ACCOUNT_ISSUES}
                  hideIfNoPosts
                  exportLabel="Export Account Data"
                  onExport={() => download(`accounts-${today}.csv`, accountsCsv(rows))}
                />
              </div>
            </div>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden" data-testid="accounts-frame">
          <DetailPane
            open={!!open && !!ws}
            onClose={() => setOpenId(null)}
            header={open && <AccountPaneHeader row={open} tab={tab} onTab={setTab} />}
            pane={
              open &&
              ws && <AccountDetailPane key={open.id} workspaceId={ws} row={open} tab={tab} />
            }
          >
            <AccountTableContext.Provider value={{ search: nameSearch, onSearch: setNameSearch }}>
              {/* pr-11 keeps a gutter for Add Columns, so it never covers the last header. */}
              <div
                ref={end.ref}
                className={cn("relative flex h-full min-h-0 flex-col", !open && "pr-11")}
              >
                {/* Add Columns sits at the header row's right end, over the table.
                    With the detail pane open that end is off screen, so it hides. */}
                <div
                  hidden={!!open}
                  className="absolute right-2 top-1.5 z-20 [&>button]:w-9 [&>button]:border [&>button]:border-border [&>button]:bg-background [&>button]:text-primary [&>button]:shadow-sm"
                >
                  <ColumnPicker
                    groups={ACCOUNT_COLUMN_GROUPS}
                    value={visible}
                    defaults={ACCOUNT_DEFAULT_COLUMNS}
                    onApply={setVisible}
                  />
                </div>
                <DataTable
                  columns={columns}
                  data={rows}
                  getRowId={(r) => r.id}
                  total={all.length}
                  what="accounts"
                  isLoading={q.isLoading}
                  isError={q.isError}
                  onRetry={() => void q.refetch()}
                  sorting={sorting}
                  onSortingChange={setSorting}
                  rowSelection={selection}
                  onRowSelectionChange={setSelection}
                  columnVisibility={accountVisibility(visible)}
                  rowHeight={58}
                  // Fixed widths: the table scrolls sideways instead of
                  // stretching names and squeezing the last column.
                  fixedLayout
                  onRowClick={(r) => {
                    if (r.id !== openId) setTab("analytics");
                    setOpenId(r.id);
                  }}
                  activeRowId={openId}
                  bulkActions={(ids) => (
                    <>
                      <button
                        type="button"
                        className={BULK_BUTTON}
                        onClick={() => {
                          void navigator.clipboard?.writeText(
                            all
                              .filter((r) => ids.includes(r.id))
                              .map((r) => r.url)
                              .join("\n"),
                          );
                          toast.success(`${ids.length} links copied`);
                        }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Copy Links
                      </button>
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            className={BULK_BUTTON}
                            onClick={() => setCollectFor(all.filter((r) => ids.includes(r.id)))}
                          >
                            <FolderPlus className="h-3.5 w-3.5" />
                            Add to Collections
                          </button>
                          <button
                            type="button"
                            className={cn(BULK_BUTTON, "text-destructive")}
                            onClick={() => setStopping(all.filter((r) => ids.includes(r.id)))}
                          >
                            <X className="h-3.5 w-3.5" />
                            Stop Tracking
                          </button>
                        </>
                      )}
                    </>
                  )}
                  empty={
                    <EmptyState
                      variant={anyFilter ? "filters" : "none"}
                      list={collection ? "collectionAccounts" : "accounts"}
                      onReset={() => {
                        setNameSearch("");
                        setFilters(EMPTY_FILTERS);
                        setCollectionIds([]);
                        setSearch({ platforms: undefined });
                      }}
                      onTrack={onTrack}
                    />
                  }
                />
                {/* The line keeps its space while hidden, so showing it never resizes the scroller. */}
                {rows.length > 0 && (
                  <p
                    className={cn(
                      "shrink-0 py-2 text-center text-xs text-muted-foreground",
                      !end.atEnd && "invisible",
                    )}
                    aria-hidden={!end.atEnd}
                    data-testid="accounts-end"
                  >
                    You've reached the end
                  </p>
                )}
              </div>
            </AccountTableContext.Provider>
          </DetailPane>
        </div>
      </div>
      <BulkUploadDialog
        accepts="account"
        open={trackOpen}
        onOpenChange={setTrackOpen}
        collections={(collections.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
        onSubmit={async ({ lines, collectionIds, newCollection }) => {
          try {
            const res = await trackAccountLinks(
              ws,
              lines.map((l) => l.line),
            );
            const added = res.filter(
              (r) => r.status === "added" || r.status === "reactivated",
            ).length;
            const already = res.filter((r) => r.status === "already").length;
            const paused = res.filter((r) => r.status === "paused").length;
            const extra = [
              already && `${already} already tracked`,
              paused && `${paused} paused on purpose, left paused`,
            ].filter(Boolean);
            toast.success(
              `Tracking ${added} new account${added === 1 ? "" : "s"}${extra.length ? ` (${extra.join("; ")})` : ""}. The first refresh runs on the next collector pass.`,
            );
            const capped = res.find((r) => r.status === "skipped" && r.reason?.includes("active"));
            if (capped) toast.warning(`${capped.reason}; the rest were not added.`);
            // The picked collections (and a new one named inline) get the accounts,
            // with every video they post.
            const ids = res.flatMap((r) => (r.accountId ? [r.accountId] : []));
            const into = [...collectionIds];
            if (newCollection) {
              const check = checkCollectionName(newCollection, collections.data ?? []);
              if (!check.ok) throw new Error(check.error ?? "Name the new collection");
              into.push((await createCollection(ws, check.name)).id);
            }
            for (const c of into)
              await applyMembership(ws, c, {
                addAccounts: ids,
                removeAccounts: [],
                addVideos: [],
                removeVideos: [],
              });
            // The list refetch can take a while on a large workspace; the dialog closes now.
            void refreshCollectionReads(qc, ws);
          } catch (e) {
            toast.error((e as Error).message);
            throw e;
          }
        }}
      />
      <AlertDialog open={!!stopping} onOpenChange={(o) => !o && setStopping(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Stop tracking{" "}
              {stopping?.length === 1 ? `@${stopping[0].username}` : `${stopping?.length} accounts`}
              ?
            </AlertDialogTitle>
            <AlertDialogDescription>
              New videos and refreshes stop. Everything collected so far stays, and tracking the
              link again picks up where it left off.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                const list = stopping ?? [];
                try {
                  for (const r of list) await stopTrackingAccount(ws, r.id);
                  toast.success(
                    `Stopped tracking ${list.length === 1 ? `@${list[0].username}` : `${list.length} accounts`}`,
                  );
                  setSelection({});
                  if (list.some((r) => r.id === openId)) setOpenId(null);
                  await refresh();
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              Stop Tracking
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AccountCollectionsDialog
        workspaceId={ws}
        rows={collectFor}
        collections={collections.data ?? []}
        onClose={() => setCollectFor(null)}
        onDone={() => void refreshCollectionReads(qc, ws)}
      />
    </>
  );
}
