import type { ComponentType, SVGProps } from "react";
import { SiFacebook, SiInstagram, SiSnapchat, SiTiktok, SiX, SiYoutube } from "react-icons/si";
import { cn } from "@/lib/utils";
import { PlatformGlyph } from "./videos/PlatformGlyph";
import { PLATFORM_LABEL, type Platform } from "@/lib/tracking/format";

type Glyph = ComponentType<SVGProps<SVGSVGElement> & { className?: string; title?: string }>;

const GLYPH: Record<Platform, Glyph> = {
  tiktok: SiTiktok as Glyph,
  instagram: SiInstagram as Glyph,
  youtube: SiYoutube as Glyph,
  facebook: SiFacebook as Glyph,
  snapchat: SiSnapchat as Glyph,
  x: SiX as Glyph,
};

/** The platform mark: the outlined glyph; `bare` gives the brand glyph alone. */
export function PlatformIcon({
  platform,
  size = 24,
  bare = false,
  decorative = false,
  className,
}: {
  platform: Platform;
  size?: number;
  /** The glyph alone, for dense rows and menus. */
  bare?: boolean;
  /** Inside a control that already carries the platform's name. */
  decorative?: boolean;
  className?: string;
}) {
  const Glyph = GLYPH[platform];
  if (!Glyph) return null;
  const a11y = decorative
    ? { "aria-hidden": true as const }
    : { role: "img", "aria-label": PLATFORM_LABEL[platform] };
  // React-icons renders `title` as the svg's <title>, which axe wants on an svg
  // image.
  if (bare)
    return (
      <Glyph
        {...a11y}
        title={decorative ? undefined : PLATFORM_LABEL[platform]}
        className={className}
        width={size}
        height={size}
      />
    );
  // The framed mark is the outlined one on every page.
  return (
    <PlatformGlyph
      platform={platform}
      size={size}
      decorative={decorative}
      className={cn("text-muted-foreground dark:text-muted-foreground", className)}
    />
  );
}
