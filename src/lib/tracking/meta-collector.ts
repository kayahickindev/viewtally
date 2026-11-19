// Instagram and Facebook collector runs on ScrapeCreators, behind the same
// store and cadence as the TikTok collector: each tracked account newest
// first to `windowDays` back, or the whole profile on a full sweep, then the
// single tracked videos inside the window (all on a full sweep). collect.ts
// picks the window from cadence.ts. Snapshots are append-only and each run keeps a sync_runs heartbeat.
//
// Instagram views are stored twice: `views_ig_only` is Instagram's
// own count, and `views` is the count payouts are paid on, which adds the
// Facebook reel Meta created when the creator shared the reel to Facebook.
// That reel is found by pairing (see findCrosspost) on the Facebook profile
// whose Ad Library entry links the creator's Instagram username.

import {
  CreditCapError,
  combine,
  fbProfileUrl,
  fbReelUrl,
  findCrosspost,
  igReelUrl,
  isNotFound,
  parseAdLibraryMatches,
  parseFbPost,
  parseFbProfile,
  parseFbReelsPage,
  parseIgPost,
  parseIgPostsPage,
  parseIgProfile,
  restrictionOf,
  CROSSPOST_MAX_DELAY_S,
  type FbReel,
  type MetaVideo,
  type ScClient,
} from "./scrapecreators";
import {
  cleanError,
  type CollectorStore,
  type RunPlan,
  type SingleVideo,
  type SnapshotRow,
  type TrackedAccount,
  type TrackedVideo,
} from "./tiktok-collector";
import {
  REEL_CODE,
  crosspostSearchDue,
  instagramOwnerReads,
  profileReadDue,
  readsSingles,
  rereadsFor,
  unlistedPassDue,
} from "./instagram-read-plan";
import { inWindow, withCollectorRun } from "./collector-run";

/**
 * Which Instagram figure our reads give for an account (data, set per account):
 * `combined` when its linked Facebook profile is known (or, with no profile,
 * when it was verified another way, such as an earlier Instagram Graph
 * connection whose `ig_graph` snapshots carry the figure), `instagram_only` when
 * verified as not cross-posting, `unverified` otherwise. `views` is always the
 * combined figure, so it is left null where it would be
 * incomplete; `views_ig_only` always holds Instagram's own count.
 */
export type ViewsBasis = "combined" | "instagram_only" | "unverified";

export interface CrosspostAccount {
  id: string;
  handle: string;
  profileId: string | null;
  profileUrl: string | null;
  checkedAt: Date | null;
  viewsBasis: ViewsBasis;
}

export interface CrosspostState {
  fbId: string | null;
  checkedAt: Date | null;
}

export interface MetaStore {
  /** Active Instagram accounts plus the owners of single tracked reels. */
  crosspostAccounts(): Promise<CrosspostAccount[]>;
  /** Records the cross-post search's answer and the views basis it gives the account. */
  setCrosspostProfile(
    accountId: string,
    profile: { id: string; url: string } | null,
    checkedAt: Date,
    viewsBasis: ViewsBasis,
  ): Promise<void>;
  crosspostState(videoIds: string[]): Promise<Map<string, CrosspostState>>;
  setVideoCrosspost(videoId: string, fbId: string | null, checkedAt: Date): Promise<void>;
  /**
   * Facebook: the account's stored reels that are not removed, with
   * their latest snapshot at or after `snapshotSince` (null when none is).
   */
  storedFacebookReels?(accountId: string, snapshotSince: Date): Promise<StoredFacebookReel[]>;
  /**
   * Facebook: when the last full run that listed every profile to
   * the end started, or null when none did.
   */
  lastFacebookListingAt?(): Promise<Date | null>;
}

export interface StoredFacebookReel {
  id: string;
  externalId: string;
  uploadedAt: string | null;
  lastSnapshotAt: Date | null;
  /** When a restriction was recorded on the reel, or null. */
  restrictedAt: Date | null;
}

