/// <reference types="vitest/globals" />
/* global describe, it, expect */
// One test per rule of instagram-read-plan.ts: each holds both
// sides of its condition, so flipping the condition fails it.
import {
  crosspostSearchDue,
  inCadence,
  instagramOwnerReads,
  profileReadDue,
  readsSingles,
  rereadsFor,
  unlistedPassDue,
  type OwnerReadsInput,
} from "./instagram-read-plan";
import type { CrosspostAccount } from "./meta-collector";
import type { MetaVideo } from "./scrapecreators";
import type { SingleVideo, TrackedAccount, TrackedVideo } from "./tiktok-collector";

const NOW = new Date("2026-10-28T12:00:00Z");
const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();
const CUTOFF = new Date(NOW.getTime() - 35 * DAY);
const account: TrackedAccount = { id: "acc-a", handle: "alpha", externalId: null };

const tracked = (id: string, extra: Partial<TrackedVideo> = {}): TrackedVideo => ({
  id,
  externalId: `Code${id}`,
  url: "",
  uploadedAt: iso(3),
  accountId: account.id,
  publicMissAt: null,
  trackingMode: "account",
  ...extra,
});
const single = (id: string, extra: Partial<SingleVideo> = {}): SingleVideo => ({
  id,
  externalId: `Code${id}`,
  url: "",
  uploadedAt: iso(3),
  accountId: account.id,
  ...extra,
});
const reel = (viewsIgOnly: number | null) => ({ viewsIgOnly }) as MetaVideo;
const listedRow = (videoId: string) => ({ videoId, video: reel(1) });
const input = (extra: Partial<OwnerReadsInput> = {}): OwnerReadsInput => ({
  account,
  ownerId: account.id,
  listedRows: [],
  listingOk: true,
  only: undefined,
  tracked: [],
  singles: [],
  cutoff: CUTOFF,
  ...extra,
});
const ids = (xs: Array<{ id: string }>) => xs.map((x) => x.id);
const owner = (extra: Partial<CrosspostAccount> = {}): CrosspostAccount => ({
  id: account.id,
  handle: account.handle,
  profileId: null,
  profileUrl: null,
  checkedAt: null,
  viewsBasis: "unverified",
  ...extra,
});
const RECHECK = 30 * DAY;

describe("inCadence", () => {
  it("keeps a reel uploaded at or after the cutoff, any reel on a full sweep, and one with no time", () => {
    expect(inCadence(CUTOFF.toISOString(), CUTOFF)).toBe(true);
    expect(inCadence(new Date(CUTOFF.getTime() - 1).toISOString(), CUTOFF)).toBe(false);
    expect(inCadence(iso(300), null)).toBe(true);
    expect(inCadence(null, CUTOFF)).toBe(true);
  });
});

describe("profileReadDue", () => {
  it("reads a tracked account's profile unless profiles are off or the run is a catch-up", () => {
    expect(profileReadDue({ account, readProfiles: undefined, only: undefined })).toBe(true);
    expect(profileReadDue({ account: undefined, readProfiles: true, only: undefined })).toBe(false);
    expect(profileReadDue({ account, readProfiles: false, only: undefined })).toBe(false);
    expect(profileReadDue({ account, readProfiles: true, only: new Set(["alpha"]) })).toBe(false);
  });
});

describe("rereadsFor", () => {
  it("re-reads exactly the listed reels with no play count", () => {
    expect(rereadsFor([reel(5), reel(null), reel(0), reel(null)])).toEqual([1, 3]);
  });
});

describe("readsSingles", () => {
  it("reads singles except on a catch-up", () => {
    expect(readsSingles(undefined)).toBe(true);
    expect(readsSingles(new Set(["alpha"]))).toBe(false);
  });
});

describe("unlistedPassDue", () => {
  it("looks for unlisted reels only after a whole listing of a tracked account, never on a catch-up", () => {
    expect(unlistedPassDue({ account, listingOk: true, only: undefined })).toBe(true);
    expect(unlistedPassDue({ account: undefined, listingOk: true, only: undefined })).toBe(false);
    expect(unlistedPassDue({ account, listingOk: false, only: undefined })).toBe(false);
    expect(unlistedPassDue({ account, listingOk: true, only: new Set(["alpha"]) })).toBe(false);
  });
});

