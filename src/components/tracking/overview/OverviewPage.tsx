// The Overview on the tracking API: the filter
// bar, the KPI strip with the selectable card driving the big chart, then the
// modules (Most Viral Videos, Virality, Duration, Metrics Breakdown, Video
// Stats), which Edit Modules can hide and reorder. Filters, the range and
// the KPI selection live in memory and reset on every visit.

import { useCallback, useMemo, useRef, useState, type DragEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Download, Loader2, Plus, SquarePen } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { download } from "@/lib/csv";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/lib/workspace";
import { useWorkspaceRole } from "@/lib/workspace-role";
import { fetchAccounts } from "@/lib/tracking/api/client";
import {
  formatAxisDate,
  formatDate,
  PLATFORM_MULTISELECT,
  toDay,
  type Platform,
} from "@/lib/tracking/format";
import {
  accountFilterOptions,
  COMPARE_COLOR,
  accountIdsOf,
  KPI_KEYS,
  KPI_TITLE,
  MODULE_TITLE,
  moveModule,
  pickedAccountOptions,
  readLayout,
  scopeParams,
  seriesCsv,
  steadySummary,
  useDayVideos,
  useDuration,
  useFilterAccounts,
  useSeries,
  useSummary,
  useTopVideos,
  useVirality,
  writeLayout,
  type KpiKey,
  type ModuleLayout,
  type OverviewFilters,
  type OverviewModule,
  type TopMode,
} from "@/lib/tracking/overview-data";
import { useCollections, type CollectionRow } from "@/lib/tracking/shell-data";
import {
  matchPreset,
  overviewDefaultRange,
  PRESET_CARD_LABEL,
  TRACKING_BASE,
} from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";
import { DateRangeFilter } from "../DateRangeFilter";
import { EmptyState } from "../EmptyState";
import { PlatformIcon } from "../PlatformIcon";
import { KpiTile } from "../KpiTile";
import { MultiSelectFilter } from "../MultiSelectFilter";
import { DurationChart, ViralityChart } from "./AnalysisCharts";
import { DayPanel } from "./DayPanel";
import { MetricsBreakdown } from "./MetricsBreakdown";
import { MostViralCards } from "./MostViral";
import { OverviewChart } from "./OverviewChart";
import { LazyMount, ModuleCard, Segmented } from "./parts";
import { VideoStatsTable } from "./VideoStats";

const GAINS_TOTAL = [
  { value: "gains" as const, label: "Gains" },
  { value: "total" as const, label: "Total" },
];

const VIDEO_STATS_ROWS = 102;

/**
 * A module whose read failed says so in one line, with Retry, like Videos and
 * Accounts; the chart card carries the full message.
 */
function ModuleError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p
      role="alert"
      data-testid="empty-error"
      className="flex items-center justify-center gap-3 px-4 py-10 text-xs text-slate-500 dark:text-slate-400"
    >
      Couldn't load {what}.
      <Button variant="outline" size="sm" className="h-7 text-xs shadow-none" onClick={onRetry}>
        Retry
      </Button>
    </p>
  );
}

function SeeAllVideos() {
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-6 rounded-md px-2.5 text-[11px] font-medium"
      asChild
    >
      <Link to={`${TRACKING_BASE}/videos`}>See All Videos</Link>
    </Button>
  );
}

