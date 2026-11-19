// Video Stats: the table under the Overview, its
// 102 rows loaded at once, Views sorted by default, Viral Performance and ER
// pills, "Loading video stats..." while it loads.

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, RefreshCw } from "lucide-react";
import type { VideoRow } from "@/lib/tracking/api/types";
import {
  formatCompact,
  formatCompactOrEmpty,
  formatDate,
  formatEr,
  isErHigh,
  viralLabel,
  viralTooltip,
} from "@/lib/tracking/format";
import { cn } from "@/lib/utils";
import { displayHandle } from "@/lib/tracking/overview-data";
import { PlatformIcon } from "../PlatformIcon";
import { Thumbnail } from "../Thumbnail";
import { Pill } from "./parts";

type Col = "views" | "viral" | "er" | "likes" | "comments" | "saves" | "shares" | "uploadDay";

const COLS: {
  id: Col;
  label: string;
  get: (v: VideoRow) => number | string | null;
  tip?: string;
}[] = [
  { id: "views", label: "Views", get: (v) => v.views },
  {
    id: "viral",
    label: "Viral Performance",
    get: (v) => v.outlierMultiplier,
    tip: "This video's views against the median video on its account",
  },
  { id: "er", label: "Engagement Rate", get: (v) => v.engagementRate },
  { id: "likes", label: "Likes", get: (v) => v.likes },
  { id: "comments", label: "Comments", get: (v) => v.comments },
  { id: "saves", label: "Saves", get: (v) => v.saves },
  { id: "shares", label: "Shares", get: (v) => v.shares },
  { id: "uploadDay", label: "Upload Date", get: (v) => v.uploadDay },
];

export function VideoStatsTable({
  rows,
  loading,
  accountEr,
}: {
  rows: readonly VideoRow[];
  loading?: boolean;
  /** Each account's usual engagement rate, for the blue ER pill. */
  accountEr: Map<string, number>;
}) {
  const [sort, setSort] = useState<{ id: Col; desc: boolean }>({ id: "views", desc: true });
  const sorted = useMemo(() => {
    const col = COLS.find((c) => c.id === sort.id)!;
    return [...rows].sort((a, b) => {
      const x = col.get(a),
        y = col.get(b);
      if (x === y) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : 1) * (sort.desc ? -1 : 1);
    });
  }, [rows, sort]);

  if (loading)
    return (
      <div className="flex h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading video stats...
      </div>
    );
  if (!rows.length)
    return (
      <p className="p-8 text-center text-sm text-muted-foreground">No videos in this range.</p>
    );

  return (
    <div className="max-h-[640px] overflow-auto" data-testid="video-stats">
      <table className="w-full min-w-[1040px] text-sm">
        <thead className="sticky top-0 z-[1] bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
          <tr>
            <th className="px-3 py-2.5 font-medium">Video</th>
            {COLS.map((c) => (
              <th
                key={c.id}
                title={c.tip}
                aria-sort={sort.id === c.id ? (sort.desc ? "descending" : "ascending") : undefined}
                className={cn(
                  "max-w-[110px] px-3 py-2.5 font-normal",
                  c.id === "views" && "w-[150px] min-w-[150px] max-w-none",
                  sort.id === c.id &&
                    "bg-slate-200/60 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
                )}
              >
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 text-left"
                  onClick={() =>
                    setSort((s) =>
                      s.id === c.id ? { id: c.id, desc: !s.desc } : { id: c.id, desc: true },
                    )
                  }
                >
                  {c.label}
                  {sort.id === c.id &&
                    (sort.desc ? (
                      <ArrowDown className="h-3.5 w-3.5 shrink-0 text-purple-600 dark:text-purple-400" />
                    ) : (
                      <ArrowUp className="h-3.5 w-3.5 shrink-0 text-purple-600 dark:text-purple-400" />
                    ))}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((v) => {
            const usual = v.account.id ? accountEr.get(v.account.id) : undefined;
            return (
              <tr
                key={v.id}
                className="hover:bg-slate-50 dark:hover:bg-slate-900"
                data-video={v.id}
              >
                <td className="px-3 py-[19px]">
                  <a
                    href={v.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-w-64 max-w-80 gap-3"
                  >
                    <Thumbnail src={v.thumbnailUrl} className="aspect-[9/16] w-10 shrink-0" />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 font-semibold">
                        <PlatformIcon platform={v.platform} size={18} className="rounded-[4px]" />
                        <span className="truncate">{displayHandle(v)}</span>
                      </span>
                      {v.caption && (
                        <span className="line-clamp-1 text-xs text-muted-foreground">
                          {v.caption}
                        </span>
                      )}
                      <span className="mt-1 block text-[11px] text-muted-foreground">
                        Uploaded On: {formatDate(v.uploadDay)}
                      </span>
                      <RefreshCw className="mt-1 h-3 w-3 text-muted-foreground" aria-hidden />
                    </span>
                  </a>
                </td>
                <td className="px-3 py-2.5">
                  <Pill tone="purple">{formatCompact(v.views)}</Pill>
                </td>
                <td className="px-3 py-2.5">
                  {v.outlierMultiplier > 1 ? (
                    <Pill tone="purple" title={viralTooltip(v.outlierMultiplier)}>
                      {viralLabel(v.outlierMultiplier)}
                    </Pill>
                  ) : (
                    <span
                      className="text-xs text-muted-foreground"
                      title={viralTooltip(v.outlierMultiplier)}
                    >
                      {viralLabel(v.outlierMultiplier)}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 tabular-nums">
                  {isErHigh(v.engagementRate, usual) ? (
                    <Pill tone="blue">{formatEr(v.engagementRate)}</Pill>
                  ) : (
                    formatEr(v.engagementRate)
                  )}
                </td>
                <td className="px-3 py-2.5 tabular-nums">{formatCompactOrEmpty(v.likes)}</td>
                <td className="px-3 py-2.5 tabular-nums">{formatCompact(v.comments)}</td>
                <td className="px-3 py-2.5 tabular-nums">{formatCompactOrEmpty(v.saves)}</td>
                <td className="px-3 py-2.5 tabular-nums">{formatCompactOrEmpty(v.shares)}</td>
                <td className="px-3 py-2.5">
                  <Pill tone="grey">{formatDate(v.uploadDay)}</Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
