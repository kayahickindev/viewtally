// After Track, the new rows could sit at about index 15 to 20
// among today's rows, below the fold, and a link with no upload time yet sorts
// last. For the minute after a Track they come first, tinted.

import "./dom-shims";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "../data-table/DataTable";
import { pinFirst } from "../videos/AllVideos";

type R = { id: string };
const page = Array.from({ length: 20 }, (_, i) => ({ id: `row-${i}` }));

describe("just-tracked rows", () => {
  it("come first in Track order, once, ahead of the page's own order", () => {
    const fresh = [{ id: "row-17" }, { id: "new-no-upload-time" }];
    const rows = pinFirst(fresh, page);
    expect(rows.slice(0, 3).map((r) => r.id)).toEqual(["row-17", "new-no-upload-time", "row-0"]);
    expect(rows.filter((r) => r.id === "row-17")).toHaveLength(1);
    expect(rows).toHaveLength(21);
  });

  it("are tinted in the table, and the open row keeps its own tint", () => {
    const cols: ColumnDef<R, unknown>[] = [{ id: "id", cell: ({ row }) => row.original.id }];
    const { container } = render(
      <DataTable
        columns={cols}
        data={pinFirst([{ id: "row-17" }, { id: "row-3" }], page)}
        getRowId={(r) => r.id}
        highlightRowIds={new Set(["row-17", "row-3"])}
        activeRowId="row-3"
        onRowClick={() => {}}
      />,
    );
    const tinted = [...container.querySelectorAll("tr[data-highlight]")].map((tr) =>
      tr.getAttribute("data-row-id"),
    );
    expect(tinted).toEqual(["row-17"]);
    const first = container.querySelector('tr[data-row-id="row-17"] td')!;
    expect(first.className).toContain("bg-purple-50");
  });
});
