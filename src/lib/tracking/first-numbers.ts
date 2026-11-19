// The Track toast's wait, kept apart from read-tracked.ts so the
// pages that show it do not pull the collector modules into the browser
//. Client-safe: it imports nothing.

/**
 * The wait the Track toast states, by the platforms of the links
 * just added. TikTok's first read is free and starts within
 * READ_TRACKED_POLL_SECONDS (read-tracked.ts), so its numbers are on the page in about 15 s
 *. Instagram and Facebook read only paid, and only from
 * credits the collectors' reserve leaves (runCreditCap), which is none on
 * most days, so the honest wait is the platform's next slot.
 */
export function firstNumbersNote(platforms: readonly string[]): string {
  const tiktok = platforms.includes("tiktok");
  const meta = platforms.some((p) => p === "instagram" || p === "facebook");
  if (tiktok && meta)
    return "TikTok numbers in about 15 seconds; Instagram and Facebook at the next refresh, within 6 hours.";
  if (tiktok) return "First numbers in about 15 seconds.";
  if (meta) return "First numbers at the next refresh, within 6 hours.";
  return "First numbers arrive with the next refresh.";
}
