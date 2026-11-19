// A cold load of a deep link (/tracking/videos?from=...) must not bounce a
// member to /onboarding: while the session arrives, the workspace list from
// the signed-out pass must not read as "loaded and empty".
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
const rows = vi.hoisted(() => ({ resolve: null as null | ((v: unknown) => void) }));

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => new Promise((resolve) => (rows.resolve = resolve)),
      }),
    }),
  },
}));

import { WorkspaceProvider, useWorkspace } from "@/lib/workspace";

function Probe() {
  const { loading, workspaces } = useWorkspace();
  return <span data-testid="ws">{loading ? "loading" : `ready:${workspaces.length}`}</span>;
}

describe("WorkspaceProvider on a cold load", () => {
  it("stays loading from the moment the session arrives until that user's workspaces load", async () => {
    const { rerender } = render(
      <WorkspaceProvider>
        <Probe />
      </WorkspaceProvider>,
    );
    await act(async () => {});
    expect(screen.getByTestId("ws")).toHaveTextContent("ready:0");

    auth.user = { id: "member" };
    const seen: string[] = [];
    const Spy = () => {
      const { loading, workspaces } = useWorkspace();
      seen.push(loading ? "loading" : `ready:${workspaces.length}`);
      return null;
    };
    rerender(
      <WorkspaceProvider>
        <Probe />
        <Spy />
      </WorkspaceProvider>,
    );
    // Before the fetch answers, no render may claim "loaded with no workspace".
    expect(seen).not.toContain("ready:0");

    await act(async () => {
      rows.resolve!({
        data: [
          {
            role: "member",
            workspaces: {
              id: "w1",
              name: "Northwind",
              onboarding_completed_at: null,
              logo_url: null,
            },
          },
        ],
        error: null,
      });
    });
    expect(screen.getByTestId("ws")).toHaveTextContent("ready:1");
    expect(seen).not.toContain("ready:0");
  });
});
