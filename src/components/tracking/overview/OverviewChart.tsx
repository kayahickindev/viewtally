// The Overview's big chart (checked at 960, 1440 and 1920 px): a
// smooth purple-600 area with the value axis on the right labelled at both
// ends, every other day on the x axis, the dashed incomplete today, a faint
// watermark, Daily | Cumulative, Display Options and the day tooltip. A second
// KPI card adds a blue-200 comparison series on its own axis, which moves the
// main axis to the left. Clicking a day opens the "Metrics from {date}" panel.

import { useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Area,
  ComposedChart,
  CartesianGrid,
  LabelList,
  Line,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ChevronDown, ChevronUp, Eye, Zap } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  formatAxisDate,
  formatCompact,
  formatFull,
  formatTooltipDate,
  formatVsYesterday,
} from "@/lib/tracking/format";
import {
  axisDays,
  chartPoints,
  COMPARE_COLOR,
  KPI_TITLE,
  valueAxis,
  withTodayHeld,
  type KpiKey,
  type SeriesRow,
} from "@/lib/tracking/overview-data";
import { CHART_STORAGE_KEYS, readStored, writeStored } from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";
import { BRAND_WATERMARK } from "@/lib/brand";

type ChartMode = "daily" | "cumulative";

// Purple-600 and blue-200, a step
// lighter in the dark scheme so the line holds its contrast.
const MAIN = "var(--ov-main)";
const COMPARE = "var(--ov-compare)";
const CHART_VARS =
  "[--ov-main:#9333ea] [--ov-compare:var(--ov-compare-light)] dark:[--ov-compare:var(--ov-compare-dark)] [--ov-grid:#f1f5f9] [--ov-fill:0.1] dark:[--ov-fill:0.3] dark:[--ov-main:#c084fc] dark:[--ov-grid:#1e293b]";

const HEIGHT = 460;
const MARGIN = { top: 15, right: 0, bottom: 0, left: 10 };
const X_AXIS_H = 30;
const RIGHT_AXIS_W = 62;
const LEFT_AXIS_W = 74;

interface Point {
  day: string;
  value: number | null;
  previous: number | null;
  uploads: number;
  held: number | null;
  /** The area: every point but Cumulative's lead-in day. */
  area: number | null;
  /** Cumulative's dashed lead-in, from the day before the range to its first day. */
  lead: number | null;
  compare: number | null;
  comparePrevious: number | null;
  compareHeld: number | null;
}

function buildPoints(
  rows: readonly SeriesRow[],
  metric: KpiKey,
  compare: KpiKey | null,
  mode: ChartMode,
  today: string,
): Point[] {
  const main = withTodayHeld(chartPoints(rows, metric, mode), today);
  const other = compare ? withTodayHeld(chartPoints(rows, compare, mode), today) : null;
  const leadIn = mode === "cumulative" && main.length > 1;
  return main.map((p, i) => ({
    day: p.day,
    value: p.value,
    previous: p.previous,
    uploads: p.uploads,
    held: p.held,
    area: leadIn && i === 0 ? null : p.value,
    lead: leadIn && i <= 1 ? p.value : null,
    compare: other?.[i]?.value ?? null,
    comparePrevious: other?.[i]?.previous ?? null,
    compareHeld: other?.[i]?.held ?? null,
  }));
}

