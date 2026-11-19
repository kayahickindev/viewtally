// A row read more than 12 hours ago, or whose account is paused,
// says "last read Nh ago" on All Videos, All Accounts and the video page. A
// row read an hour ago says nothing.

import "./dom-shims";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AccountRow, VideoRow } from "@/lib/tracking/api/types";
import { accountColumns } from "../accounts/account-columns";
import { DataTable } from "../data-table/DataTable";
import { staleLabel } from "../StaleNote";
import { videoColumns } from "../videos/video-columns";
import { VideoDetailHeader } from "../videos/VideoDetail";

const NOW = new Date("2026-10-31T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const video = (over: Partial<VideoRow> = {}): VideoRow =>
  ({
    id: "v1",
    platform: "tiktok",
    url: "https://www.tiktok.com/@mikecreator/video/7653900000000000002",
    caption: "a video",
    account: { id: "a1", username: "mikecreator" },
    uploadDay: "2026-10-01",
    firstSeenAt: "2026-10-01T20:00:00Z",
    lastRefreshedAt: hoursAgo(1),
    lengthSec: 30,
    sound: { name: null, link: null },
    trackingMode: "account",
    flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
    views: 1000,
    viewsIgOnly: null,
    likes: 10,
    comments: 1,
    shares: 0,
    saves: 0,
    engagement: 11,
    engagementRate: 1.1,
    metricsFrom: null,
    metricsTo: null,
    outlierMultiplier: 1,
    viralLabel: "",
    increase: { "1d": 0, "7d": 0, "14d": 0, "30d": 0 },
    day30: null,
    thumbnailUrl: null,
    collectionIds: [],
    ...over,
  }) as VideoRow;

function videos(rows: VideoRow[], paused: string[] = []) {
  const cols = videoColumns({
    rowMenu: () => [],
    collectionName: () => undefined,
    onAccountQuery: () => {},
    now: NOW,
    pausedAccounts: new Set(paused),
  });
  return render(
    <TooltipProvider>
      <DataTable columns={cols} data={rows} getRowId={(r) => r.id} />
    </TooltipProvider>,
  );
}

describe("staleLabel", () => {
  it("is empty within 12 hours and says the hours after", () => {
    expect(staleLabel(hoursAgo(1), false, NOW)).toBeNull();
    expect(staleLabel(hoursAgo(12), false, NOW)).toBeNull();
    expect(staleLabel(hoursAgo(13), false, NOW)).toBe("last read 13h ago");
    expect(staleLabel(hoursAgo(45), false, NOW)).toBe("last read 45h ago");
    expect(staleLabel(hoursAgo(24 * 5 + 3), false, NOW)).toBe("last read 5d ago");
  });

  it("always shows for a paused account, and never for a row not read yet", () => {
    expect(staleLabel(hoursAgo(1), true, NOW)).toBe("last read 1h ago");
    expect(staleLabel(null, true, NOW)).toBeNull();
    expect(staleLabel(null, false, NOW)).toBeNull();
  });
});

describe("All Videos", () => {
  it("labels a row read 13 hours ago and not one read an hour ago", () => {
    videos([video({ id: "old", lastRefreshedAt: hoursAgo(13) }), video({ id: "new" })]);
    const notes = screen.getAllByTestId("stale-note");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toHaveTextContent("last read 13h ago");
    expect(notes[0].closest("tr")).toHaveAttribute("data-row-id", "old");
  });

  it("labels a paused account's video however recent its read", () => {
    videos([video({ lastRefreshedAt: hoursAgo(2) })], ["a1"]);
    expect(screen.getByTestId("stale-note")).toHaveTextContent("last read 2h ago");
  });
});

describe("All Accounts", () => {
  const account = (over: Partial<AccountRow>): AccountRow =>
    ({
      id: "a1",
      platform: "tiktok",
      username: "mikecreator",
      url: "https://www.tiktok.com/@mikecreator",
      trackingWindow: "all",
      videosTracked: 1,
      videosOnPlatform: 1,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      engagement: 0,
      engagementRate: 0,
      avgViewsPerVideo: 0,
      posting: { from: "2026-10-24", to: "2026-10-30", cells: [], total: 0, perDay: 0 },
      meanViews: 0,
      medianViews: 0,
      mostViewed: 0,
      percentOutperform10x: 0,
      percentOutperform25x: 0,
      viralVideos: 0,
      followers: null,
      following: null,
      followersChange: null,
      lastRefreshedAt: hoursAgo(1),
      paused: false,
      firstTrackedAt: null,
      firstVideoDay: null,
      lastVideoDay: null,
      pendingFirstRefresh: false,
      flags: { removed: false, private: false, empty: false },
      ...over,
    }) as AccountRow;

  it("labels a stale and a paused account, not a fresh one", () => {
    const cols = accountColumns({ range: null, onMenu: () => {}, now: NOW }).filter(
      (c) => c.id === "username",
    );
    render(
      <TooltipProvider>
        <DataTable
          columns={cols}
          data={[
            account({ id: "fresh" }),
            account({ id: "stale", lastRefreshedAt: hoursAgo(30) }),
            account({ id: "paused", paused: true, lastRefreshedAt: hoursAgo(3) }),
          ]}
          getRowId={(r) => r.id}
        />
      </TooltipProvider>,
    );
    const notes = screen.getAllByTestId("stale-note");
    expect(notes.map((n) => [n.closest("tr")!.getAttribute("data-row-id"), n.textContent])).toEqual(
      [
        ["stale", "last read 30h ago"],
        ["paused", "last read 3h ago"],
      ],
    );
  });
});

describe("the video page", () => {
  it("shows the label beside the platform when stale, nothing when fresh", () => {
    const { rerender } = render(
      <VideoDetailHeader video={video({ lastRefreshedAt: hoursAgo(13) })} now={NOW} />,
    );
    expect(screen.getByTestId("stale-note")).toHaveTextContent("last read 13h ago");
    rerender(<VideoDetailHeader video={video()} now={NOW} />);
    expect(screen.queryByTestId("stale-note")).toBeNull();
  });
});
