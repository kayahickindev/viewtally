// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, db, member, OTHER_WS, resetHarness, state, TOKEN, WS } from "@/test/route-harness";
import { writes, type Op } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client.server", async () => ({
  supabaseAdmin: (await import("@/test/route-harness")).admin,
}));
vi.mock("@supabase/supabase-js", async () => ({
  createClient: (await import("@/test/route-harness")).createClient,
}));

import { Route as Accounts } from "@/routes/api/v1/accounts";
import { Route as AccountById } from "@/routes/api/v1/accounts.$id";

const T = "tracking.creator_accounts";
const q = (path: string, ws = WS) => `${path}?workspaceId=${ws}`;

let existing: {
  id: string;
  platform: string;
  handle: string;
  status: string;
  external_id?: string | null;
}[];
let nextId: number;

beforeEach(() => {
  resetHarness();
  existing = [
    { id: "a-lima", platform: "instagram", handle: "lima.creator", status: "active" },
    { id: "a-old", platform: "tiktok", handle: "oldcreator", status: "archived" },
  ];
  nextId = 1;
  db.tables[T] = (op: Op) => {
    if (op.action === "select") return { data: existing };
    if (op.action === "insert") {
      const rows = (Array.isArray(op.payload) ? op.payload : [op.payload]) as {
        platform: string;
        handle: string;
      }[];
      const out = rows.map((r) => ({
        id: `new-${nextId++}`,
        platform: r.platform,
        handle: r.handle,
      }));
      return { data: Array.isArray(op.payload) ? out : out[0] };
    }
    if (op.action === "update") {
      const id = op.filters.find((f) => f.column === "id")?.value;
      const row = existing.find((r) => r.id === id);
      return {
        data: row ? [{ id: row.id, status: "active", ...(op.payload as object) }] : [],
      };
    }
  };
});

describe("POST /api/v1/accounts (Track Accounts)", () => {
  const links = [
    "www.tiktok.com/@sample.creator",
    "https://www.instagram.com/lima.creator/",
    "https://www.tiktok.com/@OldCreator",
    "https://www.tiktok.com/@sample.creator?lang=en",
    "https://www.tiktok.com/@sample.creator/video/7300000000000000000",
    "not a profile",
  ];

  it("rejects anonymous callers and non-members without writing", async () => {
    expect(
      (await call(Accounts, "POST", { path: q("/api/v1/accounts"), body: { links } })).status,
    ).toBe(401);
    member(OTHER_WS);
    const res = await call(Accounts, "POST", {
      path: q("/api/v1/accounts"),
      token: TOKEN,
      body: { links },
    });
    expect(res.status).toBe(403);
    expect(writes(state, T)).toHaveLength(0);
  });

  it("adds new profiles, reactivates stopped ones, skips the rest with a reason", async () => {
    member();
    const res = await call(Accounts, "POST", {
      path: q("/api/v1/accounts"),
      token: TOKEN,
      body: { links },
    });
    expect(res.status).toBe(200);
    const data = res.json.data as { line: string; status: string; reason?: string }[];
    expect(data.map((r) => r.status)).toEqual([
      "added",
      "already",
      "reactivated",
      "skipped",
      "skipped",
    ]);
    expect(data[3].reason).toMatch(/Video link/);
    expect(data[4].reason).toBeTruthy();

    const inserts = writes(state, T).filter((o) => o.action === "insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0].payload).toEqual([
      {
        workspace_id: WS,
        platform: "tiktok",
        handle: "sample.creator",
        source: "public",
        status: "active",
      },
    ]);
    const updates = writes(state, T).filter((o) => o.action === "update");
    expect(updates).toHaveLength(1);
    expect(updates[0].payload).toEqual({ status: "active", paused_reason: null });
    // Every write is pinned to the caller's workspace.
    for (const w of [...updates])
      expect(w.filters).toContainEqual({ kind: "eq", column: "workspace_id", value: WS });
    // The list read is the caller's workspace only.
    const read = state.ops.find((o) => o.table === T && o.action === "select")!;
    expect(read.filters).toContainEqual({ kind: "eq", column: "workspace_id", value: WS });
  });

  it("400s on a body that is not a list of links", async () => {
    member();
    for (const body of [{}, { links: "x" }, { links: [1] }]) {
      const res = await call(Accounts, "POST", { path: q("/api/v1/accounts"), token: TOKEN, body });
      expect(res.status).toBe(400);
    }
    expect(writes(state, T)).toHaveLength(0);
  });
});

