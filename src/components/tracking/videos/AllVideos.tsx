// All Videos on /api/v1/videos: the header panel (count,
// search, platform toggles, the metrics lens, collections, Sort (n), Track
// Videos, Advanced), the table or grid with infinite scroll, and the video
// detail pane (2.3). The lens, platforms, header sort and display live in the
// URL; search, advanced filters and the multi-level sort reset on reload.
// "As of day 30" lives in the URL too (?asOf=day30), so a payouts view can be
// linked.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SortingState, Updater } from "@tanstack/react-table";
import {
  CalendarCheck,
  Download,
  ExternalLink,
  FolderPlus,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { download } from "@/lib/csv";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  fetchAccounts,
  fetchVideos,
  trackVideos,
  useFreshness,
  freshnessTotals,
  VIDEO_SORT_FIELD,
} from "@/lib/tracking/api/client";
import type { Day30Unknown, VideoRow } from "@/lib/tracking/api/types";
import { formatFull, toDay, type Platform } from "@/lib/tracking/format";
import { parseLink } from "@/lib/tracking/links";
import { firstNumbersNote } from "@/lib/tracking/first-numbers";
import { useCollections, type CollectionRow } from "@/lib/tracking/shell-data";
import {
  CHART_STORAGE_KEYS,
  formatPlatforms,
  parsePlatforms,
  readStored,
  writeStored,
  type VideosSearch,
} from "@/lib/tracking/url-state";
import {
  isFiltered,
  videosCsv,
  VIDEO_DOWNLOAD,
  DEFAULT_VIDEO_SORT,
  videosQuery,
  type VideosPageState,
} from "@/lib/tracking/videos-page";
import { cn } from "@/lib/utils";
import { BulkUploadDialog } from "../BulkUploadDialog";
import { ColumnPicker, VIDEO_COLUMN_GROUPS, VIDEO_DEFAULT_COLUMNS } from "../ColumnPicker";
import { DateRangeFilter, type DayRange } from "../DateRangeFilter";
import { DetailPane } from "../DetailPane";
import { EmptyState } from "../EmptyState";
import {
  EMPTY_FILTERS,
  FilterBuilder,
  VIDEO_FILTER_METRICS,
  VIDEO_ISSUES,
  type AdvancedFilters,
} from "../FilterBuilder";
import { MultiSelectFilter } from "../MultiSelectFilter";
import { PlatformToggles } from "../PlatformToggles";
import { SortBuilder, VIDEO_SORT_COLUMNS, type SortLevel } from "../SortBuilder";
import { VideoCard } from "../VideoCard";
import { BULK_BUTTON, DataTable } from "../data-table/DataTable";
import { useOffsetInfinite } from "../data-table/use-offset-infinite";
import { rowMenuFor, VIDEO_ROW_MENU } from "../data-table/columns";
import { useWorkspaceRole } from "@/lib/workspace-role";
import { videoColumns } from "./video-columns";
import { VideoDetail, VideoDetailHeader } from "./VideoDetail";
import { AddToCollectionsDialog, ExportVideosDialog } from "./VideoDialogs";

const VISIBLE_KEY = "videos-visible-columns";
/** How long just-tracked rows stay pinned on top: the minute the page keeps looking. */
const PIN_MS = 60_000;
/** How often the page looks for a just-tracked link's first numbers. */
const FIRST_NUMBERS_LOOK_MS = 3_000;

/** The control labels: 11 px semibold slate-500, 8 px above the control. */
function Label({ children }: { children: string }) {
  return (
    <h3 className="mb-2 text-[11px] font-semibold leading-[16.5px] text-muted-foreground">
      {children}
    </h3>
  );
}

