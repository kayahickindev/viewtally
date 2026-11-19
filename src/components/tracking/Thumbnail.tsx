import { useState } from "react";
import { Play } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A 9:16 video thumbnail (36 x 64 in the table). A platform link that has
 * expired, or a video with no cover yet, shows a neutral tile with a play glyph
 * instead of a broken image.
 */
export function Thumbnail({
  src,
  className,
  iconClassName,
}: {
  src: string | null | undefined;
  className?: string;
  iconClassName?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const show = src && failed !== src;
  return (
    <div
      className={cn("relative overflow-hidden rounded-md bg-muted", className)}
      data-testid="thumbnail"
      data-state={show ? "image" : "placeholder"}
    >
      {show ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(src)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-b from-muted to-muted-foreground/20">
          <Play className={cn("h-4 w-4 text-muted-foreground/60", iconClassName)} />
        </div>
      )}
    </div>
  );
}
