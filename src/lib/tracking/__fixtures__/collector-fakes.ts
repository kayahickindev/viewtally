/**
 * The collector fakes the Instagram and Facebook suites share: a ScrapeCreators
 * client that answers from scripted routes and counts credits, and an in-memory
 * collector and Meta store. Moved from meta-collector.test.ts.
 */
import type {
  CrosspostAccount,
  CrosspostState,
  MetaStore,
  StoredFacebookReel,
} from "../meta-collector";
import { CreditCapError, type MetaVideo, type ScClient } from "../scrapecreators";
import type {
  CollectorStore,
  RunCounts,
  RunStatus,
  SingleVideo,
  SnapshotRow,
  TrackedAccount,
  TrackedVideo,
} from "../tiktok-collector";

export type Handler = (
  params: Record<string, string | null | undefined>,
) => Record<string, unknown>;

export function fakeSc(routes: Record<string, Handler>, maxCredits = 1000) {
  const calls: Array<{ route: string; params: Record<string, string | null | undefined> }> = [];
  let used = 0;
  const sc: ScClient = {
    creditsUsed: () => used,
    async get(route, params) {
      if (used >= maxCredits) throw new CreditCapError("credit cap reached");
      const h = routes[route];
      if (!h) throw new Error(`${route} HTTP 404: no route`);
      calls.push({ route, params });
      used += 1;
      return h(params);
    },
  };
  return { sc, calls };
}

export function memoryStore(opts: {
  accounts: TrackedAccount[];
  singles?: SingleVideo[];
  owners?: CrosspostAccount[];
  crosspost?: Record<string, CrosspostState>;
  lastFull?: Date | null;
  /** Tracked videos (the unlisted-reel pass); absent, the store has none. */
  tracked?: TrackedVideo[];
  /** Stored Facebook reels per account; absent, the store cannot list them. */
  fbStored?: Array<
    Omit<StoredFacebookReel, "restrictedAt"> & { accountId: string; restrictedAt?: Date | null }
  >;
  /**
   * The last complete Facebook listing; with the key absent, the
   * store cannot tell, and a store error when it is an Error.
   */
  fbListedAt?: Date | null | Error;
  /** Account ids whose stored reels read throws. */
  fbStoredFails?: string[];
}) {
  const state = {
    runs: [] as Array<{
      id: number;
      job: string;
      status: RunStatus | "running";
      counts?: RunCounts;
    }>,
    videos: new Map<string, { id: string; accountId: string | null; video: MetaVideo }>(),
    snapshots: [] as SnapshotRow[],
    profiles: [] as unknown[],
    owners: opts.owners ?? [],
    crosspost: new Map(Object.entries(opts.crosspost ?? {})),
    notFound: new Map<string, number>(),
    removed: new Set<string>(),
    restricted: new Map<string, { reason: string; since: Date; checked: Date }>(),
  };
  const store: CollectorStore & MetaStore = {
    lastFullSweepAt: async () => opts.lastFull ?? null,
    startRun: async (job) => {
      state.runs.push({ id: state.runs.length + 1, job, status: "running" });
      return state.runs.length;
    },
    heartbeat: async () => {},
    finishRun: async (id, status, counts) => {
      Object.assign(state.runs[id - 1], { status, counts: structuredClone(counts) });
    },
    trackedAccounts: async () => opts.accounts,
    singleVideos: async () => opts.singles ?? [],
    saveProfile: async (_a, p) => {
      state.profiles.push(p);
    },
    saveVideos: async (accountId, videos) => {
      const ids = new Map<string, string>();
      for (const v of videos) {
        const known = state.videos.get(v.externalId);
        const id = known?.id ?? `vid-${v.externalId}`;
        state.videos.set(v.externalId, {
          id,
          accountId: accountId ?? known?.accountId ?? null,
          video: v,
        });
        ids.set(v.externalId, id);
      }
      return ids;
    },
    saveSnapshots: async (rows) => {
      state.snapshots.push(...rows);
      // A read of ours resets the 404 count, as the database's trigger does.
      rows.forEach((r) => state.notFound.delete(r.videoId));
      return rows.length;
    },
    ...(opts.fbStored
      ? {
          storedFacebookReels: async (accountId: string, since: Date) => {
            if (opts.fbStoredFails?.includes(accountId)) throw new Error("stored reels: timeout");
            return opts
              .fbStored!.filter((r) => r.accountId === accountId && !state.removed.has(r.id))
              .map(({ accountId: _a, ...r }) => ({
                ...r,
                lastSnapshotAt:
                  r.lastSnapshotAt && r.lastSnapshotAt >= since ? r.lastSnapshotAt : null,
                restrictedAt: r.restrictedAt ?? null,
              }));
          },
        }
      : {}),
    ...("fbListedAt" in opts
      ? {
          lastFacebookListingAt: async () => {
            if (opts.fbListedAt instanceof Error) throw opts.fbListedAt;
            return opts.fbListedAt ?? null;
          },
        }
      : {}),
    ...(opts.tracked
      ? { trackedVideos: async () => opts.tracked!.filter((v) => !state.removed.has(v.id)) }
      : {}),
    noteRestricted: async (id, reason, at) => {
      const was = state.restricted.get(id);
      state.restricted.set(id, { reason, since: was?.since ?? at, checked: at });
    },
    clearRestricted: async (ids) => {
      ids.forEach((id) => state.restricted.delete(id));
    },
    noteNotFound: async (id) => {
      const n = (state.notFound.get(id) ?? 0) + 1;
      state.notFound.set(id, n);
      if (n >= 2) state.removed.add(id);
      return state.removed.has(id);
    },
    crosspostAccounts: async () => state.owners,
    setCrosspostProfile: async (id, profile, checkedAt, viewsBasis) => {
      const o = state.owners.find((x) => x.id === id)!;
      Object.assign(o, {
        profileId: profile?.id ?? null,
        profileUrl: profile?.url ?? null,
        checkedAt,
        viewsBasis,
      });
    },
    crosspostState: async (ids) =>
      new Map(
        ids.flatMap((id) => (state.crosspost.has(id) ? [[id, state.crosspost.get(id)!]] : [])),
      ),
    setVideoCrosspost: async (id, fbId, checkedAt) => {
      state.crosspost.set(id, { fbId, checkedAt });
    },
  };
  return { store, state };
}