interface MetaOptions {
  now: () => Date;
  /** Overrides `mode`, `windowDays` and `fullSweepEveryDays`. */
  plan?: RunPlan;
  /**
   * Read each account's profile (followers). Defaults to true. Facebook reads
   * it anyway when the account has no stored profile id.
   */
  readProfiles?: boolean;
  mode?: "auto" | "window" | "full";
  windowDays?: number;
  fullSweepEveryDays?: number;
  /** Days before an account with no linked Facebook profile is searched again. */
  recheckCrosspostDays?: number;
  maxPages?: number;
  log?: (line: string) => void;
  /** Instagram: read only these accounts' listings, no singles or profiles (the catch-up). */
  onlyHandles?: string[];
  /** Instagram: the waits before a failed listing page is retried. */
  pageRetryWaitsMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

export const IG_WINDOW_JOB = "instagram-window";
export const IG_FULL_JOB = "instagram-full";
export const FB_WINDOW_JOB = "facebook-window";
export const FB_FULL_JOB = "facebook-full";
const DAY_MS = 86_400_000;

/** The run bookkeeping both Meta collectors share (collector-run.ts): a credit cap ends the run `partial`. */
const metaRun = (sc: ScClient, opts: MetaOptions, jobs: { window: string; full: string }) =>
  ({
    ...opts,
    jobs,
    creditsUsed: () => sc.creditsUsed(),
    capEndsRunAs: "partial",
    failedOver: "accounts",
  }) as const;

/** Runs one step; a credit cap ends the run, anything else is recorded. */
async function attempt<T>(errors: string[], where: string, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CreditCapError) throw e;
    errors.push(cleanError(where, e));
    return undefined;
  }
}

/** The credit cap a run hit: set once, after which it makes no paid read. */
interface CapStop {
  cap: CreditCapError | null;
}

/** Runs a paid step; a credit cap is recorded on `stop` and gives undefined instead of throwing. */
async function capStops<T>(stop: CapStop, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof CreditCapError)) throw e;
    stop.cap ??= e;
    return undefined;
  }
}

/**
 * One post read of a tracked video. A 404 counts toward marking it removed
 * (two in a row); a credit cap ends the run. A refusal for a
 * restriction (age, region, login) is recorded on the video and
 * logged: collector health reports it, so it is not a run error. Any other
 * failure is recorded in `errors`, or only logged when `errors` is null.
 */
async function readPost<T>(
  store: CollectorStore,
  videoId: string,
  errors: string[] | null,
  where: string,
  log: (line: string) => void,
  fn: () => Promise<T>,
  now: () => Date = () => new Date(),
  /** False for a reel its listing just showed: a 404 there never counts toward removal. */
  countNotFound = true,
): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CreditCapError) throw e;
    const restriction = restrictionOf(e);
    if (restriction && store.noteRestricted) {
      await store.noteRestricted(videoId, restriction, now());
      log(`${cleanError(where, e)} (${restriction}, recorded on the video)`.slice(0, 400));
      return undefined;
    }
    if (countNotFound && isNotFound(e) && (await store.noteNotFound?.(videoId)))
      log(`${where}: not found twice in a row, marked removed`);
    if (errors) errors.push(cleanError(where, e));
    else log(cleanError(where, e));
    return undefined;
  }
}

/** Writes a run's reads; a read that got through ends its video's restriction. */
async function saveReads(store: CollectorStore, rows: SnapshotRow[], capturedAt: Date) {
  const written = await store.saveSnapshots(rows, capturedAt);
  if (rows.length && store.clearRestricted)
    await store.clearRestricted([...new Set(rows.map((r) => r.videoId))]);
  return written;
}

// Listings --------------------------------------------------------------------

/** Waits before each retry of a failed listing page. */
const IG_PAGE_RETRY_WAITS_MS = [20_000, 60_000];

interface IgListing {
  reels: MetaVideo[];
  pages: number;
  /** Why the listing stopped early; null when it reached its end or the cutoff. */
  error: string | null;
  /** The cursor of the page that failed, to resume from later in the run. */
  resumeFrom: string | null;
  /** Set when a credit cap stopped it: the run ends once the pages read are saved. */
  capped?: CreditCapError;
}

/**
 * An account's reels, newest first, from `start` (a cursor) or the top. A page
 * that fails is retried after each wait (a ScrapeCreators 503 "did not return
 * complete post dates" can pass on retry); if it
 * still fails, the pages already read are kept and the listing stops there.
 * A credit cap stops it too, with `capped` set: the pages read are kept and
 * the run ends once they are saved.
 */
async function listInstagram(
  sc: ScClient,
  handle: string,
  cutoff: Date | null,
  maxPages: number,
  start: string | null = null,
  retry: { sleep: (ms: number) => Promise<void>; waitsMs: number[] } = {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    waitsMs: IG_PAGE_RETRY_WAITS_MS,
  },
): Promise<IgListing> {
  const reels = new Map<string, MetaVideo>();
  let next: string | null = start;
  let pages = 0;
  for (; pages < maxPages; pages++) {
    let body: Awaited<ReturnType<ScClient["get"]>> | undefined;
    for (let tries = 0; !body; tries++) {
      try {
        body = await sc.get("/v2/instagram/user/posts", { handle, next_max_id: next });
      } catch (e) {
        if (e instanceof CreditCapError || tries >= retry.waitsMs.length) {
          const why = e instanceof Error ? e.message : String(e);
          return {
            reels: [...reels.values()].filter((r) => inWindow(r.uploadedAt, cutoff)),
            pages,
            error: why,
            resumeFrom: next,
            ...(e instanceof CreditCapError ? { capped: e } : {}),
          };
        }
        await retry.sleep(retry.waitsMs[tries]);
      }
    }
    const parsed = parseIgPostsPage(body, handle);
    parsed.reels.forEach((r) => reels.has(r.externalId) || reels.set(r.externalId, r));
    const oldest = parsed.uploadedAt.map(Date.parse).sort((a, b) => a - b)[0];
    next = parsed.nextMaxId;
    if (!next || (cutoff && oldest !== undefined && oldest < cutoff.getTime())) {
      pages += 1;
      break;
    }
  }
  return {
    reels: [...reels.values()].filter((r) => inWindow(r.uploadedAt, cutoff)),
    pages,
    error: null,
    resumeFrom: null,
  };
}