export function AllVideos({
  workspaceId,
  search: url,
  navigate,
  forceState,
  collection,
  onTrackAndAdd,
}: {
  workspaceId: string;
  search: VideosSearch & { asOf?: "day30" };
  navigate: (
    patch: Partial<VideosSearch & { asOf?: "day30" }>,
    opts?: { replace?: boolean },
  ) => void;
  /** Screenshot hook: ?state=loading|error on the route. */
  forceState?: "loading" | "error";
  /** A collection's Videos tab: scoped to it, with Track & Add. */
  collection?: CollectionRow;
  onTrackAndAdd?: () => void;
}) {
  const qc = useQueryClient();
  const { canWrite } = useWorkspaceRole();
  const today = toDay(new Date());
  const now = useMemo(() => new Date(), []);
  const platforms = useMemo(() => parsePlatforms(url.platforms), [url.platforms]);
  const lens: DayRange | null = url.from && url.to ? { from: url.from, to: url.to } : null;
  const grid = url.display === "grid";

  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 250);
    return () => clearTimeout(t);
  }, [text]);
  const [sort, setSort] = useState<SortLevel[]>(
    url.sort ? [{ id: url.sort, desc: true }] : DEFAULT_VIDEO_SORT,
  );
  const [filters, setFilters] = useState<AdvancedFilters>(EMPTY_FILTERS);
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const day30 = url.asOf === "day30";
  const [visible, setVisible] = useState<string[]>(() =>
    readStored(VISIBLE_KEY, [...VIDEO_DEFAULT_COLUMNS]),
  );
  const [open, setOpen] = useState<VideoRow | null>(null);
  const [trackOpen, setTrackOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [collectFor, setCollectFor] = useState<string[] | null>(null);
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // "Save as Default" on the lens calendar: a visit with no lens in the URL gets it.
  useEffect(() => {
    if (url.from || url.to || url.asOf) return;
    const saved = readStored<DayRange | null>(CHART_STORAGE_KEYS.videosDefaultLens, null);
    if (saved?.from && saved.to) navigate({ from: saved.from, to: saved.to }, { replace: true });
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const state: VideosPageState = {
    search: debounced,
    platforms,
    lens,
    day30,
    collectionIds: collection ? [collection.id] : collectionIds,
    sort,
    metrics: filters.metrics,
    individualOnly: filters.individualOnly,
    issues: filters.issues,
  };
  const query = videosQuery(state);
  const q = useOffsetInfinite<VideoRow>({
    queryKey: ["tracking-api", "videos", workspaceId, query, forceState],
    enabled: forceState !== "loading",
    fetchPage: async (offset, limit) => {
      if (forceState === "error") throw new Error("forced by ?state=error");
      return fetchVideos(workspaceId, query, offset, limit);
    },
  });

  // The lens names the videos it leaves out beside the first page.
  const leftOut = day30
    ? countDay30Unknown((q.firstPage as Day30Page | undefined)?.day30Unknown)
    : null;

  const freshness = useFreshness(workspaceId);
  const tracked = freshness.data ? freshnessTotals(freshness.data).videos : null;
  const collections = useCollections(workspaceId);
  const collectionOptions = useMemo(
    () =>
      [...(collections.data ?? [])]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => ({ value: c.id, label: c.name })),
    [collections.data],
  );
  const collectionName = useCallback(
    (id: string) => collections.data?.find((c) => c.id === id)?.name,
    [collections.data],
  );

  // A paused account's videos are not read, so their rows say how old their numbers are.
  const accounts = useQuery({
    queryKey: ["tracking-api", "accounts", workspaceId],
    staleTime: 5 * 60_000,
    queryFn: () => fetchAccounts(workspaceId),
  });
  const pausedAccounts = useMemo(
    () => new Set((accounts.data ?? []).filter((a) => a.paused).map((a) => a.id)),
    [accounts.data],
  );

  const refresh = () => qc.invalidateQueries({ queryKey: ["tracking-api", "videos", workspaceId] });

  // After a Track of TikTok links: their first numbers land within
  // seconds, so the table and an open video pane look again every few
  // seconds until each new row has a read, or for a minute at most.
  const [awaiting, setAwaiting] = useState<{ ids: string[]; until: number } | null>(null);
  useEffect(() => {
    if (!awaiting) return;
    const t = setInterval(() => {
      if (Date.now() > awaiting.until) return setAwaiting(null);
      void qc.invalidateQueries({ queryKey: ["tracking-api", "videos", workspaceId] });
      void qc.invalidateQueries({
        predicate: ({ queryKey: k }) =>
          k[0] === "tracking-api" &&
          String(k[1]).startsWith("video-") &&
          awaiting.ids.includes(String(k[3])),
      });
    }, FIRST_NUMBERS_LOOK_MS);
    return () => clearInterval(t);
  }, [awaiting, qc, workspaceId]);

  // Just-tracked rows sit on top, tinted, for the minute after a Track: a new
  // link has no upload time until its first read, so the upload-day sort would
  // put it below the fold or at the very end.
  const [pinned, setPinned] = useState<{ ids: string[]; until: number } | null>(null);
  useEffect(() => {
    if (!pinned) return;
    const t = setTimeout(() => setPinned(null), Math.max(0, pinned.until - Date.now()));
    return () => clearTimeout(t);
  }, [pinned]);
  const pinnedRows = useQuery({
    queryKey: ["tracking-api", "videos", workspaceId, "pinned", pinned?.ids, lens],
    enabled: !!pinned,
    queryFn: async () =>
      (
        await fetchVideos(
          workspaceId,
          { videoIds: pinned!.ids, from: lens?.from, to: lens?.to },
          0,
          pinned!.ids.length,
        )
      ).rows,
  });
  const pinnedIds = useMemo(
    () => new Set(pinned ? (pinnedRows.data ?? []).map((r) => r.id) : []),
    [pinned, pinnedRows.data],
  );
  const rows = useMemo(
    () => (pinnedIds.size ? pinFirst(pinnedRows.data ?? [], q.rows) : q.rows),
    [pinnedIds, pinnedRows.data, q.rows],
  );
  useEffect(() => {
    if (awaiting?.ids.every((id) => rows.some((r) => r.id === id && r.lastRefreshedAt)))
      setAwaiting(null);
  }, [awaiting, rows]);
  const pinnedKey = [...pinnedIds].join(",");
  useEffect(() => {
    if (!pinnedKey) return;
    rootRef.current
      ?.querySelector<HTMLElement>('[data-testid="table-scroller"]')
      ?.scrollTo?.({ top: 0, behavior: "smooth" });
  }, [pinnedKey]);

  const copy = (text: string, what: string) =>
    navigator.clipboard?.writeText(text).then(
      () => toast.success(`${what} copied`),
      () => toast.error(`Couldn't copy the ${what.toLowerCase()}`),
    );

  const columns = useMemo(
    () => [
      ...videoColumns({
        now,
        day30,
        pausedAccounts,
        collectionName,
        accountQuery: text.startsWith("@") ? text.slice(1) : "",
        onAccountQuery: (q) => setText(q ? `@${q}` : ""),
        rowMenu: (row) =>
          rowMenuFor(VIDEO_ROW_MENU, canWrite).map((label) => ({
            label,
            onSelect: () =>
              label === "Add to Collections" ? setCollectFor([row.id]) : copy(row.url, "Link"),
          })),
      }),
      {
        id: "add",
        size: 128,
        enableSorting: false,
        header: () => (
          <ColumnPicker
            variant="floating"
            // Opening scrolls the table to its end, where "+" grows into
            // "+ Add Column" beside Upload Date.
            onOpen={() => {
              const el = rootRef.current?.querySelector<HTMLElement>(
                '[data-testid="table-scroller"]',
              );
              el?.scrollTo({ left: el.scrollWidth });
            }}
            groups={VIDEO_COLUMN_GROUPS}
            value={visible}
            defaults={VIDEO_DEFAULT_COLUMNS}
            onApply={(v) => {
              writeStored(VISIBLE_KEY, v);
              setVisible(v);
            }}
          />
        ),
        cell: () => null,
      },
    ],
    [now, day30, pausedAccounts, collectionName, visible, text, canWrite],
  );

  // With a lens on, Viral Performance is dropped.
  const columnVisibility = {
    ...Object.fromEntries(
      VIDEO_COLUMN_GROUPS.flatMap((g) =>
        g.columns.map((c) => [
          c.id,
          visible.includes(c.id) && !(c.id === "viralPerformance" && !!lens && !day30),
        ]),
      ),
    ),
    // The floating "+" hides while a video is open.
    add: !open,
  };

  const onSortingChange = (u: Updater<SortingState>) => {
    const next = typeof u === "function" ? u(sort) : u;
    setSort(next.map((s) => ({ id: s.id, desc: s.desc })));
    const first = next[0]?.id;
    // A header click writes ?sort=<column>.
    navigate({ sort: first && first !== "uploadDay" ? first : undefined });
  };

  const resetFilters = () => {
    setText("");
    setDebounced("");
    setFilters(EMPTY_FILTERS);
    setCollectionIds([]);
    navigate({ platforms: undefined, from: undefined, to: undefined, asOf: undefined });
  };

  async function submitTrack({
    text,
    collectionIds,
    newCollection,
  }: {
    text: string;
    collectionIds: string[];
    newCollection?: string;
  }) {
    try {
      const r = await trackVideos(workspaceId, { links: text, collectionIds, newCollection });
      const n = (s: string) => r.results.filter((x) => x.status === s).length;
      const added = r.results.flatMap((x) => {
        const link = parseLink(x.line);
        return x.status === "added" && x.videoId && link.ok
          ? [{ id: x.videoId, platform: link.platform }]
          : [];
      });
      toast.success(`Tracking ${n("added")} new video${n("added") === 1 ? "" : "s"}`, {
        description: [
          n("already") && `${n("already")} already tracked`,
          n("invalid") && `${n("invalid")} not recognised`,
          n("account") && `${n("account")} account links skipped`,
          n("stopped") &&
            `${n("stopped")} of a stopped account (restore it from All Accounts to see its videos)`,
          added.length > 0 && firstNumbersNote(added.map((a) => a.platform)),
        ]
          .filter(Boolean)
          .join(" · "),
      });
      refresh();
      if (added.length)
        setPinned((prev) => ({
          ids: [...new Set([...(prev?.ids ?? []), ...added.map((a) => a.id)])],
          until: Date.now() + PIN_MS,
        }));
      const tiktok = added.filter((a) => a.platform === "tiktok").map((a) => a.id);
      if (tiktok.length)
        setAwaiting((prev) => ({
          ids: [...(prev?.ids ?? []), ...tiktok],
          until: Date.now() + 60_000,
        }));
      void qc.invalidateQueries({ queryKey: ["tracking", "collections", workspaceId] });
      void qc.invalidateQueries({ queryKey: ["tracking-api", "freshness", workspaceId] });
    } catch (e) {
      toast.error("Couldn't start tracking", {
        description: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  const empty = (
    <EmptyState
      // A collection's own scope is not a filter: an empty collection gets its
      // get-started state, with Add Content, not Nothing matches.
      variant={isFiltered(state, collection?.id) ? "filters" : "none"}
      list={collection ? "collectionVideos" : "videos"}
      onReset={resetFilters}
      onTrack={canWrite ? () => (collection ? onTrackAndAdd?.() : setTrackOpen(true)) : undefined}
    />
  );

  const selectedIds = Object.keys(selection).filter((k) => selection[k]);
  // The bulk bar: Copy Links, Add to Collections and Export CSV. There
  // is no per-video page to link and one video of a tracked account cannot be
  // stopped, so there is no page-link copy and no Stop Tracking Videos.
  const bulkActions = (ids: string[]) => (
    <>
      <button
        type="button"
        className={BULK_BUTTON}
        onClick={() =>
          copy(
            rows
              .filter((r) => ids.includes(r.id))
              .map((r) => r.url)
              .join("\n"),
            "Links",
          )
        }
      >
        <ExternalLink className="h-3.5 w-3.5" />
        Copy Links
      </button>
      {canWrite && (
        <button type="button" className={BULK_BUTTON} onClick={() => setCollectFor(ids)}>
          <FolderPlus className="h-3.5 w-3.5" />
          Add to Collections
        </button>
      )}
      <button
        type="button"
        className={BULK_BUTTON}
        onClick={() =>
          download(
            `videos-selected-${today}.csv`,
            videosCsv(rows.filter((r) => ids.includes(r.id))),
            VIDEO_DOWNLOAD,
          )
        }
      >
        <Download className="h-3.5 w-3.5" />
        Export CSV
      </button>
    </>
  );

  const list = grid ? (
    <VideoGrid
      q={q}
      onOpen={(id) => setOpen(rows.find((r) => r.id === id) ?? null)}
      empty={empty}
      now={now}
    />
  ) : (
    <DataTable
      columns={columns}
      data={rows}
      highlightRowIds={pinnedIds}
      getRowId={(r) => r.id}
      hasNextPage={q.hasNextPage}
      fetchNextPage={q.fetchNextPage}
      isFetchingNextPage={q.isFetchingNextPage}
      isLoading={q.isLoading || forceState === "loading"}
      isError={q.isError}
      onRetry={q.retry}
      sorting={sort}
      onSortingChange={onSortingChange}
      manualSorting
      rowSelection={selection}
      onRowSelectionChange={(u) => setSelection((s) => (typeof u === "function" ? u(s) : u))}
      bulkActions={bulkActions}
      columnVisibility={columnVisibility}
      empty={empty}
      onRowClick={setOpen}
      activeRowId={open?.id ?? null}
      rowHeight={80}
      fixedLayout
    />
  );

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col" data-testid="all-videos">
      <nav
        aria-label="Video filters"
        className="@container shrink-0 rounded-t-lg bg-muted/50 px-3 pb-3 pt-[11px]"
        data-testid="videos-header"
      >
        {/* One wrapping row: the count takes its own
            line until the header is wide enough for everything (the sidebar on
            its rail while a video is open), then sits first in the row. */}
        <div className="flex flex-wrap items-end gap-x-2 gap-y-4">
          <p
            className="flex basis-full items-center text-xs font-medium @[1290px]:mr-2 @[1290px]:max-w-[104px] @[1290px]:basis-auto @[1290px]:self-center"
            data-testid="tracked-count"
          >
            <svg viewBox="0 0 12 12" className="h-3 w-3 shrink-0" aria-hidden>
              <circle cx="6" cy="6" r="6" className="fill-green-500" />
              <path
                d="m3.5 6.2 1.7 1.6 3.3-3.4"
                fill="none"
                stroke="white"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {collection ? (
              <span className="pl-1.5">{q.isLoading ? "Videos" : `${q.total} Videos`}</span>
            ) : tracked == null ? (
              <span className="pl-1.5">Tracked Videos</span>
            ) : (
              <>
                {/* In the one-row header the count wraps onto two lines. */}
                <span className="pl-1.5">{tracked} Tracked Videos</span>
              </>
            )}
          </p>
          <div className="w-64 shrink-0">
            <Label>Search Videos</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Caption, @account, link or ID"
                aria-label="Search videos by caption, account, link or video ID"
                className="h-7 rounded-lg bg-background pl-8 pr-7 text-xs shadow-sm md:text-xs"
              />
              {text && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setText("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="flex min-w-[208px] flex-1 flex-wrap items-end gap-4">
            <div>
              <Label>Filter by Platform</Label>
              <PlatformToggles
                value={platforms}
                onChange={(next: Platform[]) => navigate({ platforms: formatPlatforms(next) })}
              />
            </div>
            <div>
              {/* Day 30 sits on the label line, so the controls keep one layout at every
                  width: a chip beside the range wrapped at 960. */}
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-[11px] font-semibold leading-[16.5px] text-muted-foreground">
                  Filter Metrics by Date Range
                </h3>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-pressed={day30}
                      aria-label="As of day 30"
                      onClick={() =>
                        navigate(
                          day30
                            ? { asOf: undefined }
                            : { asOf: "day30", from: undefined, to: undefined },
                        )
                      }
                      className={cn(
                        "inline-flex h-4 items-center whitespace-nowrap rounded border px-1.5 text-[11px] font-medium leading-none transition-colors",
                        day30
                          ? "border-primary bg-primary text-primary-foreground dark:border-purple-600 dark:bg-purple-600"
                          : "border-border bg-background text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Day 30
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    As of day 30: each video's numbers at the end of its upload day + 30 (UTC), the
                    count creator payouts use.
                  </TooltipContent>
                </Tooltip>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <DateRangeFilter
                  variant="lens"
                  value={day30 ? null : lens}
                  today={today}
                  // All Time clears the lens (lifetime) rather than writing a two-year
                  // range, which would hide older videos and drop Viral Performance.
                  onChange={(r, preset) =>
                    navigate(
                      preset === "allTime" || !r
                        ? { from: undefined, to: undefined, asOf: undefined }
                        : { from: r.from, to: r.to, asOf: undefined },
                    )
                  }
                  onSaveDefault={(r) => {
                    writeStored(CHART_STORAGE_KEYS.videosDefaultLens, r);
                    toast.success("Saved as default");
                  }}
                />
              </div>
            </div>
            <div className={collection ? "hidden" : undefined}>
              <Label>Filter by Collection</Label>
              <MultiSelectFilter
                placeholder="Select Collections"
                options={collectionOptions}
                value={collectionIds}
                onChange={setCollectionIds}
                confirm={false}
                clearable={false}
                searchPlaceholder="Search collections..."
                className="h-7 w-[165px] rounded-md bg-background text-xs font-medium text-muted-foreground"
              />
            </div>
            <SortBuilder
              columns={VIDEO_SORT_COLUMNS.filter((c) => VIDEO_SORT_FIELD[c.id])}
              value={sort}
              defaults={DEFAULT_VIDEO_SORT}
              onApply={(levels) => setSort(levels.length ? levels : DEFAULT_VIDEO_SORT)}
              anchor={rightRef}
              backdrop
              triggerClassName="inline-flex h-7 items-center gap-2 rounded-md border border-border bg-border px-3 text-xs font-medium text-slate-600 hover:bg-slate-300/60 dark:text-slate-300 dark:hover:bg-slate-700"
            />
          </div>
          <div ref={rightRef} className="flex w-[118px] shrink-0 flex-col gap-1">
            {canWrite && (
              <Button
                onClick={() => (collection ? onTrackAndAdd?.() : setTrackOpen(true))}
                className="h-7 w-full gap-2 rounded-md px-3 text-xs font-semibold"
                data-testid="track-videos"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
                {collection ? "Track & Add" : "Track Videos"}
              </Button>
            )}
            <FilterBuilder
              value={{ ...filters, display: grid ? "grid" : "table" }}
              onChange={(f) => {
                setFilters(f);
                if ((f.display === "grid") !== grid)
                  navigate({ display: f.display === "grid" ? "grid" : undefined });
              }}
              metrics={VIDEO_FILTER_METRICS}
              display
              individual
              issues={VIDEO_ISSUES}
              onExport={() => setExportOpen(true)}
              anchor={rightRef}
              backdrop
              triggerClassName="h-7 w-full gap-2 rounded-md px-3 text-xs font-medium"
            />
          </div>
        </div>
      </nav>

      {day30 && (
        <div
          className="flex shrink-0 items-center gap-2 border-t border-border bg-primary/5 px-3 py-2 text-xs text-foreground"
          data-testid="day30-banner"
        >
          <CalendarCheck className="h-3.5 w-3.5 text-primary" aria-hidden />
          <span>
            <span className="font-semibold">As of day 30.</span> Views, likes and comments are each
            video's count at the end of its upload day + 30 (UTC), the number creator payouts use.
            Videos posted in the last 30 days show today's count until their day 30.
            {leftOut && leftOut.total > 0 && (
              <span data-testid="day30-left-out">
                {" "}
                <span className="font-semibold">{day30LeftOutText(leftOut)}</span> Their day-30
                count is unknown. Add the Views at Day 30 column without this lens to see each one.
              </span>
            )}
          </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden rounded-b-lg bg-muted/50">
        <DetailPane
          open={!!open}
          onClose={() => setOpen(null)}
          header={
            open && (
              <VideoDetailHeader
                video={open}
                paused={!!open.account.id && pausedAccounts.has(open.account.id)}
                now={now}
              />
            )
          }
          pane={
            open && (
              <VideoDetail key={open.id} workspaceId={workspaceId} video={open} today={today} />
            )
          }
        >
          {list}
        </DetailPane>
      </div>

      <BulkUploadDialog
        open={trackOpen}
        onOpenChange={setTrackOpen}
        accepts="video"
        collections={collectionOptions}
        onSubmit={submitTrack}
      />
      <ExportVideosDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        workspaceId={workspaceId}
        query={query}
      />
      <AddToCollectionsDialog
        open={!!collectFor}
        onOpenChange={(o) => !o && setCollectFor(null)}
        workspaceId={workspaceId}
        videoIds={collectFor ?? selectedIds}
        collections={collectionOptions}
        onDone={() => {
          setSelection({});
          refresh();
          void qc.invalidateQueries({ queryKey: ["tracking", "collections", workspaceId] });
        }}
      />
    </div>
  );
}

/** `?display=grid`: four 9:16 cards a row, the next page loading as the end comes into view. */
function VideoGrid({
  q,
  onOpen,
  empty,
  now,
}: {
  q: ReturnType<typeof useOffsetInfinite<VideoRow>>;
  onOpen: (id: string) => void;
  empty: React.ReactNode;
  now: Date;
}) {
  const end = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  useEffect(() => {
    const el = end.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) fetchNextPage();
      },
      { rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (q.isLoading)
    return (
      <div className="grid grid-cols-2 gap-3 p-3 md:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="aspect-[9/16] animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    );
  if (q.isError)
    return <EmptyState variant="error" title="Couldn't load videos" onRetry={q.retry} />;
  if (!q.rows.length) return <>{empty}</>;
  return (
    <div className="h-full overflow-y-auto p-2" data-testid="video-grid">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {q.rows.map((r) => (
          <VideoCard
            key={r.id}
            onOpen={onOpen}
            now={now}
            video={{
              id: r.id,
              platform: r.platform,
              username: r.account.username,
              caption: r.caption,
              views: r.views,
              engagementRate: r.engagementRate,
              outlierMultiplier: r.outlierMultiplier,
              postedAt: r.uploadDay,
              thumbnailUrl: r.thumbnailUrl,
            }}
          />
        ))}
      </div>
      <div ref={end} className={cn("flex justify-center py-4", !hasNextPage && "hidden")}>
        {isFetchingNextPage && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      </div>
    </div>
  );
}

/** The just-tracked rows first, in Track order, then the page's rows without them. */
export function pinFirst<T extends { id: string }>(pinned: readonly T[], rows: readonly T[]): T[] {
  const ids = new Set(pinned.map((r) => r.id));
  return [...pinned, ...rows.filter((r) => !ids.has(r.id))];
}

type Day30Page = { day30Unknown?: { reason: Day30Unknown["reason"] }[] };

/** How many videos the day-30 lens left out, by reason. */
export function countDay30Unknown(list: Day30Page["day30Unknown"]) {
  if (!list) return null;
  const late = list.filter((u) => u.reason === "first_read_after_day_30").length;
  return { total: list.length, late, none: list.length - late };
}

/** "N videos are left out because ..." for the day-30 banner. */
export function day30LeftOutText(c: { total: number; late: number; none: number }): string {
  const videos = `${formatFull(c.total)} ${c.total === 1 ? "video is" : "videos are"} left out`;
  if (!c.none) return `${videos} because tracking began after their day 30.`;
  if (!c.late) return `${videos} because nothing was read at their day 30.`;
  return `${videos}: ${formatFull(c.late)} first tracked after their day 30 and ${formatFull(c.none)} with no reading.`;
}
