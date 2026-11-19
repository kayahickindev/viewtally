// @vitest-environment node
// a viewer reads the workspace and every write route refuses them,
// before the route's own work starts. A member keeps its writes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, member, resetHarness, state, TOKEN, WS } from "@/test/route-harness";
import { writes as dbWrites } from "@/test/fake-supabase";

const { api } = vi.hoisted(() => ({
  api: {
    overview: vi.fn(async () => ({ ok: true })),
    saveCreator: vi.fn(async () => ({ id: "c1" })),
  },
}));

vi.mock("@/integrations/supabase/client.server", async () => ({
  supabaseAdmin: (await import("@/test/route-harness")).admin,
}));
vi.mock("@supabase/supabase-js", async () => ({
  createClient: (await import("@/test/route-harness")).createClient,
}));
vi.mock("@/lib/tracking/payouts/engine", () => ({ createCreatorsApi: () => api }));
vi.mock("@/lib/tracking/payouts/supabase-source", () => ({ supabaseCreatorsSource: () => ({}) }));

import { VIEWER_READ_ONLY } from "@/lib/api-auth.server";
import { Route as Accounts } from "@/routes/api/v1/accounts";
import { Route as AccountById } from "@/routes/api/v1/accounts.$id";
import { Route as Creators } from "@/routes/api/v1/creators";
import { Route as CreatorById } from "@/routes/api/v1/creators.$id";
import { Route as Team } from "@/routes/api/v1/team";
import { Route as TeamMember } from "@/routes/api/v1/team.$userId";
import { Route as VideosCollections } from "@/routes/api/v1/videos.collections";
import { Route as VideosTrack } from "@/routes/api/v1/videos.track";

/** The harness answers every membership as owner; this sets the caller's role. */
function asRole(role: string) {
  const base = state.resolve!;
  state.resolve = (op) =>
    op.table === "workspace_members" && op.action === "select" ? { data: { role } } : base(op);
}

const q = `/x?workspaceId=${WS}`;
const writeRoutes = [
  ["Track Videos", VideosTrack, "POST", { links: ["https://www.tiktok.com/@a/video/1"] }, {}],
  [
    "Add to Collections",
    VideosCollections,
    "POST",
    { videoIds: ["v1"], collectionIds: ["c1"] },
    {},
  ],
  ["Track Accounts", Accounts, "POST", { links: ["https://www.tiktok.com/@a"] }, {}],
  ["Stop Tracking Account", AccountById, "PATCH", { status: "archived" }, { id: "a1" }],
  ["add a creator", Creators, "POST", {}, {}],
  ["edit a creator", CreatorById, "POST", {}, { id: "c1" }],
  ["invite", Team, "POST", { email: "a@b.co" }, {}],
  ["change a role", TeamMember, "PATCH", { role: "owner" }, { userId: "u2" }],
  ["remove someone", TeamMember, "DELETE", undefined, { userId: "u2" }],
] as const;

describe("a viewer changes nothing through the API", () => {
  beforeEach(() => {
    resetHarness();
    vi.clearAllMocks();
    member();
    asRole("viewer");
  });

  for (const [what, route, method, body, params] of writeRoutes) {
    it(`refuses ${what}`, async () => {
      const res = await call(route, method, { path: q, token: TOKEN, params, body });
      expect(res.status).toBe(403);
      expect(res.json).toEqual({ error: { message: VIEWER_READ_ONLY } });
      expect(dbWrites(state)).toEqual([]);
      expect(api.saveCreator).not.toHaveBeenCalled();
    });
  }

  it("still reads", async () => {
    const res = await call(Creators, "GET", { path: q, token: TOKEN });
    expect(res.status).toBe(200);
    expect(api.overview).toHaveBeenCalled();
  });
});

describe("a member keeps its writes", () => {
  beforeEach(() => {
    resetHarness();
    vi.clearAllMocks();
    member();
    asRole("member");
  });

  it("Track Videos and Track Accounts pass the role check", async () => {
    for (const [route, body] of [
      [VideosTrack, { links: ["https://www.tiktok.com/@a/video/1"] }],
      [Accounts, { links: ["https://www.tiktok.com/@a"] }],
    ] as const) {
      const res = await call(route, "POST", { path: q, token: TOKEN, body });
      expect(res.status).not.toBe(403);
    }
  });
});
