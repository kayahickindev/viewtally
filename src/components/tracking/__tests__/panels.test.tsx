import "./dom-shims";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ColumnPicker, VIDEO_COLUMN_GROUPS, VIDEO_DEFAULT_COLUMNS } from "../ColumnPicker";
import {
  DateRangeFilter,
  dayToLocalDate,
  localDateToDay,
  ACCOUNTS_UPLOADED_TITLE,
  CALENDAR_TITLE,
  UTC_NOTE,
} from "../DateRangeFilter";
import {
  activeFilterCount,
  EMPTY_FILTERS,
  FilterBuilder,
  matchesMetricFilters,
  VIDEO_FILTER_METRICS,
  VIDEO_ISSUES,
  ACCOUNT_FILTER_METRICS,
  ACCOUNT_ISSUES,
} from "../FilterBuilder";
import { MultiSelectFilter, multiSelectLabel } from "../MultiSelectFilter";
import { SortBuilder, VIDEO_SORT_COLUMNS } from "../SortBuilder";

const wrap = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>);

const ACCOUNTS = [
  { value: "a1", label: "lima.creator (instagram)" },
  { value: "a2", label: "lima.creator (tiktok)" },
  { value: "a3", label: "charlie_creator (instagram)", hint: "[18 videos]" },
];

