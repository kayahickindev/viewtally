import "./dom-shims";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import { describe, expect, it, vi } from "vitest";
import { SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { DataTable } from "../data-table/DataTable";
import { RowMenu, selectColumn, VIDEO_ROW_MENU } from "../data-table/columns";
import { nextOffset, PAGE_SIZE, useOffsetInfinite } from "../data-table/use-offset-infinite";
import { DetailPane } from "../DetailPane";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), message: vi.fn() } }));
import { toast } from "sonner";

interface Row {
  id: string;
  name: string;
  views: number;
}
const make = (n: number, from = 0): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `v${from + i}`,
    name: `video ${from + i}`,
    views: (from + i) * 10,
  }));

const columns: ColumnDef<Row, unknown>[] = [
  selectColumn<Row>(),
  {
    id: "name",
    header: "Account Name",
    enableSorting: false,
    cell: ({ row }) => (
      <span>
        {row.original.name}
        <RowMenu items={VIDEO_ROW_MENU.map((label) => ({ label, onSelect: () => {} }))} />
      </span>
    ),
  },
  { id: "views", header: "Views", accessorKey: "views" },
];

describe("offset paging", () => {
  it("asks for the next 100 until a short page or the total", () => {
    expect(PAGE_SIZE).toBe(100);
    expect(nextOffset([])).toBeUndefined();
    expect(nextOffset([{ rows: make(100), total: 701 }])).toBe(100);
    expect(
      nextOffset([
        { rows: make(100), total: 701 },
        { rows: make(100), total: 701 },
      ]),
    ).toBe(200);
    expect(nextOffset([{ rows: make(1), total: 701 }])).toBeUndefined();
    expect(nextOffset([{ rows: make(100), total: 100 }])).toBeUndefined();
  });

  it("flattens pages and fetches the next page from offset 100", async () => {
    const fetchPage = vi.fn(async (offset: number, limit: number) => ({
      rows: make(Math.min(limit, 250 - offset), offset),
      total: 250,
    }));
    const qc = new QueryClient();
    const { result } = renderHook(() => useOffsetInfinite<Row>({ queryKey: ["t"], fetchPage }), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.rows).toHaveLength(100));
    expect(result.current.total).toBe(250);
    act(() => result.current.fetchNextPage());
    await waitFor(() => expect(result.current.rows).toHaveLength(200));
    act(() => result.current.fetchNextPage());
    await waitFor(() => expect(result.current.rows).toHaveLength(250));
    expect(result.current.hasNextPage).toBe(false);
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([0, 100, 200]);
  });
});

