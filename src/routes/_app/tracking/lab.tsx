// The component lab: every shared component in its states, on the
// workspace's own tracking rows, for screenshots and for new pages to copy
// from. Not in the menu, and only in development builds.
//
// `?state=loading|empty|error` forces the table into that state.

import { createFileRoute, notFound } from "@tanstack/react-router";
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { toast } from "sonner";
import { useWorkspace } from "@/lib/workspace";
import {
  EMPTY,
  formatCompact,
  formatDate,
  formatEr,
  formatFull,
  formatGain,
  formatMoney,
  formatRelative,
  formatTooltipDate,
  formatVsYesterday,
  isErHigh,
  PLATFORM_LABEL,
  PLATFORM_MULTISELECT,
  viralLabel,
  viralTooltip,
  type Platform,
} from "@/lib/tracking/format";
import { fetchLabKpis } from "@/lib/tracking/lab-data";
import { fetchAccounts, fetchVideos, toApiSort, VIDEO_SORT_FIELD } from "@/lib/tracking/api/client";
import type { Platform as ApiPlatform, VideoRow } from "@/lib/tracking/api/types";
import { useCollections } from "@/lib/tracking/shell-data";
import { overviewDefaultRange } from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";
import {
  ACCOUNT_FILTER_METRICS,
  ACCOUNT_ISSUES,
  ACCOUNT_SORT_COLUMNS,
  COLLECTION_STEPS,
  ColumnPicker,
  DataTable,
  DateRangeFilter,
  DetailPane,
  EMPTY_FILTERS,
  EmptyState,
  FilterBuilder,
  KpiTile,
  matchesMetricFilters,
  MultiSelectFilter,
  PlatformIcon,
  PlatformToggles,
  PostingActivity,
  RowMenu,
  selectColumn,
  SortBuilder,
  Stepper,
  useOffsetInfinite,
  VIDEO_COLUMN_GROUPS,
  VIDEO_DEFAULT_COLUMNS,
  VIDEO_FILTER_METRICS,
  VIDEO_ISSUES,
  VIDEO_ROW_MENU,
  VIDEO_SORT_COLUMNS,
  VideoCard,
  type AdvancedFilters,
  type DayRange,
  type SortLevel,
} from "@/components/tracking";

type LabState = "loading" | "empty" | "error";

// Development builds only. A production build answers 404 here, and with the
// component compiled out the lab's code is not in the bundle at all.
export const Route = createFileRoute("/_app/tracking/lab")({
  validateSearch: (raw: Record<string, unknown>): { state?: LabState } =>
    raw.state === "loading" || raw.state === "empty" || raw.state === "error"
      ? { state: raw.state }
      : {},
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: import.meta.env.DEV ? Lab : () => null,
});

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section
      id={id}
      data-lab={id}
      className="space-y-3 rounded-xl border border-border bg-card p-4"
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Lab() {
  const { active } = useWorkspace();
  const ws = active?.id;
  return (
    <div className="space-y-4 p-4" data-testid="component-lab">
      <h1 className="text-xl font-semibold">Component lab</h1>
      <FormatSection />
      <FilterSection workspaceId={ws} />
      <KpiSection workspaceId={ws} />
      <TableSection workspaceId={ws} />
      <PostingSection workspaceId={ws} />
      <Section id="stepper" title="Stepper">
        <div className="space-y-3">
          <Stepper steps={COLLECTION_STEPS} current={0} />
          <Stepper steps={COLLECTION_STEPS} current={2} />
        </div>
      </Section>
      <Section id="empty" title="EmptyState">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-border">
            <EmptyState variant="filters" onReset={() => {}} onTrack={() => {}} />
          </div>
          <div className="rounded-lg border border-border">
            <EmptyState variant="none" onTrack={() => {}} />
          </div>
          <div className="rounded-lg border border-border">
            <EmptyState variant="error" onRetry={() => {}} />
          </div>
        </div>
      </Section>
    </div>
  );
}

// ---- formatting --------------------------------------------------------------------

