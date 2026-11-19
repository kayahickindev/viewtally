// "Metrics from {date}": the panel a chart day opens. It sits inside the KPI
// and chart card, on its right, and lists the videos by what they gained that
// day in the selected metric, highest first, then See All Videos.
// A fixed 500 px panel would leave the chart about 150 px at 960, so the panel
// stops at 45% of the card and the chart stays readable.

import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowDown, Eye, Loader2, X } from "lucide-react";
import type { VideoRow } from "@/lib/tracking/api/types";
import { formatCompactOrEmpty, formatDate } from "@/lib/tracking/format";
import { displayHandle, KPI_TITLE, type KpiKey } from "@/lib/tracking/overview-data";
import { TRACKING_BASE } from "@/lib/tracking/url-state";
import { PlatformIcon } from "../PlatformIcon";
import { Thumbnail } from "../Thumbnail";

export function DayPanel({
  day,
  metric,
  rows,
  loading,
  onClose,
}: {
  day: string | null;
  metric: KpiKey;
  rows: readonly VideoRow[] | undefined;
  loading: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!day) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[data-radix-popper-content-wrapper]"))
        onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [day, onClose]);

  if (!day) return null;
  return (
    <aside
      className="relative w-[min(500px,45%)] shrink-0 self-stretch overflow-hidden rounded-r-xl border-l border-slate-200 bg-card shadow-[-8px_0_24px_-12px_rgb(15_23_42/0.15)] dark:border-slate-800"
      data-testid="day-panel"
      aria-label={`Metrics from ${formatDate(day)}`}
    >
      <div className="absolute inset-0 flex flex-col">
        <header className="flex h-[62px] shrink-0 items-center justify-between border-b border-slate-200 pl-5 pr-4 dark:border-slate-800">
          <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-slate-900 dark:text-slate-100">
            <span aria-hidden className="h-[18px] w-1 rounded-sm bg-slate-900 dark:bg-slate-100" />
            Metrics from {formatDate(day)}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex h-11 shrink-0 items-center border-b border-slate-200 text-xs font-medium text-slate-700 dark:border-slate-800 dark:text-slate-300">
          <span className="flex-1 text-center">Video</span>
          <span
            className="flex h-full w-[116px] items-center justify-between bg-slate-100 px-4 dark:bg-slate-800"
            title={`${KPI_TITLE[metric]} gained that day`}
          >
            <Eye className="h-3.5 w-3.5" />
            <ArrowDown className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <p className="flex items-center justify-center gap-2 p-8 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading videos...
            </p>
          ) : !rows?.length ? (
            <p className="p-8 text-center text-xs text-slate-500">
              No videos gained {KPI_TITLE[metric].toLowerCase()} on this day.
            </p>
          ) : (
            rows.map((v) => (
              <a
                key={v.id}
                href={v.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center hover:bg-slate-50 dark:hover:bg-slate-800/50"
                data-video={v.id}
              >
                <span className="flex min-w-0 flex-1 gap-2.5 py-2.5 pl-5 pr-3">
                  <Thumbnail
                    src={v.thumbnailUrl}
                    className="h-16 w-9 shrink-0"
                    iconClassName="h-3.5 w-3.5"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <PlatformIcon platform={v.platform} size={20} decorative />
                      <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {displayHandle(v)}
                      </span>
                    </span>
                    {v.caption ? (
                      <span className="mt-1 line-clamp-2 text-xs text-slate-600 dark:text-slate-400">
                        {v.caption}
                      </span>
                    ) : (
                      <span className="block h-4" />
                    )}
                    <span className="mt-1.5 block text-[11px] text-slate-500 dark:text-slate-400">
                      Uploaded On: {formatDate(v.uploadDay)}
                    </span>
                  </span>
                </span>
                <span
                  className="w-[116px] shrink-0 px-4 text-sm text-slate-900 tabular-nums dark:text-slate-100"
                  data-cell="metric"
                >
                  {formatCompactOrEmpty(v[metric])}
                </span>
              </a>
            ))
          )}
        </div>
        <div className="shrink-0 border-t border-slate-200 px-5 py-4 dark:border-slate-800">
          <Link
            to={`${TRACKING_BASE}/videos`}
            search={{ from: day, to: day, sort: "views" }}
            className="flex h-8 w-full items-center justify-center rounded-md border border-slate-200 text-xs font-semibold text-slate-900 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            See All Videos
          </Link>
        </div>
      </div>
    </aside>
  );
}