describe("MultiSelectFilter", () => {
  it("labels the trigger by selection", () => {
    expect(multiSelectLabel(ACCOUNTS, [], "All Accounts")).toBe("All Accounts");
    expect(multiSelectLabel(ACCOUNTS, ["a2"], "All Accounts")).toBe("lima.creator (tiktok)");
    expect(multiSelectLabel(ACCOUNTS, ["a1", "a3"], "All Accounts")).toBe("2 selected");
    expect(multiSelectLabel(ACCOUNTS, ["a1", "a3"], "All Accounts", true)).toBe("2/3 accounts");
  });

  it("opens an all-means-empty filter with every box ticked and applies all back as empty", () => {
    const onChange = vi.fn();
    render(
      <MultiSelectFilter
        placeholder="All Accounts"
        options={ACCOUNTS}
        value={[]}
        onChange={onChange}
        emptyMeansAll
        compact
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "All Accounts" }));
    expect(screen.getByRole("button", { name: "Clear 3 selected" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    // Unticking one account ("25/26 accounts") applies the rest.
    fireEvent.click(screen.getByRole("button", { name: "All Accounts" }));
    fireEvent.click(screen.getByText("lima.creator (tiktok)"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith(["a1", "a3"]);
  });

  it("drafts picks until Apply, with Select All and Clear n selected", () => {
    const onChange = vi.fn();
    render(
      <MultiSelectFilter
        placeholder="All Accounts"
        options={ACCOUNTS}
        value={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "All Accounts" }));
    fireEvent.click(screen.getByText("Select All"));
    expect(screen.getByRole("button", { name: "Clear 3 selected" })).toBeEnabled();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Clear 3 selected" }));
    fireEvent.click(screen.getByText("charlie_creator (instagram)"));
    expect(screen.getByText("[18 videos]")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledWith(["a3"]);
  });

  it("clears back to all with the chip's ×", () => {
    const onChange = vi.fn();
    render(
      <MultiSelectFilter
        placeholder="All Accounts"
        options={ACCOUNTS}
        value={["a1"]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear All Accounts" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("applies each click at once without confirm", () => {
    const onChange = vi.fn();
    render(
      <MultiSelectFilter
        placeholder="Select Collections"
        options={[{ value: "c1", label: "Lima" }]}
        value={[]}
        onChange={onChange}
        confirm={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Select Collections" }));
    fireEvent.click(screen.getByText("Lima"));
    expect(onChange).toHaveBeenCalledWith(["c1"]);
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  });
});

describe("DateRangeFilter", () => {
  const TODAY = "2026-10-28";

  it("round-trips days through the calendar's local dates", () => {
    expect(localDateToDay(dayToLocalDate("2026-10-22"))).toBe("2026-10-22");
    expect(localDateToDay(dayToLocalDate("2026-03-08"))).toBe("2026-03-08");
  });

  it("shows the range, clears it to the placeholders", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <DateRangeFilter
        value={{ from: "2026-10-22", to: TODAY }}
        onChange={onChange}
        today={TODAY}
      />,
    );
    expect(screen.getByText("10/22/2026 - 10/28/2026")).toBeInTheDocument();
    expect(screen.getByText("Last 7 days")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear date range" }));
    expect(onChange).toHaveBeenCalledWith(null, null);
    rerender(<DateRangeFilter value={null} onChange={onChange} today={TODAY} />);
    expect(screen.getByText("Date Range")).toBeInTheDocument();
    expect(screen.getByText("Select relative range")).toBeInTheDocument();
    // The select grows with its text instead of cutting the placeholder short.
    const select = screen.getByRole("combobox", { name: "Relative range" });
    expect(select.className).toContain("w-auto");
    expect(select.className).not.toMatch(/(^|\s)w-\[108px\]/);
  });

  it("opens the calendar with its title, Reset and Apply", () => {
    render(
      <DateRangeFilter
        value={{ from: "2026-10-22", to: TODAY }}
        onChange={() => {}}
        today={TODAY}
      />,
    );
    fireEvent.click(screen.getByText("10/22/2026 - 10/28/2026"));
    expect(screen.getByText(CALENDAR_TITLE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(screen.queryByText("Quick Presets")).toBeNull();
  });

  it("says once, quietly, that days run in UTC", () => {
    for (const variant of ["overview", "lens"] as const) {
      const { unmount } = render(
        <DateRangeFilter
          value={{ from: "2026-10-22", to: TODAY }}
          onChange={() => {}}
          today={TODAY}
          variant={variant}
          onUploadedOnlyChange={variant === "overview" ? () => {} : undefined}
        />,
      );
      expect(screen.queryByText(UTC_NOTE)).toBeNull();
      fireEvent.click(screen.getByText("10/22/2026 - 10/28/2026"));
      expect(screen.getAllByText(UTC_NOTE)).toHaveLength(1);
      unmount();
    }
  });

  it("marks the org's today, not the browser's, in the calendar", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 29, 23, 0)); // the browser is still on 10/29
    render(<DateRangeFilter value={null} onChange={() => {}} today="2026-10-30" />);
    fireEvent.click(screen.getByText("Date Range"));
    const marked = document.querySelector("[data-today]");
    vi.useRealTimers();
    expect(marked?.textContent).toBe("30");
  });

  it("Overview: the calendar's upload switch applies with the range", () => {
    const onChange = vi.fn();
    const onOnly = vi.fn();
    render(
      <DateRangeFilter
        value={{ from: "2026-10-22", to: TODAY }}
        onChange={onChange}
        today={TODAY}
        uploadedOnly={false}
        onUploadedOnlyChange={onOnly}
      />,
    );
    fireEvent.click(screen.getByText("10/22/2026 - 10/28/2026"));
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: CALENDAR_TITLE }));
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(onOnly).toHaveBeenCalledWith(true);
    expect(onChange).toHaveBeenCalledWith({ from: "2026-10-22", to: TODAY }, "last7");
  });

  it("lens: All Time writes today minus two years; the calendar adds Quick Presets and Save as Default", () => {
    const onChange = vi.fn();
    const onSave = vi.fn();
    render(
      <DateRangeFilter
        variant="lens"
        value={null}
        onChange={onChange}
        onSaveDefault={onSave}
        today={TODAY}
      />,
    );
    const allTime = screen.getByRole("button", { name: "All Time" });
    expect(allTime).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(allTime);
    expect(onChange).toHaveBeenCalledWith({ from: "2024-10-28", to: TODAY }, "allTime");
    fireEvent.click(screen.getByRole("button", { name: /Select Date Range/ }));
    expect(screen.getByText("Quick Presets")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Last 30 days" }));
    fireEvent.click(screen.getByRole("button", { name: "Save as Default" }));
    expect(onSave).toHaveBeenCalledWith({ from: "2026-09-28", to: TODAY });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-09-28", to: TODAY }, "last30");
  });

  it("lens on All Accounts: the uploaded-in-range switch goes to onChange with the range", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <DateRangeFilter
        variant="lens"
        value={{ from: "2026-10-01", to: TODAY }}
        onChange={onChange}
        today={TODAY}
        uploadedOnly={false}
      />,
    );
    fireEvent.click(screen.getByText("10/01/2026 - 10/28/2026"));
    const on = screen.getByRole("switch", { name: ACCOUNTS_UPLOADED_TITLE });
    expect(on).toHaveAttribute("aria-checked", "false");
    // It sits above Quick Presets.
    expect(
      on.compareDocumentPosition(screen.getByText("Quick Presets")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(on);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith(
      { from: "2026-10-01", to: TODAY },
      "monthToDate",
      true,
    );
    // It opens as the URL holds it, and switching it off applies false.
    rerender(
      <DateRangeFilter
        variant="lens"
        value={{ from: "2026-10-01", to: TODAY }}
        onChange={onChange}
        today={TODAY}
        uploadedOnly
      />,
    );
    fireEvent.click(screen.getByText("10/01/2026 - 10/28/2026"));
    const again = screen.getByRole("switch", { name: ACCOUNTS_UPLOADED_TITLE });
    expect(again).toHaveAttribute("aria-checked", "true");
    fireEvent.click(again);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith(
      { from: "2026-10-01", to: TODAY },
      "monthToDate",
      false,
    );
  });

  it("lens without uploadedOnly (All Videos) has no switch", () => {
    render(
      <DateRangeFilter
        variant="lens"
        value={{ from: "2026-10-01", to: TODAY }}
        onChange={() => {}}
        today={TODAY}
      />,
    );
    fireEvent.click(screen.getByText("10/01/2026 - 10/28/2026"));
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("ColumnPicker", () => {
  it("groups the catalog with the expected counts", () => {
    wrap(
      <ColumnPicker
        groups={VIDEO_COLUMN_GROUPS}
        value={VIDEO_DEFAULT_COLUMNS}
        defaults={VIDEO_DEFAULT_COLUMNS}
        onApply={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add Columns" }));
    const counts = Object.fromEntries(
      VIDEO_COLUMN_GROUPS.map((g) => [
        g.name,
        within(screen.getByRole("group", { name: g.name })).getAllByRole("checkbox").length,
      ]),
    );
    expect(counts).toEqual({
      Video: 4,
      Virality: 1,
      // Five view columns plus Views at Day 30, where unknown day-30 counts show.
      Views: 6,
      Engagement: 6,
      Metadata: 7,
      Grouping: 1,
    });
    expect(screen.getByRole("button", { name: /Add Custom Column/ })).toBeDisabled();
  });

  it("applies All, Reset and single picks in catalog order", () => {
    const onApply = vi.fn();
    wrap(
      <ColumnPicker
        groups={VIDEO_COLUMN_GROUPS}
        value={["views"]}
        defaults={VIDEO_DEFAULT_COLUMNS}
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add Columns" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "View Growth (7d)" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Account Name" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes" }));
    expect(onApply).toHaveBeenLastCalledWith(["account", "views", "increase7d"]);
    fireEvent.click(screen.getByRole("button", { name: "Add Columns" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes" }));
    expect([...onApply.mock.lastCall![0]].sort()).toEqual([...VIDEO_DEFAULT_COLUMNS].sort());
    fireEvent.click(screen.getByRole("button", { name: "Add Columns" }));
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes" }));
    expect(onApply.mock.lastCall![0]).toHaveLength(25);
  });
});

describe("SortBuilder", () => {
  const DEFAULT = [{ id: "uploadDay", desc: true }];

  it("counts levels on the trigger and edits a draft", () => {
    const onApply = vi.fn();
    render(
      <SortBuilder
        columns={VIDEO_SORT_COLUMNS}
        value={DEFAULT}
        defaults={DEFAULT}
        onApply={onApply}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sort (1)" }));
    expect(screen.getByText("Multi-level Sorting")).toBeInTheDocument();
    expect(screen.getByText("Sort by multiple columns in priority order")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Level" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add level" }));
    expect(screen.getByText("Sort Level 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply sorting" }));
    // The new level takes the first column not already used.
    expect(onApply).toHaveBeenCalledWith([
      { id: "uploadDay", desc: true },
      { id: "account", desc: true },
    ]);
  });

  it("Cancel drops the draft; Reset all restores the default", () => {
    const onApply = vi.fn();
    const two = [...DEFAULT, { id: "views", desc: false }];
    render(
      <SortBuilder columns={VIDEO_SORT_COLUMNS} value={two} defaults={DEFAULT} onApply={onApply} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sort (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Level" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sort (2)" }));
    expect(screen.getByText("Sort Level 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply sorting" }));
    expect(onApply).toHaveBeenCalledWith(DEFAULT);
  });
});

describe("FilterBuilder", () => {
  it("matches metric rules and ignores incomplete ones", () => {
    const get = (m: string) => ({ Views: 36_140, Likes: 1_820 })[m as "Views"] ?? null;
    expect(matchesMetricFilters([{ metric: "Views", op: ">", value: 36_000 }], get)).toBe(true);
    expect(matchesMetricFilters([{ metric: "Views", op: "<=", value: 36_000 }], get)).toBe(false);
    expect(matchesMetricFilters([{ metric: "Likes", op: "=", value: 1_820 }], get)).toBe(true);
    expect(matchesMetricFilters([{ metric: "Views", op: "=", value: null }], get)).toBe(true);
    expect(matchesMetricFilters([{ metric: "Saves", op: ">=", value: 0 }], get)).toBe(false);
  });

  it("holds Apply until the rule has a number, then applies", () => {
    const onChange = vi.fn();
    render(
      <FilterBuilder
        value={EMPTY_FILTERS}
        onChange={onChange}
        metrics={VIDEO_FILTER_METRICS}
        display
        individual
        tiktokShop
        issues={VIDEO_ISSUES}
        onExport={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Advanced/ }));
    expect(screen.getByText("Advanced Filters")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Filter" }));
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Rule 1 number" }), {
      target: { value: "1000" },
    });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(onChange).toHaveBeenCalledWith({
      ...EMPTY_FILTERS,
      metrics: [{ metric: "Views", op: "=", value: 1000 }],
    });
    for (const text of [
      "Only show individually tracked videos and posts",
      "Only show Tiktok Shop videos",
      "Not safe (NSFW)",
      "Export Video Data",
    ])
      expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("applies display and issues at once", () => {
    const onChange = vi.fn();
    render(
      <FilterBuilder
        value={EMPTY_FILTERS}
        onChange={onChange}
        metrics={VIDEO_FILTER_METRICS}
        display
        issues={VIDEO_ISSUES}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Advanced/ }));
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_FILTERS, display: "grid" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Removed" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_FILTERS, issues: ["removed"] });
  });

  it("shows the accounts sections and counts active filters", () => {
    render(
      <FilterBuilder
        value={{ ...EMPTY_FILTERS, hideIfNoPostsIn: 30, issues: ["empty"] }}
        onChange={() => {}}
        metrics={ACCOUNT_FILTER_METRICS}
        issues={ACCOUNT_ISSUES}
        hideIfNoPosts
        onExport={() => {}}
        exportLabel="Export Account Data"
      />,
    );
    expect(screen.getByRole("button", { name: /Advanced/ })).toHaveTextContent("2");
    fireEvent.click(screen.getByRole("button", { name: /Advanced/ }));
    expect(
      screen.getByText(
        "Hides accounts with no posts in the selected period, including accounts that never posted.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("No longer exists")).toBeInTheDocument();
    expect(screen.getByText("Export Account Data")).toBeInTheDocument();
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
  });
});
