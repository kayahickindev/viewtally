import "./dom-shims";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ledgerCsv } from "@/lib/tracking/payouts/csv";
import type {
  CreatorRow,
  CreatorsOverview,
  MonthSummary,
  Program,
} from "@/lib/tracking/payouts/types";
import { CreatorsTable } from "../creators/CreatorsTable";
import { MonthList, ProgramCard } from "../creators/ProgramPanel";

const line = (id: string, views: number | null, cents: number, over = {}) => ({
  videoId: id,
  platform: "instagram",
  handle: "lima.creator",
  caption: `Caption ${id}, with "quotes"`,
  url: `https://www.instagram.com/reel/${id}`,
  uploadDay: "2026-08-02",
  windowEnd: "2026-09-01",
  windowOpen: false,
  views,
  method: "snapshot",
  source: "imported",
  capturedAt: "2026-09-01T23:59:59Z",
  unconfirmed: false,
  milestone: cents ? { views: 50_000, cents } : null,
  milestoneCents: cents,
  eligible: true,
  ...over,
});

const row = (name: string, over: Partial<CreatorRow> = {}): CreatorRow => ({
  creator: {
    id: name,
    name,
    groupId: "g1",
    offboardedAt: null,
    accounts: [
      { id: `${name}-ig`, platform: "instagram", handle: name },
      { id: `${name}-tt`, platform: "tiktok", handle: name },
    ],
  },
  active: true,
  posts: 2,
  earningPosts: 1,
  views: 108_776,
  bonusCents: 2000,
  openWindows: 0,
  unconfirmed: 0,
  lines: [line("CReel100014", 98_891, 2000), line("CReel100015", 9_885, 0)],
  ...over,
});

const PROGRAM: Program = {
  id: "g1",
  name: "Northwind Creators",
  currency: "USD",
  postedOnOrAfter: "2026-08-01",
  bonusWindowDays: 30,
  milestones: [
    [10_000, 10],
    [50_000, 20],
    [100_000, 60],
    [250_000, 175],
    [500_000, 325],
    [1_000_000, 700],
    [2_000_000, 1200],
    [3_000_000, 1400],
    [4_000_000, 1600],
  ].map(([views, dollars]) => ({ views, cents: dollars * 100 })),
};

const month = (over: Partial<MonthSummary>): MonthSummary => ({
  month: "2026-08",
  start: "2026-08-01",
  end: "2026-08-31",
  name: "August 2026",
  range: "Aug 1 - Aug 31",
  paysOn: "2026-10-01",
  week: "2026-W32",
  current: false,
  bonusCents: 242_500,
  posts: 681,
  earningPosts: 96,
  openWindows: 0,
  lastWindowEnd: "2026-09-30",
  unconfirmed: 0,
  ...over,
});

const wrap = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>);

describe("ProgramCard", () => {
  it("shows the one program read-only: the 9 tiers, the 30-day window, never stacked", () => {
    wrap(<ProgramCard program={PROGRAM} />);
    const card = screen.getByTestId("program-card");
    expect(card).toHaveTextContent("Northwind Creators");
    expect(card).toHaveTextContent("within 30 days of posting");
    expect(card).toHaveTextContent("never stacked");
    expect(card).toHaveTextContent("posted on or after 08/01/2026");
    expect(within(card).getAllByTestId("tier")).toHaveLength(9);
    expect(card).toHaveTextContent("10K views$10.00");
    expect(card).toHaveTextContent("4M views$1,600.00");
    expect(within(card).queryByRole("button")).toBeNull();
    expect(within(card).queryByRole("textbox")).toBeNull();
  });
});

