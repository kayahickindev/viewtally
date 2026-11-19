// Which Instagram figure an account's reads use (views_basis): Instagram
// alone, Instagram plus its Facebook cross-post (combined), or unverified.
// The collector's cross-post search sets it: a linked Facebook profile makes
// the account combined, none makes it instagram_only. A new account is
// unverified until that search has answered.

import type { ViewsBasis } from "./meta-collector";

/**
 * No account, or no basis yet, reads as unverified. The one TS copy;
 * SQL writes it as coalesce(a.views_basis, 'unverified') in
 * tracking.payout_read_context and tracking.rollup_video_daily, and
 * views-basis.test.ts fails if either drifts.
 */
export const DEFAULT_VIEWS_BASIS = "unverified" satisfies ViewsBasis;

/** Whether a basis, missing or not, is unverified. */
export const isUnverified = (basis: string | null | undefined) =>
  (basis ?? DEFAULT_VIEWS_BASIS) === "unverified";

/**
 * Combined with no Facebook profile: the account was verified by other means
 * (for example an earlier Instagram Graph connection) and the collector leaves
 * its basis alone. The one copy: the collector and the rollup SQL both ask it.
 */
export const graphOwned = (a: {
  viewsBasis: string | null | undefined;
  crosspostProfileId: string | null | undefined;
}) => a.viewsBasis === "combined" && a.crosspostProfileId == null;
