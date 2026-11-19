import type { ReactNode } from "react";
import { PLATFORM_LABEL, type Platform } from "@/lib/tracking/format";
import { cn } from "@/lib/utils";

// The platform marks (the toggles and table icons): a 2 px
// rounded-square outline with a line glyph inside, in slate-500. Drawn on a
// 24 px grid like lucide, so they stay sharp at 22 and 24 px.
const INNER: Record<Platform, ReactNode> = {
  tiktok: <path d="M10.2 11.6a2.9 2.9 0 1 0 2.9 2.9V6.6c.4 1.6 1.8 2.9 3.6 3" />,
  instagram: (
    <>
      <circle cx="12" cy="12" r="3.8" />
      <circle cx="17" cy="7" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  youtube: <path d="M10 8.4 15.8 12 10 15.6Z" fill="currentColor" />,
  facebook: <path d="M14.8 7h-1.4A2.4 2.4 0 0 0 11 9.4V19M8.6 12.4h5.8" />,
  snapchat: (
    <path
      strokeWidth="1.6"
      d="M12 6.2c-1.9 0-3.3 1.5-3.3 3.3v1.4l-1.1.3c-.3.1-.3.5 0 .6l1 .4c-.4 1.1-1.2 2-2.3 2.4.7.5 1.5.5 1.9.7.2.4.1.8.5.9.6.1 1.1-.2 1.7.1.6.3.9.9 1.6.9s1-.6 1.6-.9c.6-.3 1.1 0 1.7-.1.4-.1.3-.5.5-.9.4-.2 1.2-.2 1.9-.7-1.1-.4-1.9-1.3-2.3-2.4l1-.4c.3-.1.3-.5 0-.6l-1.1-.3V9.5c0-1.8-1.4-3.3-3.3-3.3Z"
    />
  ),
  x: (
    <>
      <path d="M7.2 7h2.6l7 10h-2.6Z" strokeWidth="1.6" />
      <path d="M16.6 7 7.4 17" strokeWidth="1.6" />
    </>
  ),
};

export function PlatformGlyph({
  platform,
  size = 24,
  decorative = false,
  className,
}: {
  platform: Platform;
  size?: number;
  decorative?: boolean;
  className?: string;
}) {
  const a11y = decorative
    ? { "aria-hidden": true as const }
    : { role: "img", "aria-label": PLATFORM_LABEL[platform] };
  return (
    <svg
      {...a11y}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0 text-slate-500 dark:text-slate-400", className)}
    >
      <rect x="2" y="2" width="20" height="20" rx="5" />
      {INNER[platform]}
    </svg>
  );
}
