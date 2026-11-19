// The account detail pane: header with the Analytics and
// Videos pills, the summary card with the partial-tracking note, then the
// Overview modules scoped to the one account: range bar, KPI strip (with
// Followers and Following), the chart (Cumulative by default, dashed before
// tracking began), Most Viral Videos, Virality and Duration, and Metrics
// Breakdown. Every number comes from /api/v1 with accountIds=[id].

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  BarChart3,
  Download,
  Eye,
  EyeOff,
  PlayCircle,
  TrendingUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { download, toCsv } from "@/lib/csv";
import { Skeleton } from "@/components/ui/skeleton";
import {
  fetchAccount,
  fetchAccountDuration,
  fetchAccountSeries,
  fetchAccountSummary,
  fetchAccountTopVideos,
  fetchAccountVideos,
  type SeriesRow,
} from "@/lib/tracking/api/accounts-client";
import { apiGet } from "@/lib/tracking/api/client";
import type { AccountRow, Range, VideoRow } from "@/lib/tracking/api/types";
import {
  formatAxisDate,
  formatCompact,
  formatDate,
  formatEr,
  formatFull,
  formatGain,
  formatTooltipDate,
  PLATFORM_LABEL,
  toDay,
  viralLabel,
} from "@/lib/tracking/format";
import { DURATION_BRACKETS, VIRALITY_BANDS } from "@/lib/tracking/metrics";
import { matchPreset, overviewDefaultRange, PRESET_CARD_LABEL } from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";
import { DataTable } from "../data-table/DataTable";
import { useOffsetInfinite } from "../data-table/use-offset-infinite";
import { DateRangeFilter, type DayRange } from "../DateRangeFilter";
import { EmptyState } from "../EmptyState";
import { KpiTile } from "../KpiTile";
import { PlatformIcon } from "../PlatformIcon";
import { partialTrackingNote, videosTotal } from "./account-columns";

/**
 * Axis ticks keep up to two decimals ("1.35M", "1.4M", "1.45M"). The table's
 * one-decimal compact format rounds neighbouring ticks to the same label
 * ("8.3M" twice); two decimals keep the axis readable.
 */
export function axisCompact(v: number): string {
  const a = Math.abs(v);
  const [d, unit] = a >= 1e6 ? [1e6, "M"] : a >= 1e3 ? [1e3, "K"] : [1, ""];
  return `${Number((v / d).toFixed(2))}${unit}`;
}

export type AccountTab = "analytics" | "videos";