describe("MonthList", () => {
  it("lists calendar months with their bonus, posts and when they pay", () => {
    wrap(
      <MonthList
        selected="2026-10"
        months={[
          month({
            month: "2026-10",
            name: "October 2026",
            range: "Oct 1 - Oct 31",
            current: true,
            bonusCents: 218_000,
            openWindows: 615,
            lastWindowEnd: "2026-11-30",
            paysOn: "2026-12-01",
          }),
          month({
            month: "2026-09",
            name: "September 2026",
            range: "Sep 1 - Sep 30",
            unconfirmed: 2,
            bonusCents: 284_000,
            paysOn: "2026-11-01",
          }),
          month({}),
        ]}
      />,
    );
    const items = screen.getAllByTestId("month-item");
    expect(items[0]).toHaveTextContent("October 2026");
    expect(items[0]).toHaveTextContent("$2,180.00");
    expect(items[0]).toHaveTextContent("615 windows open until 11/30/2026");
    expect(items[0]).toHaveAttribute("data-selected", "true");
    expect(items[1]).toHaveTextContent("2 unconfirmed");
    expect(items[2]).toHaveTextContent("$2,425.00");
    expect(items[2]).toHaveTextContent("681 posts · 96 earning");
    expect(items[2]).toHaveTextContent("Pays 10/01/2026");
  });

  // Calendar months, not week-aligned ranges like "Sep 7 - Oct 4".
  it("names each card's calendar month, the 1st to the last day, and marks the current one", () => {
    wrap(
      <MonthList
        selected="2026-10"
        months={[
          month({ month: "2026-10", name: "October 2026", range: "Oct 1 - Oct 31", current: true }),
          month({ month: "2026-09", name: "September 2026", range: "Sep 1 - Sep 30" }),
        ]}
      />,
    );
    const ranges = screen.getAllByTestId("month-range").map((r) => r.textContent);
    expect(ranges).toEqual(["Oct 1 - Oct 31 · Current month", "Sep 1 - Sep 30"]);
  });
});

describe("CreatorsTable", () => {
  it("shows each creator's posts, day-30 views and bonus, and flags off-boarded creators", () => {
    wrap(
      <CreatorsTable
        rows={[row("Lima"), row("Hotel", { active: false, bonusCents: 0, earningPosts: 0 })]}
        monthLabel="August 2026"
        onEdit={vi.fn()}
      />,
    );
    const [lima, hotel] = screen.getAllByTestId("creator-row");
    expect(lima).toHaveTextContent("Lima");
    expect(lima).toHaveTextContent("2 accounts");
    expect(lima).toHaveTextContent("108,776");
    expect(lima).toHaveTextContent("$20.00");
    expect(lima).not.toHaveTextContent("Off-boarded");
    expect(hotel).toHaveTextContent("Off-boarded");
    // The numbers sit on the name's line, centred in the row, not at its top.
    expect(lima.className).toContain("align-middle");
    expect(lima.className).not.toContain("align-top");
  });

  it("opens the per-video ledger from the bonus cell", () => {
    wrap(<CreatorsTable rows={[row("Lima")]} monthLabel="August 2026" onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Milestone breakdown for Lima" }));
    const pop = screen.getByTestId("milestone-breakdown");
    expect(pop).toHaveTextContent("Lima · August 2026");
    expect(pop).toHaveTextContent("2 videos · 1 reached a milestone · $20.00");
    expect(pop).toHaveTextContent("98,891 views");
    expect(pop).toHaveTextContent("50K milestone");
    expect(pop).toHaveTextContent("No milestone");
  });

  it("says plainly when a closed window's count is not confirmed", () => {
    const r = row("Lima", { unconfirmed: 1 });
    r.lines[0] = {
      ...r.lines[0],
      unconfirmed: true,
      method: "carried",
      capturedAt: "2026-10-28T23:00:00Z",
    };
    wrap(<CreatorsTable rows={[r]} monthLabel="September 2026" onEdit={vi.fn()} />);
    expect(screen.getByTestId("creator-row")).toHaveTextContent("1 unconfirmed");
    fireEvent.click(screen.getByRole("button", { name: "Milestone breakdown for Lima" }));
    expect(screen.getByTestId("milestone-breakdown")).toHaveTextContent(
      "day 30 not confirmed: last read 10/28/2026",
    );
  });

  it("edits a creator from the pencil", () => {
    const onEdit = vi.fn();
    wrap(<CreatorsTable rows={[row("Mike")]} monthLabel="" onEdit={onEdit} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit creator Mike" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

describe("the month's ledger CSV", () => {
  const view = {
    selected: month({}),
    rows: [row("Lima"), row("Hotel", { bonusCents: 0, lines: [line("x", 100, 0)] })],
  } as unknown as CreatorsOverview;

  it("has the ledger columns and one row per earning post", () => {
    const lines = ledgerCsv(view).trim().split("\n");
    expect(lines[0]).toBe(
      "creator,platform,posted,views_day30,bonus,title,link,reading_method,unconfirmed,window_open",
    );
    expect(lines.slice(1)).toEqual([
      'Lima,instagram,2026-08-02,98891,20.00,"Caption CReel100014, with ""quotes""",https://www.instagram.com/reel/CReel100014,snapshot,no,no',
    ]);
  });
});
