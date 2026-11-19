// The video detail pane's body: the Latest card, the range
// bar, the KPI strip and chart for this one video (Cumulative by default
// here), and its Metrics Breakdown. Numbers come from /overview/series and
// /overview/summary with videoIds=[id]: the Overview's own routes, scoped to
// one video.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  ComposedChart,
  CartesianGrid,
  LabelList,
  Line,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BarChart3, Download, Eye, EyeOff, PencilLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fetchSeries, fetchSummary, fetchVideos } from "@/lib/tracking/api/client";
import type { VideoRow } from "@/lib/tracking/api/types";
import {
  EMPTY,
  formatAxisDate,
  formatCompact,
  formatDate,
  formatFull,
  formatTooltipDate,
  PLATFORM_LABEL,
  toDay,
} from "@/lib/tracking/format";
import { CHART_STORAGE_KEYS, readStored, writeStored } from "@/lib/tracking/url-state";
import {
  byDay,
  chartPoints,
  paneDefaultRange,
  PANE_METRICS,
  PANE_METRIC_LABEL,
  paneYTicks,
  type PaneMetric,
} from "@/lib/tracking/video-pane";
import { download, toCsv } from "@/lib/csv";
import { VIDEO_CSV, VIDEO_DOWNLOAD } from "@/lib/tracking/videos-page";
import { cn } from "@/lib/utils";
import { DateRangeFilter, type DayRange } from "../DateRangeFilter";
import { KpiTile } from "../KpiTile";
import { PlatformIcon } from "../PlatformIcon";
import { StaleNote } from "../StaleNote";

const MODULES = [
  { id: "kpis", label: "Metrics and chart" },
  { id: "breakdown", label: "Metrics Breakdown" },
] as const;
type ModuleId = (typeof MODULES)[number]["id"];

export function VideoDetailHeader({
  video,
  paused = false,
  now = new Date(),
}: {
  video: VideoRow;
  /** Its account is paused, so its numbers have stopped moving. */
  paused?: boolean;
  now?: Date;
}) {
  return (
    <div className="flex items-center gap-2">
      <PlatformIcon platform={video.platform} size={28} />
      <div className="min-w-0 flex-1">
        <a
          href={video.url}
          target="_blank"
          rel="noreferrer"
          className="block truncate font-semibold hover:underline"
        >
          @{video.account.username}
        </a>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {PLATFORM_LABEL[video.platform]}
          <StaleNote lastRefreshedAt={video.lastRefreshedAt} paused={paused} now={now} />
        </p>
      </div>
      <span
        aria-current="page"
        className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-foreground px-4 text-sm font-medium text-background"
      >
        <BarChart3 className="h-4 w-4" />
        Analytics
      </span>
    </div>
  );
}