export function AccountPaneHeader({
  row,
  tab,
  onTab,
}: {
  row: AccountRow;
  tab: AccountTab;
  onTab: (t: AccountTab) => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="account-pane-header">
      <PlatformIcon platform={row.platform} size={28} />
      {/* The video count sits under the handle, beside the platform, so the
          handle keeps the row's width at the pane's default size. */}
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold" title={`@${row.username}`}>
          @{row.username}
        </p>
        <p className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
          {PLATFORM_LABEL[row.platform]}
          <span className="flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 text-[11px] leading-4 text-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {row.videosTracked} videos
          </span>
        </p>
      </div>
      <div
        className="ml-auto flex shrink-0 gap-1 rounded-full border border-border p-0.5"
        role="tablist"
      >
        {(
          [
            ["analytics", "Analytics", BarChart3],
            ["videos", "Videos", PlayCircle],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => onTab(id)}
            className={cn(
              "flex items-center gap-1.5 rounded-full px-3 py-1 text-sm",
              tab === id
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Card({
  title,
  children,
  className,
  action,
}: {
  title?: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  return (
    <section className={cn("rounded-xl border border-border bg-card p-3", className)}>
      {(title || action) && (
        <div className="mb-2 flex items-center justify-between gap-2">
          {title && <h3 className="text-sm font-semibold">{title}</h3>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function AccountDetailPane({
  workspaceId,
  row,
  tab,
}: {
  workspaceId: string;
  row: AccountRow;
  tab: AccountTab;
}) {
  const panel = useQuery({
    queryKey: ["tracking-api", "account", workspaceId, row.id],
    queryFn: () => fetchAccount(workspaceId, row.id),
  });
  const total = videosTotal(row);
  const p = panel.data;
  return (
    <div className="space-y-3 p-3" data-testid="account-pane">
      <Card>
        <div className="grid grid-cols-4 divide-x divide-border" data-testid="account-summary">
          {(
            [
              [
                "Viral Videos",
                p?.panel.display.viralVideos,
                p && `${p.panel.viralRate.toFixed(2)}%`,
              ],
              ["Avg Views", p?.panel.display.avgViews],
              ["Median Views", p?.panel.display.medianViews],
              ["Most Viewed", p?.panel.display.mostViewed],
            ] as const
          ).map(([label, value, chip]) => (
            <div key={label} className="min-w-0 px-3 first:pl-1">
              <p className="whitespace-nowrap text-xs text-muted-foreground">{label}</p>
              {value == null ? (
                <Skeleton className="mt-1 h-6 w-16" />
              ) : (
                <p className="flex items-baseline gap-1.5 text-lg font-semibold tabular-nums">
                  {value}
                  {chip && (
                    <span className="rounded bg-emerald-500/15 px-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                      {chip}
                    </span>
                  )}
                </p>
              )}
            </div>
          ))}
        </div>
        {row.videosTracked < total && (
          <p
            className="mt-3 flex items-start gap-2 border-t border-border pt-2 text-xs text-amber-700 dark:text-amber-400"
            data-testid="partial-note"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="text-balance">{partialTrackingNote(row.videosTracked, total)}</span>
          </p>
        )}
      </Card>
      {tab === "analytics" ? (
        <AnalyticsTab workspaceId={workspaceId} row={row} />
      ) : (
        <VideosTab workspaceId={workspaceId} row={row} />
      )}
    </div>
  );
}

// ---- analytics ----------------------------------------------------------------------

const KPIS = ["views", "engagement", "likes", "comments", "shares", "saves"] as const;
type Kpi = (typeof KPIS)[number];
const KPI_TITLE: Record<Kpi | "followers" | "following", string> = {
  views: "Views",
  engagement: "Engagement",
  likes: "Likes",
  comments: "Comments",
  shares: "Shares",
  saves: "Saves",
  followers: "Followers",
  following: "Following",
};

function AnalyticsTab({ workspaceId, row }: { workspaceId: string; row: AccountRow }) {
  const [range, setRange] = useState<DayRange | null>(overviewDefaultRange());
  const [kpi, setKpi] = useState<Kpi>("views");
  const [cumulative, setCumulative] = useState(true);
  const [labels, setLabels] = useState(false);
  const r: Range | undefined = range ? { from: range.from, to: range.to } : undefined;
  const key = ["tracking-api", "account-pane", workspaceId, row.id, r?.from, r?.to];
  const summary = useQuery({
    queryKey: [...key, "summary"],
    enabled: !!r,
    queryFn: () => fetchAccountSummary(workspaceId, row.id, r!),
  });
  const series = useQuery({
    queryKey: [...key, "series"],
    enabled: !!r,
    queryFn: () => fetchAccountSeries(workspaceId, row.id, r!),
  });
  const withFollowers = useQuery({
    queryKey: [...key, "followers"],
    enabled: !!r,
    queryFn: () => fetchAccount(workspaceId, row.id, r),
  });
  const preset = matchPreset(r ?? null, toDay(new Date()));
  // Cards read "Last 7 Days" for a preset, else the dates as the Overview's
  // cards show them ("11/10 - 11/16"): full dates did not fit beside a title.
  const label = r
    ? preset
      ? PRESET_CARD_LABEL[preset]
      : `${formatAxisDate(r.from)} - ${formatAxisDate(r.to)}`
    : undefined;
  const fc = withFollowers.data?.followersChange;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" data-testid="account-range-bar">
        <DateRangeFilter value={range} onChange={(v) => setRange(v)} />
      </div>
      {/* One row of full-width cards that scrolls sideways; a 4-column grid cut the
          period labels to "Last 7 Da…". */}
      <div
        className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [&>*]:shrink-0"
        data-testid="account-kpis"
      >
        {KPIS.map((k) => (
          <KpiTile
            key={k}
            title={KPI_TITLE[k]}
            rangeLabel={label}
            value={summary.data ? (summary.data.cards[k]?.value ?? null) : null}
            selected={kpi === k}
            onSelect={() => setKpi(k)}
            strip
          />
        ))}
        <KpiTile
          title="Followers"
          rangeLabel={fc ? `${formatGain(fc.change)} in range` : undefined}
          value={row.followers}
          strip
        />
        <KpiTile title="Following" value={row.following} strip />
      </div>
      <Card>
        <div className="mb-2 flex items-center gap-2">
          <div
            className="flex rounded-md border border-border p-0.5 text-xs"
            role="tablist"
            aria-label="Chart mode"
          >
            {(["Daily", "Cumulative"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={(m === "Cumulative") === cumulative}
                onClick={() => setCumulative(m === "Cumulative")}
                className={cn(
                  "rounded px-2.5 py-1",
                  (m === "Cumulative") === cumulative
                    ? "bg-background font-medium shadow-sm"
                    : "text-muted-foreground",
                )}
              >
                {m}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7"
            aria-label={labels ? "Hide data labels" : "Show data labels"}
            onClick={() => setLabels((v) => !v)}
          >
            {labels ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </Button>
        </div>
        {series.isLoading ? (
          <Skeleton className="h-56 w-full" />
        ) : (
          <AccountChart
            rows={series.data ?? []}
            metric={kpi}
            cumulative={cumulative}
            labels={labels}
            trackedFrom={row.firstTrackedAt?.slice(0, 10) ?? null}
          />
        )}
      </Card>
      <MostViral workspaceId={workspaceId} row={row} range={r} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Virality workspaceId={workspaceId} row={row} />
        <DurationCard workspaceId={workspaceId} row={row} />
      </div>
      <Breakdown summary={summary.data} series={series.data ?? []} username={row.username} />
    </>
  );
}

interface ChartPoint {
  day: string;
  value: number | null;
  pre: number | null;
  post: number | null;
}

/** Daily (gain per day) or cumulative points; days before `trackedFrom` draw dashed. */
export function chartPoints(
  rows: readonly SeriesRow[],
  metric: Kpi,
  cumulative: boolean,
  trackedFrom: string | null,
): ChartPoint[] {
  const val = (r: SeriesRow) => (r[metric] == null ? null : Number(r[metric]));
  const pts = rows.slice(1).map((r, i) => {
    const v = val(r);
    const prev = val(rows[i]);
    return { day: r.day, value: cumulative ? v : v == null ? null : v - (prev ?? 0) };
  });
  return pts.map((p, i) => {
    const pre = trackedFrom != null && p.day < trackedFrom;
    const nextIsPost = trackedFrom != null && pts[i + 1] && pts[i + 1].day >= trackedFrom;
    return {
      ...p,
      pre: pre ? p.value : null,
      // The solid line starts on the first tracked day; the dashed one joins it there.
      post: pre && !nextIsPost ? null : p.value,
    };
  });
}

function AccountChart({
  rows,
  metric,
  cumulative,
  labels,
  trackedFrom,
}: {
  rows: readonly SeriesRow[];
  metric: Kpi;
  cumulative: boolean;
  labels: boolean;
  trackedFrom: string | null;
}) {
  const data = useMemo(
    () => chartPoints(rows, metric, cumulative, trackedFrom),
    [rows, metric, cumulative, trackedFrom],
  );
  if (!data.length)
    return (
      <p className="py-16 text-center text-sm text-muted-foreground">No data in this range.</p>
    );
  return (
    // The pane chart runs to the fold, about 430 px at 1440 x 900.
    <div className="h-[430px]" data-testid="account-chart">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="acct-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.25} />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="day"
            tickFormatter={formatAxisDate}
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            orientation="right"
            tickFormatter={axisCompact}
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            tickLine={false}
            axisLine={false}
            width={48}
            domain={cumulative ? ["auto", "auto"] : [0, "auto"]}
          />
          <ChartTooltip
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const v = (payload[0].payload as ChartPoint).value;
              return (
                <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow">
                  <p className="font-medium">{formatTooltipDate(String(label))}</p>
                  <p>
                    {cumulative ? "Total " : ""}
                    {KPI_TITLE[metric]} {formatFull(v)}
                  </p>
                </div>
              );
            }}
          />
          <Area
            type="monotone"
            dataKey="pre"
            stroke="var(--primary)"
            strokeDasharray="5 4"
            fill="none"
            connectNulls={false}
            isAnimationActive={false}
            dot={false}
          />
          <Area
            type="monotone"
            dataKey="post"
            stroke="var(--primary)"
            strokeWidth={2}
            fill="url(#acct-fill)"
            connectNulls={false}
            isAnimationActive={false}
            dot={false}
            label={
              labels
                ? {
                    position: "top",
                    fontSize: 10,
                    fill: "var(--muted-foreground)",
                    formatter: (v: number) => formatCompact(v),
                  }
                : undefined
            }
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function MostViral({
  workspaceId,
  row,
  range,
}: {
  workspaceId: string;
  row: AccountRow;
  range?: Range;
}) {
  const [mode, setMode] = useState<"gains" | "total">("total");
  const q = useQuery({
    queryKey: [
      "tracking-api",
      "account-pane",
      workspaceId,
      row.id,
      "top",
      mode,
      range?.from,
      range?.to,
    ],
    enabled: mode === "total" || !!range,
    queryFn: () =>
      fetchAccountTopVideos(
        workspaceId,
        row.id,
        mode,
        range ?? { from: "2000-01-01", to: "2100-01-01" },
      ),
  });
  return (
    <Card
      title="Most Viral Videos"
      action={
        <div className="flex rounded-md border border-border p-0.5 text-xs">
          {(["gains", "total"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                "rounded px-2.5 py-1 capitalize",
                mode === m ? "bg-background font-medium shadow-sm" : "text-muted-foreground",
              )}
            >
              {m === "gains" ? "Gains" : "Total"}
            </button>
          ))}
        </div>
      }
    >
      <div className="space-y-2" data-testid="account-most-viral">
        {q.isLoading && <Skeleton className="h-24 w-full" />}
        {q.data?.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">No videos yet.</p>
        )}
        {q.data?.map((v, i) => (
          <a
            key={v.id}
            href={v.url}
            target="_blank"
            rel="noreferrer"
            className="flex gap-3 rounded-lg border border-border p-2 hover:bg-muted/40"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background">
              #{i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-sm">{v.caption}</p>
              <p className="text-xs text-muted-foreground">uploaded on {formatDate(v.uploadDay)}</p>
            </div>
            <dl className="grid shrink-0 grid-cols-2 gap-x-3 text-xs tabular-nums">
              <dt className="text-muted-foreground">Total Views</dt>
              <dd className="text-right font-medium">{formatFull(v.views)}</dd>
              <dt className="text-muted-foreground">Total Likes</dt>
              <dd className="text-right">{formatFull(v.likes)}</dd>
              <dt className="text-muted-foreground">Engagement Rate</dt>
              <dd className="text-right">{formatEr(v.engagementRate, "card")}</dd>
            </dl>
          </a>
        ))}
      </div>
    </Card>
  );
}

function SmallBars({ data, xLabel }: { data: { name: string; value: number }[]; xLabel: string }) {
  return (
    <div className="h-40">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 4, left: -20, bottom: 0 }}>
          <XAxis
            dataKey="name"
            tick={{ fontSize: 9, fill: "var(--muted-foreground)" }}
            interval={0}
            angle={-40}
            textAnchor="end"
            height={40}
            tickLine={false}
          />
          <YAxis
            tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
            tickFormatter={axisCompact}
            tickLine={false}
            axisLine={false}
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)" }}
            content={({ active, payload }) =>
              active && payload?.length ? (
                <div className="rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow">
                  {payload[0].payload.name}: {formatFull(payload[0].value as number)}
                </div>
              ) : null
            }
          />
          <Bar
            dataKey="value"
            fill="var(--foreground)"
            radius={[2, 2, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
      <p className="text-center text-xs text-muted-foreground">{xLabel}</p>
    </div>
  );
}

function Virality({ workspaceId, row }: { workspaceId: string; row: AccountRow }) {
  const q = useQuery({
    queryKey: ["tracking-api", "account-pane", workspaceId, row.id, "virality"],
    queryFn: () =>
      apiGet<{ bands: Record<string, number>; videosCount: number }>(
        "overview/virality",
        workspaceId,
        {
          accountIds: [row.id],
        },
      ),
  });
  return (
    <Card title="Virality Analysis" className="text-center">
      {q.data ? (
        <SmallBars
          data={VIRALITY_BANDS.map(([name]) => ({ name, value: q.data.bands[name] ?? 0 }))}
          xLabel="Virality Range"
        />
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
    </Card>
  );
}

function DurationCard({ workspaceId, row }: { workspaceId: string; row: AccountRow }) {
  const q = useQuery({
    queryKey: ["tracking-api", "account-pane", workspaceId, row.id, "duration"],
    queryFn: () => fetchAccountDuration(workspaceId, row.id),
  });
  return (
    <Card title="Duration Analysis" className="text-center">
      {q.data ? (
        <>
          <SmallBars
            data={DURATION_BRACKETS.map((name) => ({
              name,
              value: q.data.lengthBrackets[name]?.value ?? 0,
            }))}
            xLabel="Duration (seconds)"
          />
          <p
            className="mt-2 flex items-baseline justify-center gap-1.5 text-sm"
            data-testid="optimal-duration"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-primary" />
            Optimal Duration
            <span className="text-lg font-semibold">{q.data.optimalLength || "-"}</span>
            <span className="text-xs text-muted-foreground">sec</span>
          </p>
        </>
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
    </Card>
  );
}

type BreakdownTab = "averages" | "byDay" | "uploads";

function Breakdown({
  summary,
  series,
  username,
}: {
  summary?: Awaited<ReturnType<typeof fetchAccountSummary>>;
  series: readonly SeriesRow[];
  username: string;
}) {
  const [tab, setTab] = useState<BreakdownTab>("averages");
  const byDay = series.slice(1).map((r, i) => ({
    day: r.day,
    views: r.views - series[i].views,
    likes: (r.likes ?? 0) - (series[i].likes ?? 0),
    comments: (r.comments ?? 0) - (series[i].comments ?? 0),
    uploads: r.uploads,
  }));
  const exportCsv = () =>
    download(
      `${username}-metrics.csv`,
      toCsv(
        byDay.map((d) => [d.day, d.views, d.likes, d.comments, d.uploads]),
        ["day", "views_gained", "likes_gained", "comments_gained", "uploads"],
        { guardFormulas: true },
      ),
    );
  const cell = (period: "daily" | "weekly", k: string) => summary?.breakdown[period][k]?.value;
  return (
    <Card title="Metrics Breakdown">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex rounded-md border border-border p-0.5 text-xs" role="tablist">
          {(
            [
              ["averages", "Averages"],
              ["byDay", "By Day"],
              ["uploads", "Upload Activity"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "rounded px-2.5 py-1",
                tab === id ? "bg-muted font-medium" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={exportCsv}
          disabled={!byDay.length}
        >
          <Download className="h-3.5 w-3.5" />
          Export Table Data
        </Button>
      </div>
      <div className="overflow-x-auto" data-testid="account-breakdown">
        {tab === "averages" && (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5 font-medium">Period</th>
                <th className="font-medium">Average Views</th>
                <th className="font-medium">Average Views Gain</th>
                <th className="font-medium">Average Comments Gain</th>
                <th className="font-medium">Average Likes Gain</th>
              </tr>
            </thead>
            <tbody>
              {(["daily", "weekly"] as const).map((period) => (
                <tr key={period} className="border-t border-border">
                  <td className="py-2 font-medium">
                    {period === "daily" ? "Daily Average" : "Weekly Average"}
                  </td>
                  <td className="tabular-nums">{formatFull(cell(period, "views"))}</td>
                  {(["views", "comments", "likes"] as const).map((k) => {
                    const v = cell(period, k);
                    return (
                      <td key={k} className="tabular-nums text-emerald-600 dark:text-emerald-400">
                        {v == null ? (
                          "-"
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <TrendingUp className="h-3 w-3" />
                            {formatGain(v)}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "byDay" && (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5 font-medium">Day</th>
                <th className="font-medium">Views Gain</th>
                <th className="font-medium">Likes Gain</th>
                <th className="font-medium">Comments Gain</th>
              </tr>
            </thead>
            <tbody>
              {[...byDay].reverse().map((d) => (
                <tr key={d.day} className="border-t border-border tabular-nums">
                  <td className="py-1.5">{formatDate(d.day)}</td>
                  <td>{formatGain(d.views)}</td>
                  <td>{formatGain(d.likes)}</td>
                  <td>{formatGain(d.comments)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "uploads" && (
          <div className="space-y-2 text-sm">
            <p>
              Average Videos Uploaded:{" "}
              <span className="font-medium">{summary?.uploads.display.perDay ?? "-"}</span> per day,{" "}
              <span className="font-medium">{summary?.uploads.display.perWeek ?? "-"}</span> per
              week
            </p>
            <SmallBars
              data={byDay.map((d) => ({ name: formatAxisDate(d.day), value: d.uploads }))}
              xLabel="Videos uploaded"
            />
          </div>
        )}
      </div>
    </Card>
  );
}

// ---- videos tab ---------------------------------------------------------------------

function VideosTab({ workspaceId, row }: { workspaceId: string; row: AccountRow }) {
  const q = useOffsetInfinite<VideoRow>({
    queryKey: ["tracking-api", "account-pane", workspaceId, row.id, "videos"],
    fetchPage: (offset, limit) => fetchAccountVideos(workspaceId, row.id, offset, limit),
  });
  const columns = useMemo<ColumnDef<VideoRow, unknown>[]>(
    () => [
      {
        id: "caption",
        header: "Caption",
        size: 260,
        cell: ({ row: r }) => (
          <a
            href={r.original.url}
            target="_blank"
            rel="noreferrer"
            className="line-clamp-2 text-muted-foreground hover:text-foreground"
            // No caption shows blank, as the platforms do.
            aria-label={r.original.caption ? undefined : "Open video"}
            onClick={(e) => e.stopPropagation()}
          >
            {r.original.caption}
          </a>
        ),
      },
      {
        id: "views",
        header: "Views",
        size: 80,
        cell: ({ row: r }) => (
          <span title={`${formatFull(r.original.views)} views`}>
            {formatCompact(r.original.views)}
          </span>
        ),
      },
      {
        id: "engagementRate",
        header: "Engagement Rate",
        size: 100,
        cell: ({ row: r }) => formatEr(r.original.engagementRate),
      },
      {
        id: "viral",
        header: "Viral Performance",
        size: 160,
        cell: ({ row: r }) => (
          <span className="text-muted-foreground">{viralLabel(r.original.outlierMultiplier)}</span>
        ),
      },
      {
        id: "uploadDay",
        header: "Upload Date",
        size: 100,
        cell: ({ row: r }) => formatDate(r.original.uploadDay),
      },
    ],
    [],
  );
  return (
    <div
      className="h-[560px] overflow-hidden rounded-xl border border-border"
      data-testid="account-videos"
    >
      <DataTable
        columns={columns}
        data={q.rows}
        getRowId={(v) => v.id}
        total={q.total}
        hasNextPage={q.hasNextPage}
        fetchNextPage={q.fetchNextPage}
        isFetchingNextPage={q.isFetchingNextPage}
        isLoading={q.isLoading}
        isError={q.isError}
        onRetry={q.retry}
        rowHeight={56}
        empty={
          <EmptyState
            variant="none"
            title="No videos yet."
            description="This account's videos appear after its first refresh."
          />
        }
      />
    </div>
  );
}