function Delta({ value, previous }: { value: number | null; previous: number | null }) {
  if (value == null || previous == null) return null;
  const delta = value - previous;
  const vs = formatVsYesterday(value, previous);
  const up = delta >= 0;
  return (
    <div className="text-right">
      <p
        className={cn(
          "flex items-center justify-end gap-0.5 text-xs font-semibold tabular-nums",
          up ? "text-emerald-500" : "text-red-500",
        )}
      >
        {up ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        {formatCompact(Math.abs(delta))}
      </p>
      {vs && (
        <p className="mt-1 text-[11px] text-slate-500 tabular-nums dark:text-slate-400">{vs}</p>
      )}
    </div>
  );
}

function DayTooltip({
  active,
  payload,
  metric,
  compare,
  mode,
  today,
}: {
  active?: boolean;
  payload?: { payload: Point }[];
  metric: KpiKey;
  compare: KpiKey | null;
  mode: ChartMode;
  today?: string;
}) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const kind = mode === "daily" ? "Daily" : "Total";
  const block = (
    key: KpiKey,
    color: string,
    value: number | null,
    previous: number | null,
    testid?: string,
  ) => (
    <div className="border-t border-slate-200/80 pt-3 dark:border-slate-700/80">
      <p className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
        <span className="h-2 w-2 rounded-full" style={{ background: color }} />
        {kind} {KPI_TITLE[key]}
      </p>
      <div className="mt-2 flex items-end justify-between gap-4">
        <p
          className="text-2xl font-semibold leading-none text-slate-700 tabular-nums dark:text-slate-100"
          data-testid={testid}
        >
          {formatFull(value)}
        </p>
        <Delta value={value} previous={previous} />
      </div>
    </div>
  );
  return (
    <div
      className="w-80 space-y-3 rounded-xl bg-white/60 p-4 shadow-[0_8px_30px_rgb(15_23_42/0.10)] backdrop-blur-md dark:bg-slate-900/70"
      data-testid="chart-tooltip"
    >
      <div className="flex items-start justify-between gap-4">
        <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Videos Uploaded</p>
        <p className="text-right text-xs text-slate-500 dark:text-slate-400">
          {formatTooltipDate(p.day)}
          {p.day === today && (
            // The same UTC day the presets end on; it is still being collected.
            <span className="block">so far today (UTC)</span>
          )}
        </p>
      </div>
      <div className="flex items-center justify-between gap-4">
        <p className="text-2xl font-semibold leading-none text-slate-700 tabular-nums dark:text-slate-100">
          {p.uploads}
        </p>
        <span className="rounded-full border border-slate-400 px-2 py-1 text-xs text-slate-500 dark:text-slate-400">
          Click to see videos
        </span>
      </div>
      {block(metric, MAIN, p.value, p.previous, "tooltip-value")}
      {compare && block(compare, COMPARE, p.compare, p.comparePrevious)}
    </div>
  );
}

/** An x label: the first day starts at the plot's edge and the last ends at it, like ECharts. */
function DayTick({
  x,
  y,
  payload,
  first,
  last,
}: {
  x?: number;
  y?: number;
  payload?: { value: string };
  first: string;
  last: string;
}) {
  const v = payload?.value ?? "";
  const anchor = v === first ? "start" : v === last ? "end" : "middle";
  return (
    <text
      x={x}
      y={(y ?? 0) + 12}
      textAnchor={anchor}
      className="fill-slate-600 text-[11px] font-semibold dark:fill-slate-400"
    >
      {formatAxisDate(v)}
    </text>
  );
}

function ValueTick({
  x,
  y,
  payload,
  side,
  color,
}: {
  x?: number;
  y?: number;
  payload?: { value: number };
  side: "left" | "right";
  color?: string;
}) {
  return (
    <text
      x={(x ?? 0) + (side === "right" ? 12 : -12)}
      y={(y ?? 0) + 4}
      textAnchor={side === "right" ? "start" : "end"}
      className={cn("text-[11px] font-semibold", !color && "fill-slate-600 dark:fill-slate-400")}
      style={color ? { fill: color } : undefined}
    >
      {formatCompact(payload?.value ?? 0)}
    </text>
  );
}