describe("PATCH /api/v1/accounts/:id", () => {
  const patch = (body: unknown, id = "a-lima") =>
    call(AccountById, "PATCH", {
      path: q(`/api/v1/accounts/${id}`),
      token: TOKEN,
      body,
      params: { id },
    });

  it("stops tracking by archiving, never deleting", async () => {
    member();
    const res = await patch({ status: "archived" });
    expect(res.status).toBe(200);
    expect(writes(state, T).map((o) => o.action)).toEqual(["update"]);
    expect(writes(state, T)[0].payload).toEqual({ status: "archived", paused_reason: null });
  });

  it("400s on anything but archiving, 404s on another workspace's account", async () => {
    member();
    expect((await patch({ trackingWindow: "latest_10" })).status).toBe(400);
    expect((await patch({ status: "deleted" })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect((await patch({ status: "archived" }, "someone-else")).status).toBe(404);
  });

  it("rejects non-members", async () => {
    member(OTHER_WS);
    expect((await patch({ status: "archived" })).status).toBe(403);
    expect(writes(state, T)).toHaveLength(0);
  });
});

// The per-request line cap, the active-account cap and dedupe.
describe("Track Accounts limits and dedupe", () => {
  const post = (body: unknown) =>
    call(Accounts, "POST", { path: q("/api/v1/accounts"), token: TOKEN, body });
  const ig = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => `https://www.instagram.com/junk${from + i}`);

  it("caps the lines inside the strings, not the array: 600 lines in one string are refused", async () => {
    member();
    const res = await post({ links: [ig(600).join("\n")] });
    expect(res.status).toBe(400);
    expect(writes(state, T)).toHaveLength(0);
  });

  it("comma-joined links are one line, not 2,000 accounts", async () => {
    member();
    const res = await post({ links: [ig(2000).join(",")] });
    expect(res.status).toBe(200);
    expect((res.json.data as { status: string }[]).map((r) => r.status)).toEqual(["skipped"]);
    expect(writes(state, T)).toHaveLength(0);
  });

  it("adds every new account in one insert", async () => {
    member();
    const res = await post({ links: ig(3) });
    expect(res.status).toBe(200);
    expect(writes(state, T).filter((o) => o.action === "insert")).toHaveLength(1);
    expect((res.json.data as { status: string }[]).map((r) => r.status)).toEqual([
      "added",
      "added",
      "added",
    ]);
  });

  it("stops at the workspace cap on active Instagram and Facebook accounts", async () => {
    member();
    existing = Array.from({ length: 49 }, (_, i) => ({
      id: `ig-${i}`,
      platform: "instagram",
      handle: `creator${i}`,
      status: "active",
    }));
    const res = await post({ links: [...ig(3), "www.tiktok.com/@sample.creator"] });
    const data = res.json.data as { status: string; reason?: string }[];
    expect(data.map((r) => r.status)).toEqual(["added", "skipped", "skipped", "added"]);
    expect(data[1].reason).toMatch(/50 active Instagram accounts/);
  });

  it("matches a numeric Facebook id against the account's stored external id", async () => {
    member();
    existing = [
      {
        id: "a-lima-fb",
        platform: "facebook",
        handle: "limacreator",
        status: "active",
        external_id: "61500000000017",
      },
    ];
    const res = await post({ links: ["https://www.facebook.com/profile.php?id=61500000000017"] });
    expect((res.json.data as { status: string }[])[0].status).toBe("already");
    expect(writes(state, T)).toHaveLength(0);
  });

  it("reports a paused account as paused and leaves it paused", async () => {
    member();
    existing = [{ id: "a-papa", platform: "instagram", handle: "papa", status: "paused" }];
    const res = await post({ links: ["https://www.instagram.com/papa/"] });
    const [r] = res.json.data as { status: string; reason?: string }[];
    expect(r.status).toBe("paused");
    expect(writes(state, T)).toHaveLength(0);
  });

  it("PATCH cannot wake an account: status accepts archived only", async () => {
    member();
    const res = await call(AccountById, "PATCH", {
      path: q("/api/v1/accounts/a-lima"),
      token: TOKEN,
      body: { status: "active" },
      params: { id: "a-lima" },
    });
    expect(res.status).toBe(400);
    expect(writes(state, T)).toHaveLength(0);
  });
});
