// The /api/v1 GET reads whose answer depends only on the workspace's data and
// the UTC day, by route. Their routes answer through the shared
// response cache, and /api/v1/warm computes the default views from the same
// functions, so a warmed body is the one the route would compute.
// /freshness is not here: it reports the current time.

import {
  accountSortFields,
  defaultAccountSort,
  defaultVideoSort,
  parseMetricRules,
  videoSortFields,
} from "./engine";
import { BadRequest, parseDay, parseLimit, parseOffset, parseSort } from "./scope";
import type { TrackingRequest } from "./types";

/** asOf=day30: each video's count on its upload day + 30, the payouts lens. */
function parseAsOf(v: string | null): "day30" | undefined {
  if (v == null || v === "") return undefined;
  if (v === "day30") return v;
  throw new BadRequest("asOf must be day30");
}

export const reads = {
  accounts: ({ api, scope, query }: TrackingRequest) =>
    api.accounts(scope, parseSort(query.get("sort"), accountSortFields, defaultAccountSort)),
  "accounts/$id": ({ api, scope, params }: TrackingRequest) => api.account(params.id, scope),
  "overview/accounts": ({ api, scope }: TrackingRequest) => api.filterAccounts(scope),
  "overview/duration": ({ api, scope }: TrackingRequest) => api.duration(scope),
  "overview/series": ({ api, scope }: TrackingRequest) => api.series(scope),
  "overview/summary": ({ api, scope }: TrackingRequest) => api.summary(scope),
  "overview/top-videos": ({ api, scope, query }: TrackingRequest) => {
    const mode = query.get("mode") ?? "gains";
    if (mode !== "gains" && mode !== "total") throw new BadRequest("mode is gains or total");
    return api.topVideos(scope, mode, parseLimit(query.get("limit"), 100, 500));
  },
  "overview/virality": ({ api, scope }: TrackingRequest) => api.virality(scope),
  sounds: ({ api, scope }: TrackingRequest) => api.sounds(scope),
  videos: ({ api, scope, query }: TrackingRequest) =>
    api.videos(scope, {
      search: query.get("search") ?? undefined,
      sort: parseSort(query.get("sort"), videoSortFields, defaultVideoSort),
      offset: parseOffset(query.get("offset")),
      limit: parseLimit(query.get("limit"), 100, 500),
      metrics: parseMetricRules(query.get("filters")),
      asOf: parseAsOf(query.get("asOf")),
    }),
  "videos/$id/daily": ({ api, query, params }: TrackingRequest) =>
    api.videoDaily(params.id, parseDay(query.get("from"), "from"), parseDay(query.get("to"), "to")),
  // Day30 is the payouts reading (payout_views_at at upload day + 30).
  "videos/day30": ({ api, scope, query }: TrackingRequest) => {
    const from = parseDay(query.get("uploadedFrom"), "uploadedFrom");
    const to = parseDay(query.get("uploadedTo"), "uploadedTo");
    if (!from || !to) throw new BadRequest("uploadedFrom and uploadedTo are required");
    return api.day30(scope, from, to);
  },
} satisfies Record<string, (req: TrackingRequest) => Promise<unknown>>;

export type ReadName = keyof typeof reads;
