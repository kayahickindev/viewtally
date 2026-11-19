// Metrics Breakdown: Averages | By Day | Upload
// Activity, with Export Table Data for the tab on screen.

import { useState } from "react";
import { ArrowDown, ArrowUp, BarChart3, FileDown, TrendingDown, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { download, toCsv } from "@/lib/csv";
import { formatDate, formatFull, formatGain } from "@/lib/tracking/format";
import {
  byDayRows,
  uploadActivity,
  type SeriesRow,
  type Summary,
} from "@/lib/tracking/overview-data";
import { cn } from "@/lib/utils";
import { ModuleCard } from "./parts";

type BreakdownTab = "averages" | "byDay" | "upload";

const GUARD = { guardFormulas: true } as const;

const TABS: { value: BreakdownTab; label: string }[] = [
  { value: "averages", label: "Averages" },
  { value: "byDay", label: "By Day" },
  { value: "upload", label: "Upload Activity" },
];

function Gain({ n, bare = false }: { n: number | null | undefined; bare?: boolean }) {
  if (n == null) return <span className="text-muted-foreground">-</span>;
  const down = Math.round(n) < 0;
  const Icon = down ? TrendingDown : TrendingUp;
  if (bare)
    return (
      <span
        className={cn(
          "font-medium tabular-nums",
          down ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400",
        )}
      >
        {formatGain(Math.round(n))}
      </span>
    );
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 tabular-nums",
        down ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400",
      )}
    >
      <span
        className={cn(
          "flex h-4 w-4 items-center justify-center rounded",
          down ? "bg-red-50 dark:bg-red-500/15" : "bg-emerald-50 dark:bg-emerald-500/15",
        )}
      >
        <Icon className="h-3 w-3" />
      </span>
      {formatGain(Math.round(n))}
    </span>
  );
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// A purple scale, not the app's indigo primary.
const LEVEL = [
  "bg-muted",
  "bg-purple-100 dark:bg-purple-950",
  "bg-purple-200 dark:bg-purple-800",
  "bg-purple-400 dark:bg-purple-600",
  "bg-purple-600 dark:bg-purple-400",
];

/** "↑ 20" in a purple pill, or "-" for a day with no uploads. */
function UploadsPill({ n }: { n: number | string | null | undefined }) {
  if (n == null || n === "" || n === 0)
    return <span className="text-slate-500 dark:text-slate-400">-</span>;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-600 tabular-nums dark:bg-purple-500/15 dark:text-purple-300">
      <ArrowUp className="h-3 w-3" />
      {n}
    </span>
  );
}

function exportRows(
  tab: BreakdownTab,
  summary: Summary | null | undefined,
  rows: readonly SeriesRow[],
) {
  if (tab === "averages") {
    const b = summary?.breakdown;
    const line = (name: string, k: "daily" | "weekly", up: string) => [
      name,
      b?.[k].views.value != null ? Math.round(b[k].views.value!) : "",
      b?.[k].views.value != null ? Math.round(b[k].views.value!) : "",
      b?.[k].comments.value != null ? Math.round(b[k].comments.value!) : "",
      b?.[k].likes.value != null ? Math.round(b[k].likes.value!) : "",
      up,
    ];
    return toCsv(
      [
        line("Daily Average", "daily", summary?.uploads.display.perDay ?? ""),
        line("Weekly Average", "weekly", summary?.uploads.display.perWeek ?? ""),
      ],
      [
        "Period",
        "Average Views",
        "Average Views Gain",
        "Average Comments Gain",
        "Average Likes Gain",
        "Average Videos Uploaded",
      ],
      GUARD,
    );
  }
  if (tab === "byDay")
    return toCsv(
      byDayRows(rows).map((r) => [
        r.day,
        r.totalViews,
        r.viewsGain,
        r.commentsGain,
        r.likesGain,
        r.uploads,
      ]),
      ["Date", "Total Views", "Views Gain", "Comments Gain", "Likes Gain", "Videos Uploaded"],
      GUARD,
    );
  return toCsv(
    uploadActivity(rows).days.map((d) => [d.day, d.uploads]),
    ["Date", "Videos Uploaded"],
    GUARD,
  );
}