export function VideoDetail({
  workspaceId,
  video,
  today = toDay(new Date()),
}: {
  workspaceId: string;
  video: VideoRow;
  today?: string;
}) {
  const [range, setRange] = useState<DayRange | null>(paneDefaultRange(today));
  const [metric, setMetric] = useState<PaneMetric>("views");
  const [mode, setMode] = useState<"daily" | "cumulative">("cumulative");
  const [labels, setLabels] = useState<boolean>(() =>
    readStored(CHART_STORAGE_KEYS.showDataLabels, false),
  );
  const [editing, setEditing] = useState(false);
  const [hidden, setHidden] = useState<ModuleId[]>([]);

  // "Latest" is lifetime, whatever lens the table has on.
  const latest = useQuery({
    queryKey: ["tracking-api", "video-latest", workspaceId, video.id],
    queryFn: async () => (await fetchVideos(workspaceId, { videoIds: [video.id] }, 0, 1)).rows[0],
  });
  const scope = { videoIds: [video.id], from: range?.from, to: range?.to };
  const series = useQuery({
    queryKey: ["tracking-api", "video-series", workspaceId, video.id, range],
    queryFn: () => fetchSeries(workspaceId, scope),
  });
  const summary = useQuery({
    queryKey: ["tracking-api", "video-summary", workspaceId, video.id, range],
    queryFn: () => fetchSummary(workspaceId, scope),
  });

  const l = latest.data ?? null;
  const rangeLabel = range ? `${formatDate(range.from)} - ${formatDate(range.to)}` : undefined;
  const cardLabel =
    range && range.from === paneDefaultRange(today).from && range.to === today
      ? "Last 7 Days"
      : rangeLabel;
  const points = useMemo(
    () => chartPoints(series.data ?? [], metric, mode, today),
    [series.data, metric, mode, today],
  );
  const yTicks = useMemo(() => paneYTicks(points.map((p) => p.value)), [points]);

  return (
    <div className="space-y-4 p-4" data-testid="video-detail">
      <div
        // Columns size to their labels, so "Latest Comments" reads in full.
        className="grid grid-cols-[repeat(4,max-content)] gap-x-5 gap-y-3 rounded-lg border border-border p-3"
        data-testid="pane-latest"
      >
        {(
          [
            ["Latest Views", l?.views],
            ["Latest Likes", l?.likes],
            ["Latest Comments", l?.comments],
            ["Latest Saves", l?.saves],
            ["Latest Shares", l?.shares],
          ] as const
        ).map(([label, v]) => (
          <div key={label}>
            <p className="whitespace-nowrap text-xs text-muted-foreground">{label}</p>
            <p className="text-lg font-semibold tabular-nums">
              {latest.isLoading ? "…" : v == null ? EMPTY : formatFull(v)}
            </p>
          </div>
        ))}
      </div>

      {/* One row that scrolls sideways in a narrow pane. */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-border pb-3 [scrollbar-width:none] [&>*]:shrink-0">
        <DateRangeFilter value={range} onChange={(r) => setRange(r)} today={today} />
        <Button
          variant="outline"
          size="sm"
          className="px-2.5 text-xs"
          onClick={() => setEditing((e) => !e)}
          aria-pressed={editing}
        >
          <PencilLine className="h-4 w-4" />
          {editing ? "Done" : "Edit Modules"}
        </Button>
      </div>

      {editing && (
        <div className="flex flex-wrap gap-4 rounded-lg border border-dashed border-border p-3 text-sm">
          {MODULES.map((m) => (
            <label key={m.id} className="flex items-center gap-2">
              <Checkbox
                checked={!hidden.includes(m.id)}
                onCheckedChange={(c) =>
                  setHidden((h) => (c ? h.filter((x) => x !== m.id) : [...h, m.id]))
                }
              />
              {m.label}
            </label>
          ))}
        </div>
      )}

      {!hidden.includes("kpis") && (
        <section className="space-y-3 rounded-lg border border-border p-3" data-testid="pane-kpis">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {PANE_METRICS.map((k) => (
              <KpiTile
                key={k}
                title={PANE_METRIC_LABEL[k]}
                rangeLabel={cardLabel}
                value={range ? (summary.data?.cards[k].value ?? null) : null}
                selected={metric === k}
                onSelect={() => setMetric(k)}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={(v) => v && setMode(v as "daily" | "cumulative")}
              className="rounded-md bg-muted p-0.5"
              aria-label="Chart mode"
            >
              <ToggleGroupItem
                value="daily"
                className="h-7 px-3 text-xs data-[state=on]:bg-background"
              >
                Daily
              </ToggleGroupItem>
              <ToggleGroupItem
                value="cumulative"
                className="h-7 px-3 text-xs data-[state=on]:bg-background"
              >
                Cumulative
              </ToggleGroupItem>
            </ToggleGroup>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="Show Data Labels"
              aria-pressed={labels}
              onClick={() => {
                writeStored(CHART_STORAGE_KEYS.showDataLabels, !labels);
                setLabels(!labels);
              }}
            >
              {labels ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            </Button>
          </div>
          {/* The pane chart runs to the fold, about 400 px at 1440 x 900. */}
          <div className="h-[400px]" data-testid="pane-chart">
            {range && points.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={points} margin={{ top: 16, right: 4, left: 4, bottom: 0 }}>
                  <defs>
                    <linearGradient id="paneFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(124 58 237)" stopOpacity={0.25} />
                      <stop offset="100%" stopColor="rgb(124 58 237)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis
                    dataKey="day"
                    tickFormatter={formatAxisDate}
                    tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    orientation="right"
                    tickFormatter={(v: number) => formatCompact(v)}
                    tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                    axisLine={false}
                    tickLine={false}
                    width={48}
                    ticks={yTicks}
                    domain={yTicks ? [yTicks[0], yTicks[yTicks.length - 1]] : ["auto", "auto"]}
                  />
                  <ChartTooltip content={<PaneTooltip metric={metric} mode={mode} />} />
                  <Area
                    type="monotone"
                    dataKey="solid"
                    stroke="rgb(124 58 237)"
                    strokeWidth={2}
                    fill="url(#paneFill)"
                    connectNulls={false}
                    isAnimationActive={false}
                  >
                    {labels && (
                      <LabelList
                        dataKey="value"
                        position="top"
                        formatter={(v: number | null) => (v == null ? "" : formatCompact(v))}
                        className="fill-foreground text-[10px]"
                      />
                    )}
                  </Area>
                  <Line
                    type="monotone"
                    dataKey="dashed"
                    stroke="rgb(124 58 237)"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                {series.isLoading
                  ? "Loading..."
                  : range
                    ? "No data in this range"
                    : "Pick a date range"}
              </div>
            )}
          </div>
        </section>
      )}

      {!hidden.includes("breakdown") && (
        <Breakdown
          video={video}
          rows={series.data ?? []}
          summary={range ? summary.data : undefined}
        />
      )}
    </div>
  );
}

function PaneTooltip({
  active,
  payload,
  metric,
  mode,
}: {
  active?: boolean;
  payload?: { payload: ReturnType<typeof chartPoints>[number] }[];
  metric: PaneMetric;
  mode: "daily" | "cumulative";
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const label = `${mode === "cumulative" ? "Total" : "Daily"} ${PANE_METRIC_LABEL[metric]}`;
  return (
    <div className="rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium">{formatTooltipDate(p.day)}</p>
      <p className="mt-1 flex justify-between gap-4">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-semibold tabular-nums">
          {p.value == null ? EMPTY : formatFull(p.value)}
        </span>
      </p>
      {p.delta != null && (
        <p
          className={cn(
            "tabular-nums",
            p.delta >= 0
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-red-600 dark:text-red-400",
          )}
        >
          {p.delta >= 0 ? "+" : "-"}
          {formatFull(Math.abs(p.delta))}
        </p>
      )}
    </div>
  );
}

function Breakdown({
  video,
  rows,
  summary,
}: {
  video: VideoRow;
  rows: Parameters<typeof byDay>[0];
  summary: Awaited<ReturnType<typeof fetchSummary>> | undefined;
}) {
  const [tab, setTab] = useState("averages");
  const days = useMemo(() => byDay(rows), [rows]);
  const s = summary;
  const avg = s
    ? ([
        ["D", "Daily Average", s.breakdown.daily, s.uploads.display.perDay],
        ["W", "Weekly Average", s.breakdown.weekly, s.uploads.display.perWeek],
      ] as const)
    : [];
  // A count can fall (TikTok rounds past 1M), so only a rise gets the "+".
  const gain = (m: { display: string; value: number | null }) =>
    m.value == null ? EMPTY : m.value < 0 ? m.display : `+${m.display}`;

  function exportTable() {
    const csv =
      tab === "averages"
        ? toCsv(
            avg.map(([, label, b, up]) =>
              [label, b.views.value, b.views.value, b.comments.value, b.likes.value, up].map((x) =>
                typeof x === "number" ? Math.round(x) : x,
              ),
            ),
            [
              "Period",
              "Average Views",
              "Average Views Gain",
              "Average Comments Gain",
              "Average Likes Gain",
              "Average Videos Uploaded",
            ],
            VIDEO_CSV,
          )
        : tab === "byDay"
          ? toCsv(
              days.map((d) => [formatDate(d.day), d.views, d.likes, d.comments, d.shares, d.saves]),
              ["Date", "Views", "Likes", "Comments", "Shares", "Saves"],
              VIDEO_CSV,
            )
          : toCsv(
              days.map((d) => [formatDate(d.day), d.uploads]),
              ["Date", "Videos Uploaded"],
              VIDEO_CSV,
            );
    download(`video-${video.id}-${tab}.csv`, csv, VIDEO_DOWNLOAD);
  }

  return (
    <section className="space-y-3 rounded-lg border border-border p-3" data-testid="pane-breakdown">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Metrics Breakdown</h3>
        <Button variant="outline" size="sm" onClick={exportTable}>
          <Download className="h-4 w-4" />
          Export Table Data
        </Button>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="averages">Averages</TabsTrigger>
          <TabsTrigger value="byDay">By Day</TabsTrigger>
          <TabsTrigger value="uploads">Upload Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="averages" className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-2 font-medium">Period</th>
                <th className="font-medium">Average Views</th>
                <th className="font-medium">Average Views Gain</th>
                <th className="font-medium">Average Comments Gain</th>
                <th className="font-medium">Average Likes Gain</th>
                <th className="font-medium">Average Videos Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {avg.map(([letter, label, b, up]) => (
                <tr key={label} className="border-t border-border" data-period={label}>
                  <td className="py-2">
                    <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-md bg-muted text-xs font-semibold">
                      {letter}
                    </span>
                    {label}
                  </td>
                  <td className="tabular-nums">
                    {b.views.value == null ? EMPTY : b.views.display}{" "}
                    <span className="text-xs text-muted-foreground">avg views</span>
                  </td>
                  {[b.views, b.comments, b.likes].map((m, i) => (
                    <td
                      key={i}
                      className={cn(
                        "tabular-nums",
                        (m.value ?? 0) < 0
                          ? "text-red-600 dark:text-red-400"
                          : "text-emerald-600 dark:text-emerald-400",
                      )}
                    >
                      {gain(m)}
                    </td>
                  ))}
                  <td>
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary dark:bg-primary/20 dark:text-purple-300">
                      {up}
                    </span>
                  </td>
                </tr>
              ))}
              {!avg.length && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-muted-foreground">
                    Pick a date range
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TabsContent>
        <TabsContent value="byDay" className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                {["Date", "Views", "Likes", "Comments", "Shares", "Saves"].map((h) => (
                  <th key={h} className="py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day} className="border-t border-border tabular-nums">
                  <td className="py-2">{formatDate(d.day)}</td>
                  {[d.views, d.likes, d.comments, d.shares, d.saves].map((v, i) => (
                    <td key={i}>
                      {v == null ? EMPTY : v < 0 ? `-${formatFull(-v)}` : `+${formatFull(v)}`}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TabsContent>
        <TabsContent value="uploads" className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-2 font-medium">Date</th>
                <th className="font-medium">Videos Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day} className="border-t border-border tabular-nums">
                  <td className="py-2">{formatDate(d.day)}</td>
                  <td>{d.uploads}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TabsContent>
      </Tabs>
    </section>
  );
}
