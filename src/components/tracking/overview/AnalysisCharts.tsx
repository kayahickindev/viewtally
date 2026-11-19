// Virality Analysis and Duration Analysis:
// black bar charts with their axis titles, band and bucket tooltips, and the
// Optimal Duration footer. Sizes, axis and type are set for 960, 1440 and
// 1920 px.

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompact, formatFull } from "@/lib/tracking/format";
import { DURATION_BRACKETS, VIRALITY_BANDS } from "@/lib/tracking/metrics";
import { barAxis, type Duration, type Virality } from "@/lib/tracking/overview-data";

/** The band names in the tooltip. */
const BAND_NAME: Record<string, string> = {
  "Below 1x": "Under par",
  "1x-5x": "Typical",
  "5x-10x": "Strong",
  "10x-25x": "Breakout",
  "25x-50x": "Standout",
  "50x-100x": "Exceptional",
  "100x+": "Off the charts",
};

const pct = (n: number, of: number) => `${(of ? (n / of) * 100 : 0).toFixed(1)}%`;

/** While loading: the module spinner; with nothing to count: one 0 tick and a note. */
function Frame({
  loading,
  empty,
  what,
  children,
}: {
  loading?: boolean;
  empty: boolean;
  what: string;
  children: ReactNode;
}) {
  if (loading)
    return (
      <div className="flex h-[372px] flex-col items-center justify-center gap-3 text-xs text-slate-600 dark:text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin text-purple-300" strokeWidth={1.5} />
        Loading {what}...
      </div>
    );
  return (
    <div className="relative">
      {children}
      {empty && (
        <p className="pointer-events-none absolute inset-x-0 top-[40%] text-center text-xs text-slate-500">
          No videos in this range.
        </p>
      )}
    </div>
  );
}

/** The empty axis: just the baseline. */
const EMPTY_AXIS = { domain: [0, 1] as [number, number], ticks: [0] };

function TipBox({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-w-40 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-md">
      {children}
    </div>
  );
}

const axis = { fontSize: 9, fill: "var(--ov-axis)" };
const title = { fontSize: 9, fill: "var(--ov-axis)", textAnchor: "middle" as const };
const MARGIN = { top: 22, right: 22, bottom: 52, left: 18 };
const FRAME =
  "[--ov-axis:#475569] [--ov-bar:#000] [--ov-grid:#e2e8f0] dark:[--ov-axis:#94a3b8] dark:[--ov-bar:#e2e8f0] dark:[--ov-grid:#1e293b]";

export function ViralityChart({
  data,
  loading,
}: {
  data: Virality | undefined;
  loading?: boolean;
}) {
  const total = data?.videosCount ?? 0;
  const rows = VIRALITY_BANDS.map(([band]) => ({ band, count: data?.bands[band] ?? 0 }));
  const top = Math.max(0, ...rows.map((r) => r.count));
  const y = top ? barAxis(top) : EMPTY_AXIS;
  return (
    <Frame loading={loading} empty={!top} what="virality analysis">
      <div className={`h-[372px] ${FRAME}`} data-testid="virality-chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={MARGIN} barCategoryGap="16%">
            <CartesianGrid vertical={false} stroke="var(--ov-grid)" />
            <XAxis
              dataKey="band"
              tick={axis}
              angle={-45}
              textAnchor="end"
              interval={0}
              tickLine={false}
              axisLine={{ stroke: "var(--ov-grid)" }}
              label={{
                value: "Virality Range",
                position: "insideBottom",
                offset: -44,
                style: title,
              }}
            />
            <YAxis
              tick={axis}
              tickLine={false}
              axisLine={false}
              domain={y.domain}
              ticks={y.ticks}
              interval={0}
              width={58}
              label={{ value: "Video Count", angle: -90, position: "insideLeft", style: title }}
            />
            <Tooltip
              cursor={{ fill: "var(--muted)" }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                if (!active || !r) return null;
                return (
                  <TipBox>
                    <p className="font-semibold">{BAND_NAME[r.band]}</p>
                    <p className="text-muted-foreground">{r.band}</p>
                    <p className="mt-1">
                      <span className="font-semibold tabular-nums">{formatFull(r.count)}</span>{" "}
                      videos
                    </p>
                    <p className="text-muted-foreground">{pct(r.count, total)} of all videos</p>
                  </TipBox>
                );
              }}
            />
            <Bar dataKey="count" fill="var(--ov-bar)" isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Frame>
  );
}

export function DurationChart({
  data,
  loading,
}: {
  data: Duration | undefined;
  loading?: boolean;
}) {
  const rows = DURATION_BRACKETS.map((bucket) => {
    const cell = data?.lengthBrackets[bucket];
    return { bucket, value: cell?.value ?? 0, count: cell?.count ?? 0 };
  });
  // The share is of every video in scope, timed or not.
  const total = data?.videosCount ?? 0;
  const top = Math.max(0, ...rows.map((r) => r.value));
  const y = top ? barAxis(top) : EMPTY_AXIS;
  return (
    <Frame loading={loading} empty={!top} what="duration analysis">
      <div className={FRAME} data-testid="duration-chart">
        <div className="h-[372px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={MARGIN} barCategoryGap="16%">
              <CartesianGrid vertical={false} stroke="var(--ov-grid)" />
              <XAxis
                dataKey="bucket"
                tick={axis}
                angle={-45}
                textAnchor="end"
                interval={0}
                tickLine={false}
                axisLine={{ stroke: "var(--ov-grid)" }}
                label={{
                  value: "Duration (seconds)",
                  position: "insideBottom",
                  offset: -44,
                  style: title,
                }}
              />
              <YAxis
                tick={axis}
                tickLine={false}
                axisLine={false}
                domain={y.domain}
                ticks={y.ticks}
                interval={0}
                width={58}
                tickFormatter={(v: number) => formatCompact(v)}
                label={{ value: "Average Views", angle: -90, position: "insideLeft", style: title }}
              />
              <Tooltip
                cursor={{ fill: "var(--muted)" }}
                content={({ active, payload }) => {
                  const r = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                  if (!active || !r) return null;
                  return (
                    <TipBox>
                      <p className="font-semibold">{r.bucket} seconds</p>
                      <p className="text-muted-foreground">Video Duration</p>
                      <p className="mt-1">
                        <span className="font-semibold tabular-nums">{formatFull(r.value)}</span>{" "}
                        avg views
                      </p>
                      <p>{r.count} videos at this length</p>
                      <p className="text-muted-foreground">{pct(r.count, total)} of all videos</p>
                    </TipBox>
                  );
                }}
              />
              <Bar dataKey="value" fill="var(--ov-bar)" isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="mx-3 flex items-center justify-between border-t border-border py-3 text-xs">
          <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
            <span className="h-1 w-1 rounded-full bg-slate-500" />
            Optimal Duration
          </span>
          <span data-testid="optimal-duration">
            <span className="text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              {data?.optimalLength ? data.optimalLength : "-"}
            </span>{" "}
            <span className="text-[10px] text-slate-500 dark:text-slate-400">sec</span>
          </span>
        </div>
      </div>
    </Frame>
  );
}