interface FbListing {
  reels: FbReel[];
  /** True when the listing reached the profile's first reel. */
  complete: boolean;
}

/**
 * A Facebook profile's reels, newest first, until a page reaches `stopBefore`
 * or holds a reel in `stopAtKnown` (everything below it is stored,
 * and the post read gives its counts), or to the end.
 */
async function listFacebook(
  sc: ScClient,
  profileUrl: string,
  stopBefore: Date | null,
  maxPages: number,
  stopAtKnown?: Set<string>,
): Promise<FbListing> {
  const reels = new Map<string, FbReel>();
  let next: { next_page_id: string; cursor: string } | null = null;
  for (let page = 0; page < maxPages; page++) {
    const parsed = parseFbReelsPage(
      await sc.get("/v1/facebook/profile/reels", { url: profileUrl, ...(next ?? {}) }),
    );
    parsed.reels.forEach((r) => reels.has(r.externalId) || reels.set(r.externalId, r));
    next = parsed.next;
    if (!next || !parsed.reels.length) return { reels: [...reels.values()], complete: true };
    const oldest = Math.min(
      ...parsed.reels.map((r) => Date.parse(r.uploadedAt ?? "")).filter(Number.isFinite),
    );
    if (stopBefore && oldest < stopBefore.getTime()) break;
    if (stopAtKnown && parsed.reels.some((r) => stopAtKnown.has(r.externalId))) break;
  }
  return { reels: [...reels.values()], complete: false };
}

// Cross-posts -----------------------------------------------------------------

/**
 * The Facebook profile whose Ad Library entry links this Instagram username:
 * searched by handle, then by the Instagram display name.
 */
async function findCrosspostProfile(
  sc: ScClient,
  handle: string,
  displayName: () => Promise<string | null>,
): Promise<{ id: string; url: string } | null> {
  let pages = parseAdLibraryMatches(
    await sc.get("/v1/facebook/adLibrary/search/companies", { query: handle }),
    handle,
  );
  if (!pages.length) {
    const name = await displayName();
    if (name && name.toLowerCase() !== handle.toLowerCase()) {
      pages = parseAdLibraryMatches(
        await sc.get("/v1/facebook/adLibrary/search/companies", { query: name }),
        handle,
      );
    }
  }
  if (!pages.length) return null;
  const profile = parseFbProfile(
    await sc.get("/v1/facebook/profile", { url: fbProfileUrl(pages[0]) }),
  );
  return profile ? { id: profile.userId, url: fbProfileUrl(profile.userId) } : null;
}

/** Keeps Instagram's own counts and leaves the combined ones unknown. */
function withoutCombined(row: SnapshotRow): SnapshotRow {
  return { ...row, video: { ...row.video, views: null, likes: null, comments: null } };
}

/**
 * A listing read this long after a reel shows its Meta cross-post, which is
 * created within CROSSPOST_MAX_DELAY_S, so the reel settles in the run that
 * first reads it, instead of waiting for a newer Facebook reel and
 * reading 0 meanwhile.
 */
const CROSSPOST_SETTLE_AFTER_MS = 3_600_000;

/**
 * Adds the linked Facebook reel's counts to each Instagram row. Unpaired reels
 * are paired against one listing of the profile; a reel is settled as not
 * cross-posted only when the listing covers the two minutes after it: a newer
 * Facebook reel, or a listing read CROSSPOST_SETTLE_AFTER_MS after the reel.
 * A row whose Facebook read fails is dropped, never stored as Instagram-only.
 */
