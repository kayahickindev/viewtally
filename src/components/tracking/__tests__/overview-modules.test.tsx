import "./dom-shims";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readLayout } from "@/lib/tracking/overview-data";
import type { VideoRow } from "@/lib/tracking/api/types";
import { MetricsBreakdown } from "../overview/MetricsBreakdown";
import { MostViralCards } from "../overview/MostViral";
import { OverviewPage } from "../overview/OverviewPage";
import { VideoStatsTable } from "../overview/VideoStats";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
// No workspace yet, so the Overview reads nothing from the network.
vi.mock("@/lib/workspace", () => ({
  useWorkspace: () => ({ active: null, workspaces: [], loading: false }),
}));

const row = (id: string, views: number, likes: number | null): VideoRow => ({
  id,
  platform: "instagram",
  url: `https://www.instagram.com/julietcreator/reel/${id}/`,
  caption: null,
  account: { id: "acc", username: id === "v2" ? "" : "julietcreator" },
  uploadDay: "2026-07-05",
  firstSeenAt: "2026-07-05T12:00:00Z",
  lastRefreshedAt: "2026-10-28T12:00:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  views,
  viewsIgOnly: views,
  likes,
  comments: 526,
  shares: null,
  saves: null,
  engagement: (likes ?? 0) + 526,
  engagementRate: (((likes ?? 0) + 526) / views) * 100,
  metricsFrom: null,
  metricsTo: null,
  outlierMultiplier: 1313.5,
  viralLabel: "",
  increase: { "1d": 0, "7d": 0, "14d": 0, "30d": 0 },
  day30: null,
  thumbnailUrl: null,
  collectionIds: [],
});

describe("Most Viral Videos", () => {
  it("Total cards read 'Total', show the U+2014 glyph for missing shares, ER to two decimals", () => {
    render(<MostViralCards rows={[row("v1", 1_482_306, 68_950)]} mode="total" />);
    const card = screen.getByTestId("viral-card");
    expect(within(card).getByText("#1")).toBeTruthy();
    expect(within(card).getByText("@julietcreator")).toBeTruthy();
    expect(within(card).getByText("Total Views").parentElement!.textContent).toContain("1.5M");
    expect(within(card).getByText("Total Shares").parentElement!.textContent).toContain("—");
    expect(card.textContent).toContain("4.69%");
  });
  it("Gains cards read 'Gained' and a missing username falls back to the link's handle", () => {
    render(<MostViralCards rows={[row("v2", 100, 5)]} mode="gains" />);
    expect(screen.getByText("Gained Views")).toBeTruthy();
    expect(screen.getByText("@julietcreator")).toBeTruthy();
  });
});

describe("Video Stats", () => {
  it("shows 'Loading video stats...' while it loads", () => {
    render(<VideoStatsTable rows={[]} loading accountEr={new Map()} />);
    expect(screen.getByText("Loading video stats...")).toBeTruthy();
  });
  it("sorts by Views descending, then by any header", () => {
    render(
      <VideoStatsTable
        rows={[row("a", 100, 50), row("b", 300, 5), row("c", 200, null)]}
        accountEr={new Map([["acc", 10]])}
      />,
    );
    const ids = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.getAttribute("data-video"));
    expect(ids()).toEqual(["b", "c", "a"]);
    fireEvent.click(screen.getByRole("button", { name: "Likes" }));
    expect(ids()).toEqual(["a", "b", "c"]);
  });
});

describe("Metrics Breakdown", () => {
  it("a negative gain reads red with the minus, never as growth", () => {
    const shown = (value: number) => ({ value, display: String(value) });
    const per = {
      views: shown(-473_993),
      likes: shown(-4_092),
      comments: shown(-56),
      shares: shown(0),
      saves: shown(0),
      engagement: shown(0),
    };
    render(
      <MetricsBreakdown
        card={{}}
        rows={[]}
        summary={{
          from: "2026-10-23",
          to: "2026-10-29",
          days: 7,
          cards: per,
          breakdown: { daily: per, weekly: per },
          uploads: {
            total: 105,
            perDay: 15,
            perWeek: 105,
            display: { perDay: "15.0", perWeek: "105.0" },
          },
        }}
      />,
    );
    const cell = document.querySelector('[data-row="daily"] [data-cell="viewsGain"] span')!;
    expect(cell.textContent).toBe("-473,993");
    expect(cell.className).toContain("text-red-600");
  });
});

describe("Overview without Revenue", () => {
  it("drops a stored layout's unknown module ids instead of crashing, and shows no Revenue card", async () => {
    // A layout saved before the Revenue card went away, with ids nothing knows.
    window.localStorage.setItem(
      "vt.overview.modules",
      JSON.stringify({
        order: ["revenue", "videoStats", "mostViral"],
        hidden: ["revenue", "duration"],
      }),
    );
    expect(readLayout()).toEqual({
      order: ["videoStats", "mostViral", "virality", "duration", "breakdown"],
      hidden: ["duration"],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <OverviewPage today="2026-10-28" />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const strip = screen.getByTestId("kpi-strip");
    expect(within(strip).queryByText("Revenue")).toBeNull();
    expect(screen.queryByText("Set up integration")).toBeNull();
    expect(
      within(strip)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toHaveLength(6);
    // Edit Modules offers only real modules to add back.
    fireEvent.click(screen.getByRole("button", { name: "Edit Modules" }));
    expect(screen.getByText("Add More Widgets")).toBeTruthy();
    window.localStorage.removeItem("vt.overview.modules");
  });
});
