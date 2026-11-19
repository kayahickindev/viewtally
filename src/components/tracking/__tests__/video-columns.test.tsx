import "./dom-shims";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { VideoRow } from "@/lib/tracking/api/types";
import { DataTable } from "../data-table/DataTable";
import { day30UnknownTip, videoColumns } from "../videos/video-columns";
import { countDay30Unknown, day30LeftOutText } from "../videos/AllVideos";

const base: VideoRow = {
  id: "v1",
  platform: "instagram",
  url: "https://www.instagram.com/reel/CReel100013/",
  caption: "a reel",
  account: { id: "a1", username: "limacreator" },
  uploadDay: "2026-09-07",
  firstSeenAt: "2026-09-07T20:00:00Z",
  lastRefreshedAt: "2026-10-29T10:00:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: "account",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  views: 800_000,
  viewsIgOnly: 800_000,
  likes: 40_000,
  comments: 300,
  shares: null,
  saves: null,
  engagement: 40_300,
  engagementRate: 5,
  metricsFrom: null,
  metricsTo: null,
  outlierMultiplier: 3,
  viralLabel: "2x above usual",
  increase: { "1d": 0, "7d": 0, "14d": 0, "30d": 0 },
  day30: 830_000,
  thumbnailUrl: null,
  collectionIds: [],
} as VideoRow;

function table(rows: VideoRow[], day30 = false, onAccountQuery = (_q: string) => {}) {
  const cols = videoColumns({
    rowMenu: () => [],
    collectionName: () => undefined,
    onAccountQuery,
    now: new Date("2026-10-30T00:00:00Z"),
    day30,
  });
  return render(
    <TooltipProvider>
      <DataTable columns={cols} data={rows} getRowId={(r) => r.id} />
    </TooltipProvider>,
  );
}

describe("All Videos columns", () => {
  // Payouts read payout_views_at at the imported upload day + 30. The day-30
  // lens's own counts (video_daily at the UTC day + 30) can differ: a video
  // can read 800,000 there and be paid on 830,000. The lens must show what is paid.
  it("shows the payouts' day-30 reading under As of day 30", () => {
    table([base], true);
    expect(screen.getByText("830K")).toBeInTheDocument();
    expect(screen.queryByText("800K")).toBeNull();
    expect(screen.getByText("Views at Day 30")).toBeInTheDocument();
  });

  it("marks a video whose day 30 has not come yet", () => {
    table([{ ...base, id: "v2", uploadDay: "2026-10-20", day30: null, views: 1234 }], true);
    expect(screen.getByText("1.2K")).toBeInTheDocument();
    expect(screen.getByText("Day 30 on 11/19")).toBeInTheDocument();
  });

  // A video first read after its day 30 has no day-30 count; the API says
  // so with day30Unknown, and the cell must say so too, never print a number.
  it("says why a day-30 count is unknown, with the first read's date", () => {
    table([
      {
        ...base,
        id: "late",
        day30: null,
        day30Unknown: { reason: "first_read_after_day_30", firstReadAt: "2026-10-12T04:00:00Z" },
      },
      {
        ...base,
        id: "none",
        day30: null,
        day30Unknown: { reason: "no_reading", firstReadAt: null },
      },
    ]);
    expect(screen.getByText("Tracked after day 30")).toBeInTheDocument();
    expect(screen.getByText("No reading")).toBeInTheDocument();
    expect(screen.queryByText("830K")).toBeNull();
    expect(
      day30UnknownTip(
        { reason: "first_read_after_day_30", firstReadAt: "2026-10-12T04:00:00Z" },
        "2026-10-07",
      ),
    ).toBe("Unknown: tracking began after day 30 (10/07/2026). First read 10/12/2026.");
    expect(day30UnknownTip({ reason: "no_reading", firstReadAt: null }, null)).toBe(
      "Unknown: no reading at day 30.",
    );
  });

  it("counts the videos the day-30 lens left out, by reason", () => {
    const c = countDay30Unknown([
      { reason: "first_read_after_day_30" },
      { reason: "first_read_after_day_30" },
      { reason: "no_reading" },
    ])!;
    expect(c).toEqual({ total: 3, late: 2, none: 1 });
    expect(day30LeftOutText(c)).toBe(
      "3 videos are left out: 2 first tracked after their day 30 and 1 with no reading.",
    );
    expect(day30LeftOutText({ total: 2400, late: 2400, none: 0 })).toBe(
      "2,400 videos are left out because tracking began after their day 30.",
    );
    expect(day30LeftOutText({ total: 1, late: 0, none: 1 })).toBe(
      "1 video is left out because nothing was read at their day 30.",
    );
    expect(countDay30Unknown(undefined)).toBeNull();
  });

  it("shows lifetime views otherwise", () => {
    table([base]);
    expect(screen.getByText("800K")).toBeInTheDocument();
  });

  it("pills ER from 12% and views with Viral Performance from 11x", () => {
    table([
      { ...base, id: "a", engagementRate: 12.01, outlierMultiplier: 11.58 },
      { ...base, id: "b", engagementRate: 11.9, outlierMultiplier: 10.86 },
    ]);
    const a = document.querySelector('[data-row-id="a"]')!;
    const b = document.querySelector('[data-row-id="b"]')!;
    expect(a.querySelectorAll('[data-pill="blue"]')).toHaveLength(1);
    expect(a.querySelectorAll('[data-pill="purple"]')).toHaveLength(2);
    expect(b.querySelectorAll("[data-pill]")).toHaveLength(0);
  });

  it("keeps the checkbox inside the pinned Account Name cell", () => {
    table([base]);
    const cell = screen.getByText("limacreator").closest("td")!;
    expect(cell.querySelector('[role="checkbox"]')).not.toBeNull();
    expect(cell.style.position).toBe("sticky");
  });

  it("opens an inline account search from the Account Name header", () => {
    const onQuery = vi.fn();
    table([base], false, onQuery);
    fireEvent.click(screen.getByRole("button", { name: "Search accounts" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search accounts" }), {
      target: { value: "lima" },
    });
    expect(onQuery).toHaveBeenLastCalledWith("lima");
    fireEvent.click(screen.getByRole("button", { name: "Close account search" }));
    expect(onQuery).toHaveBeenLastCalledWith("");
    expect(screen.getByText("Account Name")).toBeInTheDocument();
  });
});