async function addCrossposts(
  store: MetaStore,
  sc: ScClient,
  profileUrl: string,
  rows: SnapshotRow[],
  now: Date,
  maxPages: number,
  errors: string[],
  /** Only on a confirmed `combined` account is an unpaired, settled reel Instagram alone. */
  countUnpaired: boolean,
  /** Where a credit cap is recorded: no paid read follows it, and paired rows not yet read are dropped. */
  stop: CapStop,
): Promise<SnapshotRow[]> {
  const state = await store.crosspostState(rows.map((r) => r.videoId));
  // A reel without an upload time or a length cannot be matched, so it is
  // never settled either.
  const unsettled = rows.filter((r) => {
    const s = state.get(r.videoId);
    return !s?.fbId && !s?.checkedAt && r.video.uploadedAt && r.video.durationSeconds != null;
  });
  const fbFor = new Map<string, string>();
  const settled = new Set<string>();
  rows.forEach((r) => {
    const s = state.get(r.videoId);
    if (s?.fbId) fbFor.set(r.videoId, s.fbId);
    else if (s?.checkedAt) settled.add(r.videoId);
  });

  if (unsettled.length && !stop.cap) {
    const oldest = Math.min(...unsettled.map((r) => Date.parse(r.video.uploadedAt!)));
    const listing = await capStops(stop, () =>
      attempt(errors, "crosspost listing", () =>
        listFacebook(sc, profileUrl, new Date(oldest - DAY_MS), maxPages),
      ),
    );
    if (listing) {
      const times = listing.reels
        .map((r) => Date.parse(r.uploadedAt ?? ""))
        .filter(Number.isFinite);
      const newest = Math.max(...times);
      const oldestListed = Math.min(...times);
      for (const r of unsettled) {
        const at = Date.parse(r.video.uploadedAt!);
        const match = findCrosspost(r.video, listing.reels);
        if (match) {
          fbFor.set(r.videoId, match.externalId);
          await store.setVideoCrosspost(r.videoId, match.externalId, now);
        } else if (
          (newest > at + CROSSPOST_MAX_DELAY_S * 1000 ||
            // An empty listing (a login wall, reels without times) proves nothing.
            (times.length > 0 && now.getTime() - at >= CROSSPOST_SETTLE_AFTER_MS)) &&
          (listing.complete || oldestListed < at)
        ) {
          await store.setVideoCrosspost(r.videoId, null, now);
          settled.add(r.videoId);
        }
      }
    }
  }

  const out: SnapshotRow[] = [];
  for (const row of rows) {
    const fbId = fbFor.get(row.videoId);
    if (!fbId) {
      // Settled as not cross-posted: Instagram alone is the full count.
      // Not settled yet: the Facebook part may exist, so no combined count.
      out.push(countUnpaired && settled.has(row.videoId) ? row : withoutCombined(row));
      continue;
    }
    // After a cap the Facebook part cannot be read: the row is dropped, as on
    // a failed read, never stored with Instagram's count alone as the whole.
    if (stop.cap) continue;
    const fb = await capStops(stop, () =>
      attempt(errors, `facebook reel ${fbId} for ${row.video.externalId}`, async () => {
        const parsed = parseFbPost(
          await sc.get("/v1/facebook/post", { url: fbReelUrl(fbId) }),
          fbId,
        );
        if (!parsed) throw new Error("no counts");
        return parsed;
      }),
    );
    if (fb) out.push({ ...row, video: combine(row.video, fb) });
  }
  return out;
}

// Instagram -------------------------------------------------------------------

/** The single-account catch-up for Instagram listings that failed. */
export const IG_CATCHUP_JOB = "instagram-catchup";