export function OverviewPage({
  today = toDay(new Date()),
  collection,
  onTrackAndAdd,
}: {
  today?: string;
  /** A collection's Overview tab: every module scoped to it, with Track & Add. */
  collection?: CollectionRow;
  onTrackAndAdd?: () => void;
}) {
  const { active } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const ws = active?.id;

  const [filters, setFilters] = useState<OverviewFilters>(() => ({
    collectionIds: [],
    accountIds: [],
    platforms: [],
    range: overviewDefaultRange(today),
  }));
  const set = (patch: Partial<OverviewFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const scoped = useMemo(
    () => (collection ? { ...filters, collectionIds: [collection.id] } : filters),
    [filters, collection],
  );
  const params = useMemo(() => scopeParams(scoped), [scoped]);
  const preset = matchPreset(filters.range, today);
  const rangeLabel = filters.range
    ? preset
      ? PRESET_CARD_LABEL[preset]
      : // Short enough for the 186 px card.
        `${formatAxisDate(filters.range.from)} - ${formatAxisDate(filters.range.to)}`
    : undefined;

  // The selected card drives the chart; a second card adds a comparison
  // series on its own axis and a click on it removes it again (for example,
  // Views stays, Likes turns blue-200 and gets the right axis).
  const [metric, setMetric] = useState<KpiKey>("views");
  const [compare, setCompare] = useState<KpiKey | null>(null);
  const pickKpi = (k: KpiKey) => {
    if (k === metric) {
      if (compare) {
        setMetric(compare);
        setCompare(null);
      }
    } else setCompare(compare === k ? null : k);
  };
  const [day, setDay] = useState<string | null>(null);
  const closeDay = useCallback(() => setDay(null), []);
  const [editing, setEditing] = useState(false);
  const [layout, setLayoutState] = useState<ModuleLayout>(readLayout);
  const setLayout = (l: ModuleLayout) => {
    setLayoutState(l);
    writeLayout(l);
  };
  const dragged = useRef<OverviewModule | null>(null);
  const [viralMode, setViralMode] = useState<TopMode>("total");
  const [statsMode, setStatsMode] = useState<TopMode>("total");
  const pageRef = useRef<HTMLDivElement>(null);

  const collections = useCollections(ws);
  const filterAccounts = useFilterAccounts(ws);
  const accountOpts = useMemo(
    () => accountFilterOptions(filterAccounts.data ?? []),
    [filterAccounts.data],
  );
  const series = useSeries(ws, params);
  const summary = useSummary(ws, params);
  const shown = (m: OverviewModule) => !layout.hidden.includes(m);
  const virality = useVirality(ws, params, shown("virality"));
  const duration = useDuration(ws, params, shown("duration"));
  // Gains needs a range to rank by; without one it reads as Total.
  const viralEff: TopMode = filters.range ? viralMode : "total";
  const statsEff: TopMode = filters.range ? statsMode : "total";
  const mostViral = useTopVideos(ws, params, viralEff, 3, shown("mostViral"));
  const videoStats = useTopVideos(ws, params, statsEff, VIDEO_STATS_ROWS, shown("videoStats"));
  const dayVideos = useDayVideos(ws, params, day, metric);
  const accountRows = useQuery({
    queryKey: ["tracking-api", "accounts", ws],
    enabled: !!ws && shown("videoStats"),
    staleTime: 5 * 60_000,
    queryFn: () => fetchAccounts(ws!),
  });
  const accountEr = useMemo(
    () => new Map((accountRows.data ?? []).map((a) => [a.id, a.engagementRate])),
    [accountRows.data],
  );

  const rows = series.data ?? [];
  // Gains built from the series' day gains, never negative.
  const steady = useMemo(
    () => (summary.data ? steadySummary(summary.data, rows) : summary.data),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [summary.data, series.data],
  );
  const cards = filters.range ? steady?.cards : undefined;
  // A scope with no views reads 0 on every card; otherwise "-" stays for a
  // metric the platform does not report (Instagram shares and saves).
  const kpiValue = (k: KpiKey) =>
    !cards ? null : (cards[k].value ?? (cards.views.value === 0 ? 0 : null));

  const exportImage = async () => {
    if (!pageRef.current) return;
    try {
      const { toPng } = await import("html-to-image");
      const bg = getComputedStyle(document.body).backgroundColor;
      const url = await toPng(pageRef.current, { backgroundColor: bg, pixelRatio: 2 });
      const a = document.createElement("a");
      a.href = url;
      a.download = `overview-${filters.range?.from ?? "all"}-${filters.range?.to ?? today}.png`;
      a.click();
    } catch {
      toast.error("Couldn't export the image");
    }
  };

  // Gains are counted inside the range, printed left of the title.
  const gainsLabel = (mode: TopMode) =>
    mode === "gains" && filters.range ? (
      <span className="text-[10px] text-slate-500 dark:text-slate-400">
        {formatDate(filters.range.from)} - {formatDate(filters.range.to)}
      </span>
    ) : undefined;

  const dragProps = (m: OverviewModule) => ({
    onDragStart: (e: DragEvent) => {
      dragged.current = m;
      e.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (e: DragEvent) => {
      if (dragged.current) e.preventDefault();
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (dragged.current)
        setLayout({ ...layout, order: moveModule(layout.order, dragged.current, m) });
      dragged.current = null;
    },
  });
  const card = (m: OverviewModule) => ({
    editing,
    onHide: () => setLayout({ ...layout, hidden: [...layout.hidden, m] }),
    drag: dragProps(m),
  });

  const modules: Record<
    OverviewModule,
    { el: React.ReactNode; half?: boolean; minHeight: number }
  > = {
    mostViral: {
      minHeight: 360,
      el: (
        <ModuleCard
          {...card("mostViral")}
          id="mostViral"
          title="Most Viral Videos"
          leading={gainsLabel(viralEff)}
          actions={
            <>
              <Segmented
                label="Most Viral mode"
                value={viralEff}
                onChange={setViralMode}
                options={GAINS_TOTAL}
              />
              <SeeAllVideos />
            </>
          }
        >
          {mostViral.isError ? (
            <ModuleError what="viral videos" onRetry={() => void mostViral.refetch()} />
          ) : (
            <MostViralCards
              rows={mostViral.data ?? []}
              mode={viralEff}
              loading={mostViral.isLoading}
            />
          )}
        </ModuleCard>
      ),
    },
    virality: {
      half: true,
      minHeight: 340,
      el: (
        <ModuleCard
          {...card("virality")}
          id="virality"
          title="Virality Analysis"
          className="h-full"
        >
          {virality.isError ? (
            <ModuleError what="virality" onRetry={() => void virality.refetch()} />
          ) : (
            <ViralityChart data={virality.data} loading={virality.isLoading} />
          )}
        </ModuleCard>
      ),
    },
    duration: {
      half: true,
      minHeight: 340,
      el: (
        <ModuleCard
          {...card("duration")}
          id="duration"
          title="Duration Analysis"
          className="h-full"
        >
          {duration.isError ? (
            <ModuleError what="durations" onRetry={() => void duration.refetch()} />
          ) : (
            <DurationChart data={duration.data} loading={duration.isLoading} />
          )}
        </ModuleCard>
      ),
    },
    breakdown: {
      minHeight: 260,
      el: (
        <MetricsBreakdown
          card={card("breakdown")}
          error={
            summary.isError && !summary.data ? (
              <ModuleError what="the breakdown" onRetry={() => void summary.refetch()} />
            ) : undefined
          }
          summary={filters.range ? steady : null}
          rows={filters.range ? rows : []}
          loading={summary.isFetching}
        />
      ),
    },
    videoStats: {
      minHeight: 360,
      el: (
        <ModuleCard
          {...card("videoStats")}
          id="videoStats"
          title="Video Stats"
          leading={gainsLabel(statsEff)}
          actions={
            <>
              <Segmented
                label="Video Stats mode"
                value={statsEff}
                onChange={setStatsMode}
                options={GAINS_TOTAL}
              />
              <SeeAllVideos />
            </>
          }
        >
          {videoStats.isError ? (
            <ModuleError what="video stats" onRetry={() => void videoStats.refetch()} />
          ) : (
            <VideoStatsTable
              rows={videoStats.data ?? []}
              loading={videoStats.isLoading}
              accountEr={accountEr}
            />
          )}
        </ModuleCard>
      ),
    },
  };

  const visible = layout.order.filter(shown);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="overview">
      <div
        className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border bg-background pb-2 pl-[15px] pr-4 pt-[23px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="overview-filters"
      >
        {!collection && (
          <MultiSelectFilter
            placeholder="Select Collections"
            options={(collections.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
            value={filters.collectionIds}
            onChange={(collectionIds) => set({ collectionIds })}
            confirm={false}
            clearable={false}
            compact
            searchPlaceholder="Search Collections"
            className="w-[165px] shrink-0"
          />
        )}
        <MultiSelectFilter
          placeholder="All Accounts"
          options={accountOpts.map((o) => ({
            ...o,
            icon: (
              <PlatformIcon
                platform={o.platform}
                size={18}
                decorative
                className="rounded-[4px] text-slate-400 dark:text-slate-400"
              />
            ),
          }))}
          value={pickedAccountOptions(accountOpts, filters.accountIds)}
          onChange={(picked) => set({ accountIds: accountIdsOf(picked) })}
          searchPlaceholder="Search Accounts"
          emptyMeansAll
          compact
          className="w-[180px] shrink-0"
        />
        <MultiSelectFilter
          placeholder="All Platforms"
          options={PLATFORM_MULTISELECT.map((p) => ({
            value: p.value,
            label: p.label,
            icon: (
              <PlatformIcon
                platform={p.value}
                size={22}
                decorative
                className="rounded-[5px] text-slate-400 dark:text-slate-400"
              />
            ),
          }))}
          value={filters.platforms}
          onChange={(p) => set({ platforms: p as Platform[] })}
          searchPlaceholder="Search Platforms"
          emptyMeansAll
          compact
          className="w-[180px] shrink-0"
        />
        <div className="ml-auto flex shrink-0 items-center gap-2 pl-6">
          <DateRangeFilter
            value={filters.range}
            onChange={(range) => set({ range })}
            today={today}
            uploadedOnly={!!filters.uploadedOnly}
            onUploadedOnlyChange={(uploadedOnly) => set({ uploadedOnly })}
          />
          {collection && canWrite && (
            <Button
              size="sm"
              className="h-7 text-xs"
              onClick={onTrackAndAdd}
              data-testid="track-videos-and-add"
            >
              <span className="h-2 w-2 rounded-full bg-white" aria-hidden />
              Track &amp; Add
            </Button>
          )}
          {/* A collection's Overview has no Export menu: unused by the app. */}
          {!collection && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-3 text-xs font-medium shadow-none"
                >
                  <Download className="h-3.5 w-3.5 text-slate-500" />
                  Export
                  <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void exportImage()}>
                  Export as Image
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!rows.length}
                  onSelect={() =>
                    download(
                      `overview-${filters.range?.from}-${filters.range?.to}.csv`,
                      seriesCsv(rows),
                    )
                  }
                >
                  Export as CSV
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant={editing ? "default" : "outline"}
            size="sm"
            className={cn(
              "h-7 gap-1.5 px-3 text-xs font-medium shadow-none",
              editing &&
                "bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900",
            )}
            onClick={() => setEditing((e) => !e)}
          >
            {editing ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <SquarePen className="h-3.5 w-3.5 text-slate-500" />
            )}
            {editing ? "Done" : "Edit Modules"}
          </Button>
        </div>
      </div>

      <div
        ref={pageRef}
        className="space-y-6 bg-background px-6 pb-6 pt-4"
        data-testid="overview-body"
      >
        <section
          className="flex overflow-hidden rounded-xl border border-slate-200 bg-card dark:border-slate-800"
          data-module="kpi-chart"
        >
          <div className="min-w-0 flex-1 p-4">
            <div
              className="flex gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              data-testid="kpi-strip"
            >
              {KPI_KEYS.map((k) => (
                <KpiTile
                  key={k}
                  strip
                  title={KPI_TITLE[k]}
                  rangeLabel={rangeLabel}
                  value={kpiValue(k)}
                  loading={!!filters.range && summary.isLoading}
                  selected={metric === k ? true : compare === k ? "compare" : false}
                  compareColor={compare === k ? COMPARE_COLOR[k] : undefined}
                  onSelect={() => pickKpi(k)}
                />
              ))}
            </div>
            {filters.range ? (
              (series.isError && !rows.length) || (summary.isError && !summary.data) ? (
                <EmptyState
                  variant="error"
                  title="Couldn't load the overview"
                  description="Something went wrong fetching these numbers."
                  onRetry={() => {
                    if (series.isError) void series.refetch();
                    if (summary.isError) void summary.refetch();
                  }}
                  className="h-[460px] py-0"
                />
              ) : series.isLoading ? (
                <div
                  className="flex h-[460px] flex-col items-center justify-center gap-3 text-xs text-slate-600 dark:text-slate-400"
                  data-testid="chart-loading"
                >
                  <Loader2 className="h-6 w-6 animate-spin text-purple-300" strokeWidth={1.5} />
                  Loading chart...
                </div>
              ) : (
                <OverviewChart
                  rows={rows}
                  metric={metric}
                  compare={compare}
                  today={today}
                  loading={series.isFetching}
                  selectedDay={day}
                  onDayClick={setDay}
                />
              )
            ) : (
              <div className="flex h-[460px] items-center justify-center text-sm text-muted-foreground">
                Pick a date range to see the chart.
              </div>
            )}
          </div>
          <DayPanel
            day={day}
            metric={metric}
            rows={dayVideos.data}
            loading={dayVideos.isLoading}
            onClose={closeDay}
          />
        </section>

        <div className="grid gap-4 md:grid-cols-2">
          {visible.map((m) => (
            <div key={m} className={cn("h-full", !modules[m].half && "md:col-span-2")}>
              <LazyMount minHeight={modules[m].minHeight}>{modules[m].el}</LazyMount>
            </div>
          ))}
        </div>

        {editing && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex w-full flex-col items-center gap-3 rounded-xl border border-border py-10 text-primary"
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow">
                  <Plus className="h-6 w-6" />
                </span>
                <span className="text-lg font-semibold">Add More Widgets</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center">
              {layout.hidden.length ? (
                layout.hidden.map((m) => (
                  <DropdownMenuItem
                    key={m}
                    onSelect={() =>
                      setLayout({ ...layout, hidden: layout.hidden.filter((h) => h !== m) })
                    }
                  >
                    {MODULE_TITLE[m]}
                  </DropdownMenuItem>
                ))
              ) : (
                <DropdownMenuItem disabled>Every widget is on the page</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