function FormatSection() {
  const now = new Date();
  // Sample inputs from 2026-10-28, each run through our formatters.
  const rows: [string, string, string][] = [
    ["Compact (KPI Views, 7 days)", "3,416,902", formatCompact(3_416_902)],
    ["Compact (KPI Engagement)", "318,400", formatCompact(318_400)],
    ["Compact (row views)", "36,140", formatCompact(36_140)],
    ["Compact (under 1,000)", "684", formatCompact(684)],
    ["Full (pane)", "36,140", formatFull(36_140)],
    ["Gain (Daily Average)", "417,236", formatGain(417_236)],
    ["Vs yesterday", "23,655 vs 18,420", formatVsYesterday(23_655, 18_420) ?? ""],
    ["ER table / card", "4.6731", `${formatEr(4.6731)} / ${formatEr(4.6731, "card")}`],
    ["Viral", "0.31x, 29.5x", `${viralLabel(0.31)} / ${viralLabel(29.5)}`],
    ["Viral tooltip", "0.31x", viralTooltip(0.31)],
    [
      "Date / tooltip",
      "2026-10-22",
      `${formatDate("2026-10-22")} / ${formatTooltipDate("2026-10-22")}`,
    ],
    ["Relative", "17 min ago", formatRelative(new Date(now.getTime() - 17 * 60_000), now)],
    ["Money / empty", "1955 / null", `${formatMoney(1955)} / ${formatMoney(null)}`],
  ];
  return (
    <Section id="formatting" title="Formatting">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-1">Rule</th>
            <th>Input</th>
            <th>Shows</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([a, b, c]) => (
            <tr key={a} className="border-t border-border">
              <td className="py-1.5">{a}</td>
              <td className="text-muted-foreground">{b}</td>
              <td className="font-medium" data-format={a}>
                {c}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

// ---- filters ----------------------------------------------------------------------

function FilterSection({ workspaceId }: { workspaceId?: string }) {
  const accounts = useQuery({
    queryKey: ["tracking-api", "accounts", workspaceId],
    enabled: !!workspaceId,
    queryFn: () => fetchAccounts(workspaceId!),
  });
  const collections = useCollections(workspaceId);
  const [pickedAccounts, setPickedAccounts] = useState<string[]>([]);
  const [pickedPlatforms, setPickedPlatforms] = useState<string[]>([]);
  const [pickedCollections, setPickedCollections] = useState<string[]>([]);
  const [toggles, setToggles] = useState<Platform[]>(["tiktok", "instagram"]);
  const [range, setRange] = useState<DayRange | null>(overviewDefaultRange());
  const [lens, setLens] = useState<DayRange | null>(null);
  const [sort, setSort] = useState<SortLevel[]>([{ id: "lastRefreshedAt", desc: true }]);
  const [acctFilters, setAcctFilters] = useState<AdvancedFilters>(EMPTY_FILTERS);

  const accountOptions = [...(accounts.data ?? [])]
    .sort((a, b) => a.username.localeCompare(b.username))
    .map((a) => ({ value: a.id, label: `${a.username} (${a.platform})` }));

  return (
    <Section
      id="filters"
      title="MultiSelectFilter, DateRangeFilter, PlatformToggles, SortBuilder, FilterBuilder"
    >
      <div className="flex flex-wrap items-center gap-2" data-lab="filter-bar">
        <MultiSelectFilter
          placeholder="Select Collections"
          options={(collections.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
          value={pickedCollections}
          onChange={setPickedCollections}
          confirm={false}
          clearable={false}
          searchPlaceholder="Search collections..."
        />
        <MultiSelectFilter
          placeholder="All Accounts"
          options={accountOptions}
          value={pickedAccounts}
          onChange={setPickedAccounts}
          searchPlaceholder="Search accounts..."
        />
        <MultiSelectFilter
          placeholder="All Platforms"
          options={PLATFORM_MULTISELECT.map((p) => ({ value: p.value, label: p.label }))}
          value={pickedPlatforms}
          onChange={setPickedPlatforms}
        />
        <DateRangeFilter value={range} onChange={(r) => setRange(r)} className="ml-auto" />
      </div>
      <div className="flex flex-wrap items-center gap-3" data-lab="lens-bar">
        <PlatformToggles value={toggles} onChange={setToggles} />
        <DateRangeFilter
          variant="lens"
          value={lens}
          onChange={(r) => setLens(r)}
          onSaveDefault={() => toast.success("Saved as default")}
        />
        <SortBuilder
          columns={ACCOUNT_SORT_COLUMNS}
          value={sort}
          defaults={[{ id: "lastRefreshedAt", desc: true }]}
          onApply={setSort}
        />
        <FilterBuilder
          value={acctFilters}
          onChange={setAcctFilters}
          metrics={ACCOUNT_FILTER_METRICS}
          issues={ACCOUNT_ISSUES}
          hideIfNoPosts
          onExport={() => toast.message("Export Account Data")}
          exportLabel="Export Account Data"
        />
      </div>
      <p className="text-xs text-muted-foreground" data-lab="filter-state">
        accounts {pickedAccounts.length || "all"} · platforms {pickedPlatforms.join(",") || "all"} ·
        toggles {toggles.join(",") || "none"} · range{" "}
        {range ? `${range.from}..${range.to}` : "cleared"} · lens{" "}
        {lens ? `${lens.from}..${lens.to}` : "All Time"} · sort{" "}
        {sort.map((s) => `${s.id} ${s.desc ? "desc" : "asc"}`).join(", ")}
      </p>
    </Section>
  );
}

// ---- KPI tiles ---------------------------------------------------------------------

const KPI_KEYS = ["views", "engagement", "likes", "comments", "shares", "saves"] as const;
const KPI_TITLE: Record<(typeof KPI_KEYS)[number], string> = {
  views: "Views",
  engagement: "Engagement",
  likes: "Likes",
  comments: "Comments",
  shares: "Shares",
  saves: "Saves",
};

function KpiSection({ workspaceId }: { workspaceId?: string }) {
  const kpis = useQuery({
    queryKey: ["lab", "kpis", workspaceId],
    enabled: !!workspaceId,
    queryFn: () => fetchLabKpis(workspaceId!),
  });
  const [selected, setSelected] = useState<(typeof KPI_KEYS)[number]>("views");
  const k = kpis.data;
  const label = k ? `${formatDate(k.from)} - ${formatDate(k.to)}` : undefined;
  return (
    <Section id="kpi" title="KpiTile (imported org series, last 7 imported days)">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7" data-lab="kpi-strip">
        {KPI_KEYS.map((key) => (
          <KpiTile
            key={key}
            title={KPI_TITLE[key]}
            rangeLabel={label}
            value={k ? k[key] : null}
            selected={selected === key}
            onSelect={() => setSelected(key)}
          />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4" data-lab="kpi-cleared">
        <KpiTile title="Views" value={null} />
        <KpiTile title="Likes" value={null} />
      </div>
    </Section>
  );
}

// ---- data table ---------------------------------------------------------------------

function TableSection({ workspaceId }: { workspaceId?: string }) {
  const { state } = Route.useSearch();
  const [sorting, setSorting] = useState<SortingState>([{ id: "uploadDay", desc: true }]);
  const [visible, setVisible] = useState<string[]>([...VIDEO_DEFAULT_COLUMNS]);
  const [filters, setFilters] = useState<AdvancedFilters>(EMPTY_FILTERS);
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  const apiSort = toApiSort(sorting);
  const q = useOffsetInfinite<VideoRow>({
    queryKey: ["tracking-api", "videos", workspaceId, apiSort, platforms, state],
    enabled: !!workspaceId && state !== "loading",
    fetchPage: async (offset, limit) => {
      if (state === "error") throw new Error("forced by ?state=error");
      if (state === "empty") return { rows: [], total: 0 };
      return fetchVideos(
        workspaceId!,
        // The API tracks four platforms; Snapchat and X toggles match nothing yet.
        {
          platforms: platforms.filter((p): p is ApiPlatform => p !== "snapchat" && p !== "x"),
          sort: apiSort,
        },
        offset,
        limit,
      );
    },
  });
  const rows = useMemo(
    () =>
      q.rows.filter((r) =>
        matchesMetricFilters(filters.metrics, (m) =>
          m === "Views" ? r.views : m === "Likes" ? r.likes : m === "Comments" ? r.comments : null,
        ),
      ),
    [q.rows, filters.metrics],
  );
  const open = rows.find((r) => r.id === openId) ?? null;

  const columns = useMemo<ColumnDef<VideoRow, unknown>[]>(
    () => [
      selectColumn<VideoRow>(),
      {
        id: "account",
        header: "Account Name",
        size: 200,
        accessorFn: (r) => r.account.username,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate font-medium">{row.original.account.username}</span>
            <RowMenu
              items={VIDEO_ROW_MENU.map((label) => ({
                label,
                destructive: label.startsWith("Stop"),
                onSelect: () =>
                  label === "Copy Link"
                    ? void navigator.clipboard?.writeText(row.original.url)
                    : toast.message(`${label} is not part of the lab`),
              }))}
            />
          </div>
        ),
      },
      {
        id: "platform",
        header: "Platform",
        size: 80,
        enableSorting: false,
        cell: ({ row }) => <PlatformIcon platform={row.original.platform} size={24} />,
      },
      {
        id: "caption",
        header: "Caption",
        size: 280,
        // The API has no caption sort (engine.videoSortFields), so the header stays plain.
        enableSorting: false,
        cell: ({ row }) => (
          <span className="line-clamp-2 text-muted-foreground">{row.original.caption ?? ""}</span>
        ),
      },
      {
        id: "views",
        header: "Views",
        accessorFn: (r) => r.views,
        cell: ({ row }) => (
          <span title={`${formatFull(row.original.views)} views`}>
            {formatCompact(row.original.views)}
          </span>
        ),
      },
      {
        id: "likes",
        header: "Likes",
        accessorFn: (r) => r.likes,
        cell: ({ row }) => (row.original.likes == null ? EMPTY : formatCompact(row.original.likes)),
      },
      {
        id: "comments",
        header: "Comments",
        accessorFn: (r) => r.comments,
        cell: ({ row }) =>
          row.original.comments == null ? EMPTY : formatCompact(row.original.comments),
      },
      {
        id: "engagementRate",
        header: "Engagement Rate",
        accessorFn: (r) => r.engagementRate,
        cell: ({ row }) => {
          const high = isErHigh(row.original.engagementRate, 10);
          return (
            <span
              className={cn(
                high &&
                  "rounded-full border border-blue-500 px-2 py-0.5 text-blue-600 dark:text-blue-400",
              )}
            >
              {formatEr(row.original.engagementRate)}
            </span>
          );
        },
      },
      {
        id: "viralPerformance",
        header: "Viral Performance",
        size: 200,
        accessorFn: (r) => r.outlierMultiplier,
        cell: ({ row }) => (
          <span
            title={viralTooltip(row.original.outlierMultiplier)}
            className="text-muted-foreground"
          >
            {viralLabel(row.original.outlierMultiplier)}
          </span>
        ),
      },
      {
        id: "uploadDay",
        header: "Upload Date",
        accessorFn: (r) => r.uploadDay ?? "",
        cell: ({ row }) => formatDate(row.original.uploadDay),
      },
    ],
    [],
  );

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2" data-lab="table-toolbar">
      <span className="text-sm font-medium">
        {q.total != null ? `${formatFull(q.total)} Tracked Videos` : "Tracked Videos"}
      </span>
      <PlatformToggles value={platforms} onChange={setPlatforms} />
      <div className="ml-auto flex items-center gap-2">
        <SortBuilder
          columns={VIDEO_SORT_COLUMNS.filter((c) => VIDEO_SORT_FIELD[c.id])}
          value={sorting}
          defaults={[{ id: "uploadDay", desc: true }]}
          onApply={setSorting}
        />
        <FilterBuilder
          value={filters}
          onChange={setFilters}
          metrics={VIDEO_FILTER_METRICS}
          display
          individual
          tiktokShop
          issues={VIDEO_ISSUES}
          onExport={() => toast.message("Export Video Data is not part of the lab")}
        />
        <ColumnPicker
          groups={VIDEO_COLUMN_GROUPS}
          value={visible}
          defaults={VIDEO_DEFAULT_COLUMNS}
          onApply={setVisible}
        />
      </div>
    </div>
  );

  const list =
    filters.display === "grid" ? (
      <div
        className="grid h-full grid-cols-2 gap-3 overflow-y-auto p-1 md:grid-cols-4"
        data-lab="grid"
      >
        {rows.slice(0, 24).map((r) => (
          <VideoCard
            key={r.id}
            onOpen={setOpenId}
            video={{
              id: r.id,
              platform: r.platform,
              username: r.account.username,
              caption: r.caption,
              views: r.views,
              engagementRate: r.engagementRate,
              outlierMultiplier: r.outlierMultiplier,
              postedAt: r.uploadDay,
            }}
          />
        ))}
      </div>
    ) : (
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        total={q.total}
        hasNextPage={q.hasNextPage}
        fetchNextPage={q.fetchNextPage}
        isFetchingNextPage={q.isFetchingNextPage}
        isLoading={q.isLoading || state === "loading"}
        isError={q.isError}
        onRetry={q.retry}
        sorting={sorting}
        onSortingChange={setSorting}
        manualSorting
        columnVisibility={Object.fromEntries(
          VIDEO_COLUMN_GROUPS.flatMap((g) => g.columns.map((c) => [c.id, visible.includes(c.id)])),
        )}
        empty={
          <EmptyState
            variant={filters.metrics.length || platforms.length ? "filters" : "none"}
            onReset={() => {
              setFilters(EMPTY_FILTERS);
              setPlatforms([]);
            }}
            onTrack={() => toast.message("Track Videos is not part of the lab")}
          />
        }
        bulkActions={(ids) => (
          <span className="text-xs text-muted-foreground">
            {ids.length} ready for Add to Collections
          </span>
        )}
        onRowClick={(r) => setOpenId(r.id)}
        activeRowId={openId}
      />
    );

  return (
    <Section
      id="table"
      title="DataTable, ColumnPicker, row menu, VideoCard, DetailPane (real videos)"
    >
      {toolbar}
      <div
        className="h-[640px] overflow-hidden rounded-lg border border-border"
        data-lab="table-frame"
      >
        <DetailPane
          open={!!open}
          onClose={() => setOpenId(null)}
          header={
            open && (
              <div className="flex items-center gap-2">
                <PlatformIcon platform={open.platform} size={28} />
                <div className="min-w-0">
                  <p className="truncate font-semibold">@{open.account.username}</p>
                  <p className="text-xs text-muted-foreground">{PLATFORM_LABEL[open.platform]}</p>
                </div>
              </div>
            )
          }
          pane={
            open && (
              <div
                className="grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-3"
                data-lab="pane-latest"
              >
                {(
                  [
                    ["Latest Views", open.views],
                    ["Latest Likes", open.likes],
                    ["Latest Comments", open.comments],
                    ["Latest Saves", open.saves],
                    ["Latest Shares", open.shares],
                  ] as const
                ).map(([l, v]) => (
                  <div key={l}>
                    <p className="text-xs text-muted-foreground">{l}</p>
                    <p className="text-lg font-semibold tabular-nums">{formatFull(v)}</p>
                  </div>
                ))}
              </div>
            )
          }
        >
          {list}
        </DetailPane>
      </div>
    </Section>
  );
}

// ---- posting activity ------------------------------------------------------------------

function PostingSection({ workspaceId }: { workspaceId?: string }) {
  const q = useQuery({
    queryKey: ["tracking-api", "accounts", workspaceId],
    enabled: !!workspaceId,
    queryFn: () => fetchAccounts(workspaceId!),
  });
  const first = q.data?.[0]?.posting;
  const week = first ? `, ${formatDate(first.from)} - ${formatDate(first.to)}` : "";
  const accounts = [...(q.data ?? [])].sort((a, b) => a.username.localeCompare(b.username));
  return (
    <Section id="posting" title={`PostingActivity (last week${week})`}>
      <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        {accounts.map((a) => (
          <div
            key={a.id}
            className="flex items-center justify-between gap-3"
            data-account={`${a.username} (${a.platform})`}
          >
            <div className="flex min-w-0 items-center gap-2">
              <PlatformIcon platform={a.platform} size={20} />
              <span className="truncate text-sm">{a.username}</span>
            </div>
            <PostingActivity
              cells={a.posting.cells}
              total={a.posting.total}
              perDay={a.posting.perDay}
            />
          </div>
        ))}
      </div>
    </Section>
  );
}