export async function runInstagramCollector(
  store: CollectorStore & MetaStore,
  sc: ScClient,
  opts: MetaOptions,
) {
  const log = opts.log ?? (() => {});
  const maxPages = opts.maxPages ?? 250;
  const recheck = (opts.recheckCrosspostDays ?? 30) * DAY_MS;
  const retry = {
    sleep: opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
    waitsMs: opts.pageRetryWaitsMs ?? IG_PAGE_RETRY_WAITS_MS,
  };
  const only = opts.onlyHandles && new Set(opts.onlyHandles.map((h) => h.toLowerCase()));
  let tracked: TrackedVideo[] | undefined;

  const spec = metaRun(sc, opts, { window: IG_WINDOW_JOB, full: IG_FULL_JOB });
  return withCollectorRun(store, spec, async (run) => {
    const { counts } = run;
    // A credit cap stops paid reads; the owner's reads so far are
    // saved, then the cap ends the run partial, as it always has.
    const stop: CapStop = { cap: null };
    const accounts = (await store.trackedAccounts()).filter(
      (a) => !only || only.has(a.handle.toLowerCase()),
    );
    const owners = await store.crosspostAccounts();
    const singles = readsSingles(only) ? await store.singleVideos() : [];
    run.accountsTotal = accounts.length;

    /** Saves listed reels as videos; a reel the listing gave no play count is re-read first. */
    async function saveListed(account: TrackedAccount, listed: MetaVideo[]) {
      for (const i of rereadsFor(listed)) {
        // After a cap, saveRows drops the reel for its missing play count.
        if (stop.cap) break;
        const reel = listed[i];
        const one = await capStops(stop, () =>
          attempt(counts.errors, `reel ${reel.externalId} re-read`, async () =>
            parseIgPost(await sc.get("/v1/instagram/post", { url: reel.url })),
          ),
        );
        // A listing caption with text stays: a re-read's '' never blanks it.
        if (one?.viewsIgOnly != null)
          listed[i] = {
            ...reel,
            ...one,
            handle: reel.handle,
            caption: reel.caption ? reel.caption : (one.caption ?? reel.caption),
          };
      }
      const ids = await store.saveVideos(account.id, listed);
      return listed.flatMap((video): SnapshotRow[] => {
        const videoId = ids.get(video.externalId);
        return videoId ? [{ videoId, video }] : [];
      });
    }

    /** Adds the cross-posts and writes the snapshots of one owner's rows. */
    async function saveRows(
      owner: CrosspostAccount | undefined,
      rows: SnapshotRow[],
      capturedAt: Date,
      label: string,
    ) {
      // A found profile's pairs are read and stored. Unpaired reels count as
      // Instagram alone only on a `combined` account; on an unverified one
      // (no search answered yet) only Instagram's own count is kept.
      if (owner?.profileUrl && owner.viewsBasis !== "instagram_only" && rows.length) {
        rows = await addCrossposts(
          store,
          sc,
          owner.profileUrl,
          rows,
          capturedAt,
          maxPages,
          counts.errors,
          owner.viewsBasis === "combined",
          stop,
        );
      } else if (owner?.viewsBasis !== "instagram_only") {
        rows = rows.map(withoutCombined);
      }

      // A read without a play count (seen once on 2026-10-29, fine on retry) is
      // skipped, never stored as a count.
      rows = rows.filter((r) => {
        if ((r.video.viewsIgOnly ?? r.video.views) !== null) return true;
        counts.errors.push(`reel ${r.video.externalId}: no play count`);
        return false;
      });
      counts.snapshotsWritten += await saveReads(store, rows, capturedAt);
      counts.videosSeen += rows.length;
      counts.creditsUsed = sc.creditsUsed();
      log(`instagram ${label}: ${rows.length} reels`);
      await store.heartbeat(run.runId, counts);
    }

    // Listings that stopped early, resumed once after every other account.
    const unfinished: Array<{
      account: TrackedAccount;
      resumeFrom: string | null;
      kept: number;
      errorAt: number;
    }> = [];
    const listingError = (handle: string, listing: IgListing, kept: number) =>
      cleanError(
        `@${handle} listing`,
        kept
          ? `stopped after ${listing.pages} pages, ${kept} reels kept: ${listing.error}`
          : listing.error,
      );

    // One pass per owner: its listing, its single reels, then its cross-posts.
    const ownerIds = [
      ...new Set([...accounts.map((a) => a.id), ...singles.map((s) => s.accountId ?? null)]),
    ];
    for (const ownerId of ownerIds) {
      const account: TrackedAccount | undefined = accounts.find((a) => a.id === ownerId);
      const owner = owners.find((o) => o.id === ownerId);
      const capturedAt = opts.now();
      const cutoff = run.cutoff(capturedAt);
      let rows: SnapshotRow[] = [];
      let name: string | null = null;
      let listingOk = false;

      // A credit cap skips every paid read after it; the reads made
      // are saved below, then the cap ends the run.
      if (account && profileReadDue({ account, readProfiles: opts.readProfiles, only })) {
        await capStops(stop, () =>
          attempt(counts.errors, `@${account.handle} profile`, async () => {
            const profile = parseIgProfile(
              await sc.get("/v1/instagram/profile", { handle: account.handle }),
            );
            if (!profile) throw new Error("no profile in response");
            name = profile.name;
            await store.saveProfile(account, profile, capturedAt);
          }),
        );
      }
      if (account && !stop.cap) {
        const listing = await listInstagram(sc, account.handle, cutoff, maxPages, null, retry);
        if (listing.capped) stop.cap ??= listing.capped;
        if (listing.reels.length) rows = await saveListed(account, listing.reels);
        if (stop.cap) {
          // The run ends: no listing error and no resume, the cap is its error.
        } else if (listing.error) {
          counts.errors.push(listingError(account.handle, listing, listing.reels.length));
          unfinished.push({
            account,
            resumeFrom: listing.resumeFrom,
            kept: listing.reels.length,
            errorAt: counts.errors.length - 1,
          });
        }
        if (!listing.error || listing.reels.length) counts.accountsSeen += 1;
        listingOk = !listing.error;
        if (unlistedPassDue({ account, listingOk, only }) && store.trackedVideos)
          tracked ??= await store.trackedVideos();
      }

      // The owner's post reads (instagram-read-plan.ts), made in its order.
      const reads = stop.cap
        ? { unlisted: [], singles: [] }
        : instagramOwnerReads({
            account,
            ownerId,
            listedRows: rows,
            listingOk,
            only,
            tracked,
            singles,
            cutoff,
          });
      // A tracked reel inside the window that a whole listing left out is
      // read from its post: a 404 counts toward marking it removed, and one that answers keeps its reads.
      for (const v of reads.unlisted) {
        if (stop.cap) break;
        const video = await capStops(stop, () =>
          readPost(
            store,
            v.id,
            null,
            `unlisted reel ${v.externalId}`,
            log,
            async () => {
              const parsed = parseIgPost(
                await sc.get("/v1/instagram/post", { url: igReelUrl(v.externalId) }),
              );
              if (!parsed) throw new Error("no reel in response");
              return parsed;
            },
            opts.now,
          ),
        );
        if (!video) continue;
        await store.saveVideos(null, [video]);
        rows.push({ videoId: v.id, video });
      }

      for (const single of reads.singles) {
        // Read in the unlisted pass already: only a store whose singles are
        // not all `tracking_mode = single` gets here (the plan assumes they are).
        if (stop.cap) break;
        if (rows.some((r) => r.videoId === single.id)) continue;
        const video = await capStops(stop, () =>
          readPost(
            store,
            single.id,
            counts.errors,
            `reel ${single.externalId}`,
            log,
            async () => {
              // The stored url is member-editable; read the reel built from its code.
              if (!REEL_CODE.test(single.externalId)) throw new Error("not a reel code");
              const parsed = parseIgPost(
                await sc.get("/v1/instagram/post", { url: igReelUrl(single.externalId) }),
              );
              if (!parsed) throw new Error("no reel in response");
              return parsed;
            },
            opts.now,
          ),
        );
        if (!video) continue;
        await store.saveVideos(null, [video]);
        rows.push({ videoId: single.id, video });
      }

      if (owner && !stop.cap && crosspostSearchDue(owner, rows.length, capturedAt, recheck)) {
        const found = await capStops(stop, () =>
          attempt(counts.errors, `@${owner.handle} crosspost search`, () =>
            findCrosspostProfile(sc, owner.handle, async () => {
              if (name) return name;
              const p = parseIgProfile(
                await sc.get("/v1/instagram/profile", { handle: owner.handle }),
              );
              return p?.name ?? null;
            }),
          ),
        );
        if (found !== undefined && !stop.cap) {
          // The search settles the basis: a linked Facebook profile makes the
          // account combined (its reels' Facebook pairs are added), none makes
          // it Instagram alone. Until a search has answered, the account stays
          // unverified and its reads carry only Instagram's own count.
          const basis: ViewsBasis = found ? "combined" : "instagram_only";
          await store.setCrosspostProfile(owner.id, found, capturedAt, basis);
          owner.profileId = found?.id ?? null;
          owner.profileUrl = found?.url ?? null;
          owner.viewsBasis = basis;
          if (found) log(`@${owner.handle}: cross-posts to Facebook ${found.id}`);
        }
      }
      await saveRows(
        owner,
        rows,
        capturedAt,
        account ? `@${account.handle}` : `singles of ${owner?.handle ?? "no account"}`,
      );
      if (stop.cap) throw stop.cap;
    }

    // A listing that stopped early is resumed from the page that failed, once,
    // after every other account: one bad minute at ScrapeCreators no longer
    // costs the account its read until the next full slot.
    for (const u of unfinished) {
      const capturedAt = opts.now();
      const listing = await listInstagram(
        sc,
        u.account.handle,
        run.cutoff(capturedAt),
        maxPages,
        u.resumeFrom,
        retry,
      );
      if (listing.capped) stop.cap ??= listing.capped;
      const rows = listing.reels.length ? await saveListed(u.account, listing.reels) : [];
      if (stop.cap) {
        await saveRows(
          owners.find((o) => o.id === u.account.id),
          rows,
          capturedAt,
          `@${u.account.handle} (resumed, credit cap)`,
        );
        throw stop.cap;
      }
      const first = counts.errors[u.errorAt];
      if (!listing.error) {
        // Recovered: a note, not a missed listing (cadence.ts missedListing).
        counts.errors[u.errorAt] =
          `@${u.account.handle} listing recovered later in the run (${first.slice(`@${u.account.handle} listing: `.length)})`.slice(
            0,
            400,
          );
      } else {
        counts.errors.push(
          listingError(u.account.handle, listing, listing.reels.length).replace(
            " listing: ",
            " listing retry: ",
          ),
        );
      }
      if (!u.kept && listing.error && !listing.reels.length) run.accountsFailed += 1;
      else if (!u.kept) counts.accountsSeen += 1;
      await saveRows(
        owners.find((o) => o.id === u.account.id),
        rows,
        capturedAt,
        `@${u.account.handle} (resumed)`,
      );
    }
  });
}

