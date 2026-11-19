import {
  BarChart3,
  Bookmark,
  Eye,
  Forward,
  Heart,
  Loader2,
  MessageCircle,
  Play,
} from "lucide-react";
import type { ComponentType } from "react";
import type { VideoRow } from "@/lib/tracking/api/types";
import { formatCompactOrEmpty, formatDate, formatEr } from "@/lib/tracking/format";
import { displayHandle, type TopMode } from "@/lib/tracking/overview-data";
import { cn } from "@/lib/utils";
import { PlatformIcon } from "../PlatformIcon";
import { Thumbnail } from "../Thumbnail";

const LINES: [
  label: string,
  icon: ComponentType<{ className?: string }>,
  get: (v: VideoRow) => number | null,
][] = [
  ["Views", Eye, (v) => v.views],
  ["Engagement", BarChart3, (v) => v.engagement],
  ["Likes", Heart, (v) => v.likes],
  ["Comments", MessageCircle, (v) => v.comments],
  ["Shares", Forward, (v) => v.shares],
  ["Saves", Bookmark, (v) => v.saves],
];

/**
 * Most Viral Videos: a row of
 * cards at least 480 px wide that share the width and scroll sideways when
 * they do not fit, each with the rank badge, a 188 px
 * 9:16 cover with the play mark, @account and platform, "uploaded on", six
 * metric lines (zero in grey) and the engagement rate (two decimals). Gains
 * mode says "Gained".
 */
export function MostViralCards({
  rows,
  mode,
  loading,
}: {
  rows: readonly VideoRow[];
  mode: TopMode;
  loading?: boolean;
}) {
  const prefix = mode === "gains" ? "Gained" : "Total";
  if (loading)
    return (
      <p className="flex h-[100px] flex-col items-center justify-center gap-3 text-xs text-slate-600 dark:text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin text-purple-300" strokeWidth={1.5} />
        Loading viral videos...
      </p>
    );
  if (!rows.length)
    return (
      <p className="p-8 text-center text-sm text-muted-foreground">No videos in this range.</p>
    );
  return (
    <div
      className="flex gap-3 overflow-x-auto px-4 pb-4 pt-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="most-viral"
    >
      {rows.slice(0, 3).map((v, i) => (
        <article
          key={v.id}
          className="relative flex min-w-[480px] flex-1 basis-0 gap-4 max-sm:min-w-full rounded-2xl border border-slate-200 bg-card p-[18px] shadow-[0_1px_3px_rgb(15_23_42/0.04)] transition-shadow hover:shadow-md dark:border-slate-800 max-sm:flex-col"
          data-testid="viral-card"
        >
          <span className="absolute left-1 top-0.5 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-slate-800 text-sm font-bold text-white ring-2 ring-white dark:bg-slate-200 dark:text-slate-900 dark:ring-slate-950">
            #{i + 1}
          </span>
          <a
            href={v.url}
            target="_blank"
            rel="noreferrer"
            className="relative block w-[188px] shrink-0 max-sm:w-full max-sm:max-w-48"
            aria-label={`Open @${displayHandle(v)}'s video`}
          >
            <Thumbnail
              src={v.thumbnailUrl}
              className="h-[330px] w-full rounded-xl max-sm:h-auto max-sm:aspect-[9/16]"
            />
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45 text-white">
                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
              </span>
            </span>
          </a>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                @{displayHandle(v)}
              </span>
              <PlatformIcon platform={v.platform} size={24} />
            </div>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              uploaded on{" "}
              <span className="text-slate-500 dark:text-slate-400">{formatDate(v.uploadDay)}</span>
            </p>
            {v.caption && (
              <p className="mt-1 line-clamp-1 text-xs text-slate-500 dark:text-slate-400">
                {v.caption}
              </p>
            )}
            <dl className="mt-3 border-t border-slate-200 pt-1.5 dark:border-slate-800">
              {LINES.map(([label, Icon, get]) => {
                const value = get(v);
                return (
                  <div key={label} className="flex h-9 items-center justify-between gap-2 pl-2">
                    <dt className="flex items-center gap-2.5 whitespace-nowrap text-xs font-medium text-slate-500 dark:text-slate-400">
                      <Icon className="h-3.5 w-3.5 fill-slate-400/40 text-slate-400" />
                      {prefix} {label}
                    </dt>
                    <dd
                      className={cn(
                        "text-sm font-semibold tabular-nums",
                        value
                          ? "text-slate-900 dark:text-slate-100"
                          : "font-normal text-slate-500 dark:text-slate-400",
                      )}
                    >
                      {formatCompactOrEmpty(value)}
                    </dd>
                  </div>
                );
              })}
              <div className="flex h-9 items-center justify-between gap-2 pl-2">
                <dt className="flex items-center gap-2.5 whitespace-nowrap text-xs font-medium text-slate-500 dark:text-slate-400">
                  <BarChart3 className="h-3.5 w-3.5 text-slate-400" />
                  Engagement Rate
                </dt>
                <dd className="text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                  {formatEr(v.engagementRate, "card")}
                </dd>
              </div>
            </dl>
          </div>
        </article>
      ))}
    </div>
  );
}
