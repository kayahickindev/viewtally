// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, member, resetHarness, state, TOKEN, WS } from "@/test/route-harness";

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

import { Route as Creators } from "@/routes/api/v1/creators";
import { Route as CreatorById } from "@/routes/api/v1/creators.$id";

/** The harness answers every membership as owner; this makes the caller a plain member. */
function asRole(role: string) {
  const base = state.resolve!;
  state.resolve = (op) =>
    op.table === "workspace_members" && op.action === "select" ? { data: { role } } : base(op);
}

const writes = [
  ["add a creator to the program", Creators, {}],
  ["edit, re-link or off-board a creator", CreatorById, { id: "c1" }],
] as const;

describe("/api/v1/creators writes are for workspace owners", () => {
  beforeEach(() => {
    resetHarness();
    vi.clearAllMocks();
    member();
  });

  for (const [what, route, params] of writes) {
    it(`a member cannot ${what}`, async () => {
      asRole("member");
      const res = await call(route, "POST", {
        path: `/x?workspaceId=${WS}`,
        token: TOKEN,
        params,
        body: {},
      });
      expect(res.status).toBe(403);
    });
    it(`an owner can ${what}`, async () => {
      const res = await call(route, "POST", {
        path: `/x?workspaceId=${WS}`,
        token: TOKEN,
        params,
        body: {},
      });
      expect(res.status).toBe(200);
    });
  }

  it("a member still reads the page", async () => {
    asRole("member");
    const res = await call(Creators, "GET", { path: `/x?workspaceId=${WS}`, token: TOKEN });
    expect(res.status).toBe(200);
  });
});