export function MetricsBreakdown({
  summary,
  rows,
  loading,
  card,
  error,
}: {
  /** Replaces the tables when the summary read failed. */
  error?: React.ReactNode;
  summary: Summary | null | undefined;
  rows: readonly SeriesRow[];
  loading?: boolean;
  card: Omit<React.ComponentProps<typeof ModuleCard>, "children" | "title" | "id">;
}) {
  const [tab, setTab] = useState<BreakdownTab>("averages");
  const [asc, setAsc] = useState(false);
  const b = summary?.breakdown;
  const days = byDayRows(rows);
  const sortedDays = asc ? days : [...days].reverse();
  const activity = uploadActivity(rows);
  const empty = !summary;

  return (
    <ModuleCard
      {...card}
      id="breakdown"
      title="Metrics Breakdown"
      leading={
        <div
          role="tablist"
          aria-label="Breakdown"
          className="inline-flex divide-x divide-border overflow-hidden rounded-md border border-border"
        >
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              onClick={() => setTab(t.value)}
              className={cn(
                "h-[26px] px-2.5 text-[11px] font-semibold text-slate-600 dark:text-slate-400",
                tab === t.value &&
                  "bg-slate-100 text-slate-900 dark:bg-slate-700 dark:text-slate-50",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
      actions={
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 px-2.5 text-[11px] font-medium shadow-none"
          disabled={empty}
          onClick={() => download(`metrics-breakdown-${tab}.csv`, exportRows(tab, summary, rows))}
        >
          <FileDown className="h-3.5 w-3.5 text-slate-500" />
          Export Table Data
        </Button>
      }
    >
      {error ??
        (empty && !loading ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No videos in this range.</p>
        ) : (
          <div
            className={cn("p-4", loading && "opacity-50")}
            data-testid="breakdown"
            data-tab={tab}
          >
            {tab === "averages" && (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-medium">Period</th>
                      <th className="px-4 py-3 font-medium">Average Views</th>
                      <th className="px-4 py-3 font-medium">Average Views Gain</th>
                      <th className="px-4 py-3 font-medium">Average Comments Gain</th>
                      <th className="px-4 py-3 font-medium">Average Likes Gain</th>
                      <th className="px-4 py-3 text-center font-medium">Average Videos Uploaded</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        [
                          "D",
                          "Daily Average",
                          "daily",
                          summary?.uploads.display.perDay,
                          "bg-sky-500/15 text-sky-700 dark:text-sky-300",
                        ],
                        [
                          "W",
                          "Weekly Average",
                          "weekly",
                          summary?.uploads.display.perWeek,
                          "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
                        ],
                      ] as const
                    ).map(([badge, name, k, up, tone]) => (
                      <tr key={k} className="border-t border-border" data-row={k}>
                        <td className="px-4 py-3">
                          <span className="flex items-center gap-2 font-medium">
                            <span
                              className={cn(
                                "flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold",
                                tone,
                              )}
                            >
                              {badge}
                            </span>
                            {name}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="block tabular-nums" data-cell="avgViews">
                            {b ? formatFull(b[k].views.value) : "-"}
                          </span>
                          <span className="text-xs text-muted-foreground">avg views</span>
                        </td>
                        <td className="px-4 py-3" data-cell="viewsGain">
                          <Gain n={b?.[k].views.value} />
                        </td>
                        <td className="px-4 py-3" data-cell="commentsGain">
                          <Gain n={b?.[k].comments.value} />
                        </td>
                        <td className="px-4 py-3" data-cell="likesGain">
                          <Gain n={b?.[k].likes.value} />
                        </td>
                        <td className="px-4 py-3 text-center" data-cell="uploads">
                          <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2 py-0.5 text-xs font-medium text-purple-600 dark:bg-purple-500/15 dark:text-purple-300">
                            <BarChart3 className="h-3 w-3" />
                            {up ?? "-"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {tab === "byDay" && (
              <div className="max-h-[520px] overflow-auto rounded-lg border border-border">
                <div
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-border bg-slate-50 px-4 py-3 text-sm dark:bg-slate-900"
                  data-testid="period-summary"
                >
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Period Summary
                  </span>
                  <span className="flex flex-wrap items-center gap-x-6 gap-y-1 text-slate-500">
                    <span>
                      Views: <Gain n={summary?.cards.views.value} bare />
                    </span>
                    <span>
                      Comments: <Gain n={summary?.cards.comments.value} bare />
                    </span>
                    <span>
                      Likes: <Gain n={summary?.cards.likes.value} bare />
                    </span>
                    <span>
                      Videos:{" "}
                      <span className="font-medium text-purple-600 tabular-nums dark:text-purple-300">
                        {summary?.uploads.total ?? "-"}
                      </span>
                    </span>
                  </span>
                </div>
                <div>
                  <table className="w-full min-w-[720px] text-sm">
                    <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1"
                            onClick={() => setAsc((a) => !a)}
                          >
                            Date{" "}
                            {asc ? (
                              <ArrowDown className="h-3 w-3 text-purple-600" />
                            ) : (
                              <ArrowUp className="h-3 w-3 text-purple-600" />
                            )}
                          </button>
                        </th>
                        <th className="px-4 py-3 font-medium">Total Views</th>
                        <th className="px-4 py-3 font-medium">Views Gain</th>
                        <th className="px-4 py-3 font-medium">Comments Gain</th>
                        <th className="px-4 py-3 font-medium">Likes Gain</th>
                        <th className="px-4 py-3 text-center font-medium">Videos Uploaded</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedDays.map((r) => (
                        <tr key={r.day} className="border-t border-border" data-day={r.day}>
                          <td className="px-4 py-2.5">
                            <span className="block font-medium">{formatDate(r.day)}</span>
                            {r.uploads > 0 && (
                              <span className="text-xs text-muted-foreground">
                                {r.uploads} videos uploaded
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className="block tabular-nums">{formatFull(r.totalViews)}</span>
                            <span className="text-xs text-muted-foreground">total views</span>
                          </td>
                          <td className="px-4 py-2.5">
                            <Gain n={r.viewsGain} />
                          </td>
                          <td className="px-4 py-2.5">
                            <Gain n={r.commentsGain} />
                          </td>
                          <td className="px-4 py-2.5">
                            <Gain n={r.likesGain} />
                          </td>
                          <td className="px-4 py-2.5 text-center">
                            <UploadsPill n={r.uploads} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tab === "upload" && (
              <div className="flex flex-col items-center gap-4 py-4" data-testid="upload-activity">
                <p className="text-sm">{activity.summary}</p>
                <div className="flex max-w-full flex-wrap justify-center gap-2">
                  {activity.days.map((d) => (
                    <div
                      key={d.day}
                      className="flex flex-col items-center gap-1"
                      title={`${formatDate(d.day)} · ${d.uploads} videos`}
                    >
                      <div
                        className={cn("h-14 w-14 rounded max-sm:h-10 max-sm:w-10", LEVEL[d.level])}
                        data-level={d.level}
                      />
                      <span className="text-xs">
                        {WEEKDAY[new Date(`${d.day}T00:00:00Z`).getUTCDay()]}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {d.day.slice(5).replace("-", "/")}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  Less
                  {LEVEL.map((c) => (
                    <span key={c} className={cn("h-2.5 w-2.5 rounded-full", c)} />
                  ))}
                  More
                </div>
              </div>
            )}
          </div>
        ))}
    </ModuleCard>
  );
}