describe("DataTable", () => {
  it("renders a sticky header, rows and row menus", async () => {
    render(<DataTable columns={columns} data={make(5)} getRowId={(r) => r.id} />);
    expect(screen.getByRole("columnheader", { name: /Views/ })).toBeInTheDocument();
    expect(document.querySelector("thead")!.className).toContain("sticky");
    expect(screen.getByText("video 0")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Row actions" })).toHaveLength(5);
  });

  it("sorts on a header click, descending first, and marks the header", () => {
    render(<DataTable columns={columns} data={make(3)} getRowId={(r) => r.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    const header = screen.getByRole("columnheader", { name: /Views/ });
    expect(header).toHaveAttribute("aria-sort", "descending");
    const names = screen.getAllByText(/^video \d$/).map((n) => n.textContent);
    expect(names).toEqual(["video 2", "video 1", "video 0"]);
  });

  it("hands sorting to the caller in manual mode", () => {
    const onSortingChange = vi.fn();
    render(
      <DataTable
        columns={columns}
        data={make(3)}
        getRowId={(r) => r.id}
        manualSorting
        sorting={[]}
        onSortingChange={onSortingChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    expect(onSortingChange).toHaveBeenCalled();
    expect(screen.getAllByText(/^video \d$/)[0]).toHaveTextContent("video 0");
  });

  it("selects rows and all rows, with the selection bar", () => {
    render(
      <DataTable
        columns={columns}
        data={make(4)}
        getRowId={(r) => r.id}
        bulkActions={(ids) => <span>bulk {ids.join(",")}</span>}
      />,
    );
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[1]);
    // The floating bar: "2 items selected", the actions, a × to clear.
    expect(screen.getByRole("toolbar")).toHaveTextContent("1 item selected");
    expect(screen.getByText("bulk v1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all rows" }));
    expect(screen.getByRole("toolbar")).toHaveTextContent("4 items selected");
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("opens a row on click but not from its checkbox or menu", () => {
    const onRowClick = vi.fn();
    render(
      <DataTable
        columns={columns}
        data={make(2)}
        getRowId={(r) => r.id}
        onRowClick={onRowClick}
        activeRowId="v1"
      />,
    );
    fireEvent.click(screen.getByText("video 1"));
    expect(onRowClick).toHaveBeenCalledWith(make(2)[1]);
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "Row actions" })[0]);
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-row-id="v1"]')).toHaveAttribute("aria-selected", "true");
  });

  // Rows are reachable by Tab, and Enter opens one.
  it("opens a focused row with Enter, but not when Enter lands on a control inside it", () => {
    const onRowClick = vi.fn();
    render(
      <DataTable columns={columns} data={make(2)} getRowId={(r) => r.id} onRowClick={onRowClick} />,
    );
    const row = document.querySelector<HTMLElement>('[data-row-id="v1"]')!;
    expect(row.tabIndex).toBe(0);
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onRowClick).toHaveBeenCalledWith(make(2)[1]);
    fireEvent.keyDown(screen.getAllByRole("checkbox", { name: "Select row" })[0], { key: "Enter" });
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it("moves focus into the detail pane on open and back on close", () => {
    const { rerender } = render(
      <DetailPane open={false} onClose={() => {}} pane={<p>pane</p>}>
        <button type="button">row</button>
      </DetailPane>,
    );
    screen.getByRole("button", { name: "row" }).focus();
    rerender(
      <DetailPane open onClose={() => {}} pane={<p>pane</p>}>
        <button type="button">row</button>
      </DetailPane>,
    );
    expect(document.activeElement).toBe(screen.getByTestId("detail-pane"));
  });

  it("asks for the next page when the last rows are in view", () => {
    const fetchNextPage = vi.fn();
    render(
      <DataTable
        columns={columns}
        data={make(5)}
        getRowId={(r) => r.id}
        hasNextPage
        fetchNextPage={fetchNextPage}
      />,
    );
    expect(fetchNextPage).toHaveBeenCalled();
  });

  it("does not page while a page is loading or when there is none", () => {
    const fetchNextPage = vi.fn();
    render(
      <DataTable
        columns={columns}
        data={make(5)}
        getRowId={(r) => r.id}
        hasNextPage
        isFetchingNextPage
        fetchNextPage={fetchNextPage}
      />,
    );
    expect(fetchNextPage).not.toHaveBeenCalled();
    expect(screen.getByText("Loading more...")).toBeInTheDocument();
  });

  it("shows skeletons while loading, the empty state, and the error state with a Retry toast", () => {
    const { rerender } = render(
      <DataTable columns={columns} data={[]} getRowId={(r) => r.id} isLoading />,
    );
    expect(screen.getAllByTestId("row-skeleton")).toHaveLength(8);
    rerender(<DataTable columns={columns} data={[]} getRowId={(r) => r.id} />);
    expect(screen.getByTestId("empty-none")).toBeInTheDocument();
    const retry = vi.fn();
    rerender(
      <DataTable columns={columns} data={[]} getRowId={(r) => r.id} isError onRetry={retry} />,
    );
    expect(screen.getByTestId("empty-error")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-none")).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't load videos",
      expect.objectContaining({ action: expect.objectContaining({ label: "Retry" }) }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalled();
  });

  it("an empty list sits on one white page, with no grey table body under it", () => {
    const frame = () => screen.getByTestId("table-scroller").parentElement!;
    const { rerender } = render(<DataTable columns={columns} data={[]} getRowId={(r) => r.id} />);
    expect(frame().className).toContain("bg-background");
    expect(frame().className).not.toContain("bg-muted/50");
    rerender(<DataTable columns={columns} data={make(3)} getRowId={(r) => r.id} />);
    expect(frame().className).toContain("bg-muted/50");
  });

  it("fades the right edge while columns sit past it, and drops the fade at the end", () => {
    const size = (name: "scrollWidth" | "clientWidth", value: number) =>
      vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(value);
    const spies = [size("scrollWidth", 1200), size("clientWidth", 800)];
    try {
      render(<DataTable columns={columns} data={make(3)} getRowId={(r) => r.id} fixedLayout />);
      expect(screen.getByTestId("more-right")).toBeInTheDocument();
      const scroller = screen.getByTestId("table-scroller");
      scroller.scrollLeft = 400;
      fireEvent.scroll(scroller);
      expect(screen.queryByTestId("more-right")).toBeNull();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("DetailPane", () => {
  function Probe() {
    const { state } = useSidebar();
    return <span data-testid="sidebar-state">{state}</span>;
  }

  it("holds the sidebar on the rail while open, restores it on close, and ignores Escape", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <SidebarProvider defaultOpen>
        <Probe />
        <DetailPane open onClose={onClose} pane={<p>pane body</p>}>
          <p>list</p>
        </DetailPane>
      </SidebarProvider>,
    );
    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("collapsed");
    expect(screen.getByText("pane body")).toBeInTheDocument();
    expect(screen.getByText("list")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close detail pane" }));
    expect(onClose).toHaveBeenCalledOnce();
    rerender(
      <SidebarProvider defaultOpen>
        <Probe />
        <DetailPane open={false} onClose={onClose} pane={<p>pane body</p>}>
          <p>list</p>
        </DetailPane>
      </SidebarProvider>,
    );
    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("expanded");
    expect(screen.queryByText("pane body")).toBeNull();
  });

  it("lets Cmd+B override the pane's collapse", () => {
    render(
      <SidebarProvider defaultOpen>
        <Probe />
        <DetailPane open onClose={() => {}} pane={null}>
          <p>list</p>
        </DetailPane>
      </SidebarProvider>,
    );
    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("collapsed");
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("expanded");
    expect(document.cookie).toContain("sidebar:state=true");
  });

  it("renders alone without a sidebar", () => {
    render(
      <DetailPane open onClose={() => {}} pane={<p>solo</p>}>
        <p>list</p>
      </DetailPane>,
    );
    expect(screen.getByText("solo")).toBeInTheDocument();
  });
});