export function OverviewChart({
  rows,
  metric,
  compare = null,
  today,
  loading,
  selectedDay,
  onDayClick,
}: {
  rows: readonly SeriesRow[];
  metric: KpiKey;
  /** The second selected KPI card, drawn against its own axis. */
  compare?: KpiKey | null;
  today: string;
  loading?: boolean;
  /** The day whose panel is open; it keeps its dot. */
  selectedDay?: string | null;
  onDayClick: (day: string) => void;
}) {
  // Default Daily, in memory like the other Overview state.
  const [mode, setMode] = useState<ChartMode>("daily");
  const [labels, setLabels] = useState<boolean>(() =>
    readStored(CHART_STORAGE_KEYS.showDataLabels, false),
  );
  const points = useMemo(
    () => buildPoints(rows, metric, compare, mode, today),
    [rows, metric, compare, mode, today],
  );
  const num = (xs: (number | null)[]) => xs.filter((v): v is number => v != null);
  const mainValues = num(points.flatMap((p) => [p.value, p.held]));
  // Nothing happened in scope: the baseline only and a note, not an invented 0 to 0.15 axis.
  const empty = !mainValues.some((v) => v !== 0);
  const mainAxis = empty
    ? { domain: [0, 1] as [number, number], ticks: [0] }
    : valueAxis(mainValues);
  const compareAxis = compare
    ? valueAxis(num(points.flatMap((p) => [p.compare, p.compareHeld])))
    : null;
  const days = points.map((p) => p.day);
  const ticks = axisDays(days, mode);
  const left = compare ? LEFT_AXIS_W : 10;
  const selected = selectedDay ? points.find((p) => p.day === selectedDay) : undefined;

  // The crosshair's horizontal half and its value pill on the main axis (ECharts' axisPointer).
  const box = useRef<HTMLDivElement>(null);
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [tipActive, setTipActive] = useState(false);
  const plotTop = MARGIN.top;
  const plotBottom = HEIGHT - X_AXIS_H;
  const pointerValue =
    pointerY == null
      ? null
      : mainAxis.domain[1] -
        ((pointerY - plotTop) / (plotBottom - plotTop)) * (mainAxis.domain[1] - mainAxis.domain[0]);
  const pointerOn = tipActive && pointerY != null && pointerY >= plotTop && pointerY <= plotBottom;

  return (
    <div
      className={cn("relative", CHART_VARS)}
      style={
        compare
          ? ({
              "--ov-compare-light": COMPARE_COLOR[compare].light,
              "--ov-compare-dark": COMPARE_COLOR[compare].dark,
            } as CSSProperties)
          : undefined
      }
      data-testid="overview-chart"
      data-mode={mode}
      data-compare={compare ?? undefined}
    >
      <div className="absolute top-[28px] z-10 flex items-center gap-2" style={{ left: left - 2 }}>
        <div
          role="radiogroup"
          aria-label="Chart mode"
          className="inline-flex h-8 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800"
        >
          {(["daily", "cumulative"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                "rounded-md px-3 text-xs font-medium text-slate-600 transition-colors dark:text-slate-400",
                mode === m &&
                  "bg-white text-slate-700 shadow-sm dark:bg-slate-600 dark:text-slate-50",
              )}
            >
              {m === "daily" ? "Daily" : "Cumulative"}
            </button>
          ))}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Display Options"
              className="flex h-[30px] w-[34px] items-center justify-center rounded-lg bg-slate-100 text-slate-400 hover:text-slate-600 dark:bg-slate-800 dark:hover:text-slate-200"
            >
              <Eye className="h-3.5 w-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-48">
            <DropdownMenuLabel className="text-xs font-medium text-slate-500">
              Display Options
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={labels}
              onCheckedChange={(c) => {
                setLabels(!!c);
                writeStored(CHART_STORAGE_KEYS.showDataLabels, !!c);
              }}
            >
              Show Data Labels
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div
        aria-hidden
        hidden={empty}
        className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-center gap-3 text-slate-500/20 select-none dark:text-slate-400/[0.07]"
        style={{ height: plotBottom }}
      >
        <Zap className="h-12 w-12 fill-current" strokeWidth={0} />
        <span className="text-5xl font-bold tracking-tight">{BRAND_WATERMARK}</span>
      </div>
      {empty && (
        <p
          className="pointer-events-none absolute inset-x-0 top-[45%] z-10 text-center text-sm text-slate-500 dark:text-slate-400"
          data-testid="chart-empty"
        >
          No {KPI_TITLE[metric].toLowerCase()} in this range.
        </p>
      )}
      <div
        ref={box}
        className={cn("relative w-full transition-opacity", loading && "opacity-50")}
        style={{ height: HEIGHT }}
        onMouseMove={(e) => {
          const r = box.current?.getBoundingClientRect();
          if (r) setPointerY(e.clientY - r.top);
        }}
        onMouseLeave={() => setPointerY(null)}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={points}
            margin={compare ? { ...MARGIN, left: 0 } : MARGIN}
            onMouseMove={(e) => setTipActive(!!e?.isTooltipActive)}
            onMouseLeave={() => setTipActive(false)}
            onClick={(e) => {
              const day = (e?.activePayload?.[0]?.payload as Point | undefined)?.day;
              if (day) onDayClick(day);
            }}
            style={{ cursor: "pointer" }}
          >
            <defs>
              <linearGradient id="ov-fill-compare" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={COMPARE} stopOpacity={0.12} />
                <stop offset="100%" stopColor={COMPARE} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="ov-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={MAIN} style={{ stopOpacity: "var(--ov-fill)" }} />
                <stop offset="100%" stopColor={MAIN} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--ov-grid)" />
            <XAxis
              dataKey="day"
              ticks={ticks}
              interval={0}
              tickLine={false}
              axisLine={{ stroke: "var(--border)" }}
              height={X_AXIS_H}
              padding={{ left: 0, right: 0 }}
              tick={<DayTick first={ticks[0]} last={ticks[ticks.length - 1]} />}
            />
            <YAxis
              yAxisId="main"
              orientation={compare ? "left" : "right"}
              domain={mainAxis.domain}
              ticks={mainAxis.ticks}
              interval={0}
              tickLine={false}
              axisLine={{ stroke: "var(--border)" }}
              width={compare ? LEFT_AXIS_W : RIGHT_AXIS_W}
              tick={
                <ValueTick side={compare ? "left" : "right"} color={compare ? MAIN : undefined} />
              }
              label={
                compare
                  ? {
                      value: KPI_TITLE[metric],
                      angle: -90,
                      position: "insideLeft",
                      offset: 4,
                      style: { fill: MAIN, fontSize: 12, fontWeight: 600 },
                    }
                  : undefined
              }
            />
            {compare && compareAxis && (
              <YAxis
                yAxisId="compare"
                orientation="right"
                domain={compareAxis.domain}
                ticks={compareAxis.ticks}
                interval={0}
                tickLine={false}
                axisLine={{ stroke: "var(--border)" }}
                width={RIGHT_AXIS_W + 16}
                tick={<ValueTick side="right" color={COMPARE} />}
                label={{
                  value: KPI_TITLE[compare],
                  angle: 90,
                  position: "insideRight",
                  offset: 4,
                  style: { fill: COMPARE, fontSize: 12, fontWeight: 600 },
                }}
              />
            )}
            <Tooltip
              content={<DayTooltip metric={metric} compare={compare} mode={mode} today={today} />}
              cursor={{ stroke: "#64748b", strokeDasharray: "4 4", strokeWidth: 1 }}
              offset={20}
              isAnimationActive={false}
              wrapperStyle={{ zIndex: 20, outline: "none" }}
            />
            {compare && (
              <Area
                yAxisId="compare"
                type="monotone"
                dataKey="compare"
                stroke={COMPARE}
                strokeWidth={2.5}
                fill="url(#ov-fill-compare)"
                dot={false}
                activeDot={false}
                animationDuration={800}
                legendType="none"
              />
            )}
            {compare && (
              <Line
                yAxisId="compare"
                type="linear"
                dataKey="compareHeld"
                stroke={COMPARE}
                strokeDasharray="5 4"
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
                legendType="none"
              />
            )}
            <Area
              yAxisId="main"
              type="monotone"
              dataKey="area"
              stroke={MAIN}
              strokeWidth={2.5}
              fill="url(#ov-fill)"
              activeDot={false}
              animationDuration={800}
            >
              {labels && (
                <LabelList
                  dataKey="area"
                  position="top"
                  formatter={(v: number) => formatCompact(v)}
                  style={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                />
              )}
            </Area>
            <Line
              yAxisId="main"
              type="linear"
              dataKey="lead"
              stroke={MAIN}
              strokeOpacity={0.4}
              strokeDasharray="5 4"
              strokeWidth={1.5}
              dot={(props: { cx?: number; cy?: number; index?: number; value?: unknown }) =>
                props.index === 0 && props.value != null && props.cy != null ? (
                  <circle
                    key="lead-dot"
                    cx={props.cx}
                    cy={props.cy}
                    r={4}
                    fill="var(--background)"
                    stroke={MAIN}
                    strokeOpacity={0.4}
                    strokeWidth={1.5}
                  />
                ) : (
                  <g key={`lead-${props.index}`} />
                )
              }
              activeDot={false}
              isAnimationActive={false}
              legendType="none"
            />
            <Line
              yAxisId="main"
              type="linear"
              dataKey="held"
              stroke={MAIN}
              strokeDasharray="5 4"
              strokeWidth={1.5}
              dot={false}
              activeDot={false}
              isAnimationActive={false}
              legendType="none"
            />
            {selected?.value != null && (
              <ReferenceDot
                yAxisId="main"
                x={selected.day}
                y={selected.value}
                r={5}
                fill={MAIN}
                stroke="var(--background)"
                strokeWidth={2}
                ifOverflow="visible"
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
        {pointerOn && pointerValue != null && (
          <div
            aria-hidden
            className="pointer-events-none absolute"
            style={{
              top: pointerY!,
              left: left,
              right: compare ? RIGHT_AXIS_W + 16 : RIGHT_AXIS_W,
            }}
          >
            <div className="border-t border-dashed border-slate-400" />
            <span
              className={cn(
                "absolute -translate-y-1/2 rounded-md bg-slate-800 px-2 py-1 text-xs font-semibold text-white tabular-nums dark:bg-slate-200 dark:text-slate-900",
                compare ? "-left-[66px]" : "left-full ml-0.5",
              )}
            >
              {formatCompact(Math.max(0, pointerValue))}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