describe("instagramOwnerReads: unlisted", () => {
  const all = [
    tracked("keep"),
    tracked("other", { accountId: "acc-b" }),
    tracked("single", { trackingMode: "single" }),
    tracked("notime", { uploadedAt: null }),
    tracked("listed"),
    tracked("old", { uploadedAt: iso(40) }),
    tracked("badcode", { externalId: "bad/code" }),
  ];
  const unlisted = (extra: Partial<OwnerReadsInput> = {}) =>
    ids(
      instagramOwnerReads(input({ tracked: all, listedRows: [listedRow("listed")], ...extra }))
        .unlisted,
    );

  it("reads the account's own, non-single, timed, unlisted, in-window reels with a reel code, in store order", () => {
    expect(unlisted()).toEqual(["keep"]);
    expect(unlisted({ tracked: [tracked("b"), tracked("a")] })).toEqual(["b", "a"]);
  });
  it("on a full sweep, reads an old unlisted reel too", () => {
    expect(unlisted({ cutoff: null })).toEqual(["keep", "old"]);
  });
  it("reads none when the pass is not due or the store has no tracked videos", () => {
    expect(unlisted({ listingOk: false })).toEqual([]);
    expect(unlisted({ only: new Set(["alpha"]) })).toEqual([]);
    expect(unlisted({ account: undefined })).toEqual([]);
    expect(unlisted({ tracked: undefined })).toEqual([]);
  });
});

describe("instagramOwnerReads: singles", () => {
  const all = [
    single("mine"),
    single("theirs", { accountId: "acc-b" }),
    single("orphan", { accountId: null }),
    single("listed"),
    single("old", { uploadedAt: iso(60) }),
  ];
  const singles = (extra: Partial<OwnerReadsInput> = {}) =>
    ids(
      instagramOwnerReads(input({ singles: all, listedRows: [listedRow("listed")], ...extra }))
        .singles,
    );

  it("reads the owner's unlisted, in-window singles", () => {
    expect(singles()).toEqual(["mine"]);
    expect(singles({ cutoff: null })).toEqual(["mine", "old"]);
  });
  it("reads a paused account's singles in its own pass, and singles with no account in the null pass", () => {
    expect(singles({ account: undefined, ownerId: "acc-b", listingOk: false })).toEqual(["theirs"]);
    expect(singles({ account: undefined, ownerId: null, listingOk: false })).toEqual(["orphan"]);
  });
  it("reads singles whatever the listing did, and none on a catch-up", () => {
    expect(singles({ listingOk: false })).toEqual(["mine"]);
    expect(singles({ only: new Set(["alpha"]) })).toEqual([]);
  });
});

describe("crosspostSearchDue", () => {
  it("searches an owner with reads and no profile, never searched", () => {
    expect(crosspostSearchDue(owner(), 1, NOW, RECHECK)).toBe(true);
    expect(crosspostSearchDue(owner({ viewsBasis: "instagram_only" }), 1, NOW, RECHECK)).toBe(true);
  });
  it("never searches with no owner, a known profile, no reads, or a Graph-verified account", () => {
    expect(crosspostSearchDue(undefined, 1, NOW, RECHECK)).toBe(false);
    expect(crosspostSearchDue(owner({ profileId: "fb-1" }), 1, NOW, RECHECK)).toBe(false);
    expect(crosspostSearchDue(owner(), 0, NOW, RECHECK)).toBe(false);
    expect(crosspostSearchDue(owner({ viewsBasis: "combined" }), 1, NOW, RECHECK)).toBe(false);
  });
  it("searches again only once the recheck has passed since the last search", () => {
    const checked = (msAgo: number) => owner({ checkedAt: new Date(NOW.getTime() - msAgo) });
    expect(crosspostSearchDue(checked(RECHECK), 1, NOW, RECHECK)).toBe(true);
    expect(crosspostSearchDue(checked(RECHECK - 1), 1, NOW, RECHECK)).toBe(false);
  });
});
