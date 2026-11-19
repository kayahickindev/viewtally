import "./dom-shims";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EmptyState, EMPTY_COPY } from "../EmptyState";
import { KpiTile } from "../KpiTile";
import { PlatformToggles } from "../PlatformToggles";
import { PostingActivity, postingSummary } from "../PostingActivity";
import { COLLECTION_STEPS, Stepper } from "../Stepper";
import { VideoCard } from "../VideoCard";
import { postingActivity } from "@/lib/tracking/metrics";

const wrap = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>);

describe("EmptyState", () => {
  it("offers Reset Filters OR + Track when filters hide everything", () => {
    const onReset = vi.fn();
    const onTrack = vi.fn();
    render(<EmptyState variant="filters" onReset={onReset} onTrack={onTrack} />);
    expect(screen.getByText("Nothing matches.")).toBeInTheDocument();
    expect(screen.getByText(EMPTY_COPY.filters.description)).toBeInTheDocument();
    expect(screen.getByText("OR")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset Filters" }));
    fireEvent.click(screen.getByRole("button", { name: "Track" }));
    expect(onReset).toHaveBeenCalledOnce();
    expect(onTrack).toHaveBeenCalledOnce();
  });

  it("shows the get-started copy with only + Track", () => {
    render(<EmptyState variant="none" onTrack={() => {}} />);
    expect(screen.getByText(EMPTY_COPY.none.description)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset Filters" })).toBeNull();
  });

  it("shows the error state with Retry and never the get-started copy", () => {
    const onRetry = vi.fn();
    render(<EmptyState variant="error" onRetry={onRetry} onTrack={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load videos");
    expect(screen.queryByText(EMPTY_COPY.none.description)).toBeNull();
    expect(screen.queryByRole("button", { name: "Track" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("KpiTile", () => {
  it("shows the compact value, the range label and the full number on hover", () => {
    render(<KpiTile title="Views" rangeLabel="Last 7 Days" value={3_416_902} />);
    expect(screen.getByText("3.4M")).toHaveAttribute("title", "3,416,902");
    expect(screen.getByText("Last 7 Days")).toBeInTheDocument();
  });

  it("marks the selected card and selects on click", () => {
    const onSelect = vi.fn();
    render(<KpiTile title="Likes" value={187_241} selected onSelect={onSelect} />);
    const card = screen.getByRole("button", { name: /Likes/ });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(card.className).toContain("border-primary");
    fireEvent.click(card);
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("reads '-' when the range is cleared", () => {
    render(<KpiTile title="Views" value={null} />);
    expect(screen.getByText("-")).toBeInTheDocument();
  });
});

describe("PlatformToggles", () => {
  it("lists six platforms in a fixed order and toggles several on", () => {
    const onChange = vi.fn();
    wrap(<PlatformToggles value={["instagram"]} onChange={onChange} />);
    const group = screen.getByRole("group", { name: "Filter by Platform" });
    const labels = within(group)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["TikTok", "Instagram", "YouTube", "Facebook", "Snapchat", "X"]);
    expect(screen.getByRole("button", { name: "Instagram" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "TikTok" }));
    expect(onChange).toHaveBeenCalledWith(["tiktok", "instagram"]);
  });
});

describe("PostingActivity", () => {
  // Last week is Mon Oct 19 to Sun Oct 25 when today is Wed Oct 28.
  const uploads = ["2026-10-19", "2026-10-20", "2026-10-20", "2026-10-25", "2026-10-26"];
  const p = postingActivity(uploads, "2026-10-19", "2026-10-25");

  it("draws one bar per day with the day tooltip label and the week summary", () => {
    wrap(<PostingActivity cells={p.cells} total={p.total} perDay={p.perDay} />);
    expect(screen.getAllByRole("img")).toHaveLength(7);
    expect(screen.getByLabelText("Tuesday, 10/20/2026 · 2 posts")).toBeInTheDocument();
    expect(screen.getByLabelText("Monday, 10/19/2026 · 1 post")).toBeInTheDocument();
    expect(screen.getByLabelText("4 in week · 0.6/day")).toBeInTheDocument();
    // The side label: "4 in week" over "0.6 /day".
    expect(screen.getByTestId("posting-activity").textContent).toMatch(/4 in week 0\.6 \/day$/);
    expect(screen.getByText("M")).toBeInTheDocument();
  });

  it("an empty week reads 'No posts last week' over grey stubs, with 0 in week beside them", () => {
    const empty = postingActivity([], "2026-10-19", "2026-10-25");
    wrap(<PostingActivity cells={empty.cells} total={0} perDay={0} />);
    expect(screen.getByText("No posts last week")).toBeInTheDocument();
    expect(screen.getByTestId("posting-activity").textContent).toMatch(/0 in week 0\.0 \/day$/);
  });

  it("says 'No posts last week' for an empty week and uses days for a range", () => {
    expect(postingSummary(0, 0, 7)).toBe("No posts last week");
    expect(postingSummary(13, 13 / 7, 7)).toBe("13 in week · 1.9/day");
    expect(postingSummary(54, 2, 27)).toBe("54 in 27d · 2.0/day");
  });
});

describe("Stepper", () => {
  it("marks the active step and checks the done ones", () => {
    render(<Stepper steps={COLLECTION_STEPS} current={1} />);
    const items = screen.getAllByRole("listitem");
    expect(items.map((i) => i.dataset.state)).toEqual(["done", "active", "todo"]);
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Set Hashtags")).toBeInTheDocument();
  });
});

describe("VideoCard", () => {
  it("shows posted time, account, views, two-decimal ER and the viral text", () => {
    const onOpen = vi.fn();
    render(
      <VideoCard
        now={new Date("2026-10-28T20:00:00Z")}
        onOpen={onOpen}
        video={{
          id: "v1",
          platform: "instagram",
          username: "lima.creator",
          caption: "Develop an unstoppable alter ego",
          views: 36_140,
          engagementRate: 5.2912,
          outlierMultiplier: 0.31,
          postedAt: "2026-10-28T02:00:00Z",
        }}
      />,
    );
    expect(screen.getByText("Posted 18 hours ago")).toBeInTheDocument();
    expect(screen.getByText("lima.creator")).toBeInTheDocument();
    expect(screen.getByText("36.1K")).toBeInTheDocument();
    expect(screen.getByText("5.29%")).toBeInTheDocument();
    expect(screen.getByText("Below the usual views")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("video-card"));
    expect(onOpen).toHaveBeenCalledWith("v1");
  });
});
