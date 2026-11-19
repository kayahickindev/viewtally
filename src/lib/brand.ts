// The product's name, in one place. Every user-visible mention in the app and
// the scripts reads it from here. A rename also touches what cannot import
// this file: package.json's name, project_id in supabase/config.toml, the
// collector's lock directory in scripts/tracking/host-locks.ts (kept as a
// literal so a rename moves it only on purpose), the README with its deploy
// button, the other docs and docs/screenshots.

export const BRAND = {
  /** The full name: page titles, the sign-in page, the sidebar, alerts. */
  name: "Viewtally",
  /** Where space is short: the home screen title on phones. */
  shortName: "Viewtally",
} as const;

/** The chart watermark: the name in lower case. */
export const BRAND_WATERMARK = BRAND.name.toLowerCase();
