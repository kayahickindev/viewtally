// Which paid ScrapeCreators reads an Instagram owner gets this run. Pure: the
// collector loads its inputs, asks these rules, and
// executes the reads in this order: profile, listing, re-reads of listed reels
// with no play count, unlisted tracked reels, singles, then the cross-post
// search. Each rule carries the reason it exists, so a credit cut
// is one rule changed here and one unit test in
// instagram-read-plan.test.ts. Facebook's reads in `addCrossposts` are not here.

import type { CrosspostAccount } from "./meta-collector";
import type { MetaVideo } from "./scrapecreators";
import type { SingleVideo, SnapshotRow, TrackedAccount, TrackedVideo } from "./tiktok-collector";
import { graphOwned } from "./views-basis";
import { inWindow } from "./collector-run";

/** An Instagram reel code: a member-editable stored url is never read, the reel built from it is. */
export const REEL_CODE = /^[A-Za-z0-9_-]{1,40}$/;

/** collector-run.ts's `inWindow`, under the name instagram-read-plan.test.ts pins. */
export const inCadence = inWindow;

/** The owner's profile (followers) is read on every run that asks for profiles, never on a catch-up. */
export const profileReadDue = (input: {
  account: TrackedAccount | undefined;
  readProfiles: boolean | undefined;
  only: unknown;
}) => !!input.account && input.readProfiles !== false && !input.only;

/**
 * The listed reels re-read by post first: the listing has no play count on
 * some older reels; the single-reel read has it.
 */
export const rereadsFor = (listed: readonly MetaVideo[]): number[] =>
  listed.flatMap((reel, i) => (reel.viewsIgOnly == null ? [i] : []));

/** A catch-up reads only its accounts' listings: no singles. */
export const readsSingles = (only: unknown) => !only;

/**
 * Tracked reels the listing left out are looked for only after a whole
 * listing (a stopped one leaves out reels it never reached), never on a
 * catch-up, and only for a tracked account.
 */
export const unlistedPassDue = (input: {
  account: TrackedAccount | undefined;
  listingOk: boolean;
  only: unknown;
}) => !!input.account && input.listingOk && !input.only;

export interface OwnerReadsInput {
  account: TrackedAccount | undefined;
  /** The account id, or null for singles with no account. */
  ownerId: string | null;
  /** The rows the listing (and its re-reads) gave this run. */
  listedRows: readonly SnapshotRow[];
  /** The listing reached its end or the cutoff. */
  listingOk: boolean;
  only: unknown;
  /** The store's tracked videos; undefined when it has none or they were not loaded. */
  tracked: readonly TrackedVideo[] | undefined;
  singles: readonly SingleVideo[];
  cutoff: Date | null;
}

/**
 * One owner's post reads, in the order the collector makes them: the unlisted
 * tracked reels, then the singles. A single is never an unlisted reel (singles
 * are `tracking_mode = single`, the unlisted pass leaves those out), so the
 * singles depend on the listing alone; the collector still skips a single its
 * unlisted pass read, for a store that breaks this.
 */
export function instagramOwnerReads(input: OwnerReadsInput): {
  unlisted: TrackedVideo[];
  singles: SingleVideo[];
} {
  const { account, cutoff } = input;
  const listed = new Set(input.listedRows.map((r) => r.videoId));
  const unlisted =
    account && input.tracked && unlistedPassDue(input)
      ? input.tracked.filter(
          (v) =>
            v.accountId === account.id &&
            // A single is read in the singles pass, never here.
            v.trackingMode !== "single" &&
            // No upload time: the window cannot place it.
            !!v.uploadedAt &&
            // The listing gave it a read already.
            !listed.has(v.id) &&
            inWindow(v.uploadedAt, cutoff) &&
            // Every age: a reel restricted after its first weeks
            // never lists again, so only its post read records the
            // restriction. A refusal is free; a 404 counts toward removal; a
            // read that gets through ends it.
            REEL_CODE.test(v.externalId),
        )
      : [];
  const singles = readsSingles(input.only)
    ? input.singles.filter(
        (s) =>
          // Each single is read in its owner's pass, a paused account's included.
          (s.accountId ?? null) === input.ownerId &&
          // A single the listing showed has its read.
          !listed.has(s.id) &&
          inWindow(s.uploadedAt, cutoff),
      )
    : [];
  return { unlisted, singles };
}

/**
 * The Ad Library search for an owner's Facebook profile: only for an owner
 * with reads this run and no profile yet, never for a `combined` account with
 * no profile (verified on its Graph connection),
 * and again only `recheckMs` (30 days) after the last search found nothing.
 */
export function crosspostSearchDue(
  owner: CrosspostAccount | undefined,
  rowCount: number,
  capturedAt: Date,
  recheckMs: number,
): boolean {
  if (!owner || owner.profileId || rowCount === 0) return false;
  if (graphOwned({ viewsBasis: owner.viewsBasis, crosspostProfileId: owner.profileId }))
    return false;
  return !owner.checkedAt || capturedAt.getTime() - owner.checkedAt.getTime() >= recheckMs;
}
