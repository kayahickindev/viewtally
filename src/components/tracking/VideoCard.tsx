import { Eye, Sparkles } from "lucide-react";
import {
  formatCompact,
  formatEr,
  formatPosted,
  viralLabel,
  type Platform,
} from "@/lib/tracking/format";
import { cn } from "@/lib/utils";
import { PlatformGlyph } from "./videos/PlatformGlyph";
import { Thumbnail } from "./Thumbnail";

export interface VideoCardData {
  id: string;
  platform: Platform;
  username: string;
  caption: string | null;
  views: number;
  engagementRate: number;
  outlierMultiplier: number;
  postedAt: string | null;
  thumbnailUrl?: string | null;
}

/**
 * The grid view card (`?display=grid`): 9:16, "Posted n ago"
 * top right, then platform, account, caption, views, ER (two decimals) and the
 * viral text along the bottom.
 */
export function VideoCard({
  video,
  onOpen,
  now,
  className,
}: {
  video: VideoCardData;
  onOpen?: (id: string) => void;
  now?: Date;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen?.(video.id)}
      data-testid="video-card"
      className={cn(
        "group relative aspect-[9/16] w-full overflow-hidden rounded-xl bg-muted text-left",
        className,
      )}
    >
      <Thumbnail
        src={video.thumbnailUrl}
        className="absolute inset-0 rounded-none"
        iconClassName="h-8 w-8"
      />
      {video.postedAt && (
        <span className="absolute right-2 top-2 rounded-full bg-black/40 px-2.5 py-0.5 text-xs text-white backdrop-blur-sm">
          {formatPosted(video.postedAt, now)}
        </span>
      )}
      {/* The card foot: handle and caption on one line, views and
          ER in two frosted boxes, the viral text in a full-width box. */}
      <div className="absolute inset-x-0 bottom-0 space-y-1.5 bg-gradient-to-t from-black/80 via-black/50 to-transparent p-2 pt-10 text-white">
        <div className="flex min-w-0 items-center gap-3 px-1 text-xs">
          <span className="flex min-w-0 shrink-0 items-center gap-1 font-medium">
            <PlatformGlyph
              platform={video.platform}
              size={14}
              decorative
              className="text-white dark:text-white"
            />
            <span className="max-w-[9rem] truncate">{video.username}</span>
          </span>
          {video.caption && <span className="min-w-0 truncate text-white/85">{video.caption}</span>}
        </div>
        <div className="grid grid-cols-2 gap-1 text-xs">
          <span className="flex items-center justify-center gap-1 rounded-md bg-white/15 py-1 backdrop-blur-sm">
            <Eye className="h-3.5 w-3.5" />
            {formatCompact(video.views)}
          </span>
          <span className="flex items-center justify-center gap-1 rounded-md bg-white/15 py-1 backdrop-blur-sm">
            <Sparkles className="h-3.5 w-3.5" />
            {formatEr(video.engagementRate, "card")}
          </span>
        </div>
        <p className="rounded-md bg-white/15 py-1 text-center text-xs font-medium backdrop-blur-sm">
          {viralLabel(video.outlierMultiplier)}
        </p>
      </div>
    </button>
  );
}