// Facebook --------------------------------------------------------------------

async function readFacebookReel(sc: ScClient, id: string): Promise<MetaVideo> {
  const parsed = parseFbPost(await sc.get("/v1/facebook/post", { url: fbReelUrl(id) }), id);
  if (!parsed) throw new Error("no counts");
  return parsed;
}

/**
 * Stored reels are read by id when one of our snapshots, or a recorded
 * restriction, is this recent. It is longer than the gap
 * between complete listings, so any reel the last one saw stays readable.
 */
const FB_BY_ID_RECENT_MS = 8 * DAY_MS;
/** A full run lists to the end when the last complete listing is older than this. */
const FB_LISTING_EVERY_MS = 7 * DAY_MS;

/**
 * Whether a full run at `at` lists every profile to the end: on a UTC Sunday,
 * or when the last complete listing is more than 7 days old. With
 * `last` undefined (the store cannot tell), only on a Sunday.
 */
export function facebookListsToEnd(at: Date, last: Date | null | undefined): boolean {
  if (at.getUTCDay() === 0 || last === null) return true;
  return last !== undefined && at.getTime() - last.getTime() > FB_LISTING_EVERY_MS;
}

/**
 * The start of the last complete listing, replayed from the start times of
 * past full runs with the rule `facebookListsToEnd` applies.
 */
export function lastFacebookListing(fullRunStarts: Date[]): Date | null {
  let last: Date | null = null;
  for (const at of [...fullRunStarts].sort((a, b) => a.getTime() - b.getTime()))
    if (facebookListsToEnd(at, last)) last = at;
  return last;
}

/**
 * Facebook profiles: the listing finds the reels and the detail call gives
 * the exact counts, since the listing's badge is rounded above 1,000. The
 * listing stops at the first page holding a stored reel, and the
 * window's stored reels read or restricted in the last 8 days are read by id
 * instead. A full run lists to the end on a UTC Sunday, or when
 * the last complete listing is more than 7 days old, to find a reel that only
 * shows up further down.
 */
export async function runFacebookCollector(
  store: CollectorStore & Partial<Pick<MetaStore, "storedFacebookReels" | "lastFacebookListingAt">>,
  sc: ScClient,
  opts: MetaOptions,
) {
  const log = opts.log ?? (() => {});
  const maxPages = opts.maxPages ?? 250;

  const spec = metaRun(sc, opts, { window: FB_WINDOW_JOB, full: FB_FULL_JOB });
  return withCollectorRun(store, spec, async (run) => {
    const { counts } = run;
    const accounts = await store.trackedAccounts();
    run.accountsTotal = accounts.length;
    const snapshotted = new Set<string>();
    // Undefined when the store cannot tell: then only a Sunday lists to the end.
    const lastListing =
      run.full && store.lastFacebookListingAt
        ? await attempt(counts.errors, "facebook last listing", () =>
            store.lastFacebookListingAt!(),
          )
        : undefined;

    for (const account of accounts) {
      const capturedAt = opts.now();
      const cutoff = run.cutoff(capturedAt);
      const rows: SnapshotRow[] = [];
      let read: boolean;
      try {
        read = await readFacebookAccount(account, capturedAt, cutoff, rows);
      } catch (e) {
        if (!(e instanceof CreditCapError)) throw e;
        // A credit cap ends the run, but the reels already paid for are kept,
        // so credits spent before the cap are never wasted.
        // Each is a whole post read; the run stays partial and never counts as a read.
        counts.snapshotsWritten += await saveReads(store, rows, capturedAt);
        counts.videosSeen += rows.length;
        counts.creditsUsed = sc.creditsUsed();
        log(`facebook ${account.handle}: ${rows.length} reels saved before the credit cap`);
        throw e;
      }
      if (!read) continue;
      counts.snapshotsWritten += await saveReads(store, rows, capturedAt);
      rows.forEach((r) => snapshotted.add(r.videoId));
      counts.videosSeen += rows.length;
      counts.accountsSeen += 1;
      counts.creditsUsed = sc.creditsUsed();
      log(`facebook ${account.handle}: ${rows.length} reels`);
      await store.heartbeat(run.runId, counts);
    }

    /** One account's profile, listing and post reads, into `rows`; false when the account failed. */
    async function readFacebookAccount(
      account: TrackedAccount,
      capturedAt: Date,
      cutoff: Date | null,
      rows: SnapshotRow[],
    ): Promise<boolean> {
      // A young run reads no profile (collect.ts), unless the id comes only from it.
      const skipProfile = opts.readProfiles === false && !!account.externalId;
      const profile = skipProfile
        ? undefined
        : await attempt(counts.errors, `${account.handle} profile`, async () => {
            const url = account.externalId
              ? fbProfileUrl(account.externalId)
              : `https://www.facebook.com/${account.handle}`;
            const parsed = parseFbProfile(await sc.get("/v1/facebook/profile", { url }));
            if (!parsed) throw new Error("no profile in response");
            await store.saveProfile(account, parsed, capturedAt);
            return parsed;
          });
      const profileId = profile?.userId ?? account.externalId;
      if (!profileId) {
        run.accountsFailed += 1;
        return false;
      }
      const recentSince = new Date(capturedAt.getTime() - FB_BY_ID_RECENT_MS);
      // A store error fails this account, not the run.
      const stored = store.storedFacebookReels
        ? await attempt(counts.errors, `${account.handle} stored reels`, () =>
            store.storedFacebookReels!(account.id, recentSince),
          )
        : [];
      if (!stored) {
        run.accountsFailed += 1;
        return false;
      }
      const listToEnd = run.full && facebookListsToEnd(capturedAt, lastListing);
      const stopAtKnown =
        !listToEnd && stored.length ? new Set(stored.map((r) => r.externalId)) : undefined;
      const listing = await attempt(counts.errors, `${account.handle} listing`, () =>
        listFacebook(sc, fbProfileUrl(profileId), cutoff, maxPages, stopAtKnown),
      );
      if (!listing) {
        run.accountsFailed += 1;
        return false;
      }
      const reels = listing.reels.filter((r) => inWindow(r.uploadedAt, cutoff));
      const ids = await store.saveVideos(
        account.id,
        reels.map((r) => ({
          ...r,
          handle: null,
          sound: null,
          views: r.badgeViews,
          likes: null,
          comments: null,
          shares: null,
          saves: null,
        })),
      );
      for (const reel of reels) {
        const videoId = ids.get(reel.externalId);
        if (!videoId) continue;
        // A restriction is recorded on the video; other failures stay run errors.
        const video = await readPost(
          store,
          videoId,
          counts.errors,
          `facebook reel ${reel.externalId}`,
          log,
          () => readFacebookReel(sc, reel.externalId),
          opts.now,
          false,
        );
        if (video)
          rows.push({
            videoId,
            video: { ...video, uploadedAt: video.uploadedAt ?? reel.uploadedAt },
          });
      }
      // Stored reels the listing did not reach, newest first as a listing
      // would give them. A 404 never counts toward removal, as for a listed
      // reel; the post read refreshes the caption and cover, and the stored
      // upload time and length stay.
      const listedIds = new Set(listing.reels.map((r) => r.externalId));
      // A reel with no upload time cannot be placed in the window, so it waits for a listing.
      const byId = stored
        .filter(
          (s) =>
            !listedIds.has(s.externalId) &&
            (s.lastSnapshotAt || (s.restrictedAt && s.restrictedAt >= recentSince)) &&
            s.uploadedAt &&
            inWindow(s.uploadedAt, cutoff),
        )
        .sort(
          (a, b) => (Date.parse(b.uploadedAt ?? "") || 0) - (Date.parse(a.uploadedAt ?? "") || 0),
        );
      for (const s of byId) {
        const video = await readPost(
          store,
          s.id,
          counts.errors,
          `facebook reel ${s.externalId}`,
          log,
          () => readFacebookReel(sc, s.externalId),
          opts.now,
          false,
        );
        if (!video) continue;
        await store.saveVideos(account.id, [
          { ...video, uploadedAt: s.uploadedAt ?? video.uploadedAt, durationSeconds: null },
        ]);
        rows.push({
          videoId: s.id,
          video: { ...video, uploadedAt: video.uploadedAt ?? s.uploadedAt },
        });
      }
      return true;
    }

    const capturedAt = opts.now();
    const singles = (await store.singleVideos()).filter(
      (s) => !snapshotted.has(s.id) && inWindow(s.uploadedAt, run.cutoff(capturedAt)),
    );
    for (const single of singles) {
      const video = await readPost(
        store,
        single.id,
        counts.errors,
        `facebook reel ${single.externalId}`,
        log,
        () => readFacebookReel(sc, single.externalId),
        opts.now,
      );
      if (!video) continue;
      counts.snapshotsWritten += await saveReads(
        store,
        [{ videoId: single.id, video }],
        capturedAt,
      );
      counts.videosSeen += 1;
    }
  });
}
