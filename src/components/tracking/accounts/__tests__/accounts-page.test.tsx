import "../../__tests__/dom-shims";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMPTY_FILTERS } from "@/components/tracking/FilterBuilder";
import { ACCOUNT_SORT_COLUMNS } from "@/components/tracking/SortBuilder";
import { accountsCsv, filterAccounts } from "@/lib/tracking/accounts-view";
import { createTrackingApi } from "@/lib/tracking/api/engine";
import { memorySource, type Reading } from "@/lib/tracking/api/memory-source";
import type { AccountMeta, AccountRow, Platform, VideoMeta } from "@/lib/tracking/api/types";
import { DataTable } from "../../data-table/DataTable";
import {
  ACCOUNT_COLUMN_GROUPS,
  ACCOUNT_DEFAULT_COLUMNS,
  ACCOUNT_DEFAULT_SORT,
  AccountTableContext,
  accountColumns,
  accountVisibility,
  partialTrackingNote,
  shortRange,
} from "../account-columns";
import { chartPoints } from "../AccountDetailPane";

// A small made-up workspace: two Instagram accounts and one single video.
const TODAY = "2026-10-28";
const NOW = "2026-10-28T22:00:00Z";

const video = (
  id: string,
  accountId: string | null,
  username: string,
  uploadDay: string,
): VideoMeta => ({
  id,
  platform: "instagram",
  accountId,
  username,
  url: `https://www.instagram.com/reel/${id}`,
  caption: null,
  uploadDay,
  firstSeenAt: `${uploadDay}T12:00:00Z`,
  lastRefreshedAt: "2026-10-28T21:00:00Z",
  lengthSec: 30,
  sound: { name: null, link: null },
  trackingMode: accountId ? "account" : "single",
  flags: { removed: false, private: false, hiddenStats: false, notSafe: false },
  collectionIds: [],
});

const videos: VideoMeta[] = [
  video("v1", "acc-1", "creator_one", "2026-10-25"),
  video("v2", "acc-1", "creator_one", "2026-10-26"),
  video("v3", "acc-1", "creator_one", "2026-10-27"),
  video("v4", "acc-2", "creator_two", "2026-09-01"),
  video("v5", "acc-2", "creator_two", "2026-09-10"),
  video("v6", null, "someone_else", "2026-10-20"),
];

const accounts: AccountMeta[] = [
  ["acc-1", "creator_one", 1_000],
  ["acc-2", "creator_two", 20_000],
].map(([id, username, followers]) => ({
  id: id as string,
  platform: "instagram" as Platform,
  username: username as string,
  url: `https://www.instagram.com/${username}`,
  trackingWindow: "all",
  videosOnPlatform: null,
  followers: followers as number,
  following: 10,
  followersInRange: null,
  lastRefreshedAt: "2026-10-28T21:00:00Z",
  flags: { removed: false, private: false },
}));

// [day, views, likes, comments, shares, saves] per video.
const readings: Record<string, Reading[]> = {
  v1: [["2026-10-28", 1_000, 100, 10, null, null]],
  v2: [["2026-10-28", 2_000, 200, 20, null, null]],
  v3: [["2026-10-28", 1_500, 150, 15, null, null]],
  v4: [["2026-10-28", 40_000, 4_000, 400, null, null]],
  v5: [["2026-10-28", 10_000, 1_000, 100, null, null]],
  v6: [["2026-10-28", 500, 50, 5, null, null]],
};

const api = () =>
  createTrackingApi(memorySource({ today: TODAY, now: NOW, videos, accounts, readings }));

function renderTable(
  rows: AccountRow[],
  range: { from: string; to: string } | null = null,
  uploadedOnly = false,
) {
  const columns = accountColumns({
    range,
    uploadedOnly,
    onMenu: () => {},
    now: new Date(NOW),
  });
  return render(
    <TooltipProvider>
      <AccountTableContext.Provider value={{ search: "", onSearch: () => {} }}>
        <div style={{ height: 4000 }}>
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(r) => r.id}
            sorting={[...ACCOUNT_DEFAULT_SORT]}
            columnVisibility={accountVisibility(ACCOUNT_DEFAULT_COLUMNS)}
            rowHeight={20}
            what="accounts"
          />
        </div>
      </AccountTableContext.Provider>
    </TooltipProvider>,
  );
}

const cellsOf = (tr: HTMLElement) =>
  within(tr)
    .getAllByRole("cell")
    .map((td) => td.textContent!.replace(/\s+/g, " ").trim());

describe("All Accounts table", { timeout: 30_000 }, () => {
  it("pills an engagement rate above 12%, and not one below", async () => {
    // One video each: (120 + 30) / 1,000 is 15.0%; (90 + 10) / 1,000 is 10.0%.
    const two: VideoMeta[] = [
      video("h1", "acc-h", "high_er", "2026-10-20"),
      video("l1", "acc-l", "low_er", "2026-10-20"),
    ];
    const accs = accounts.slice(0, 2).map((a, i) => ({
      ...a,
      id: i ? "acc-l" : "acc-h",
      username: i ? "low_er" : "high_er",
    }));
    const reads: Record<string, Reading[]> = {
      h1: [["2026-10-28", 1_000, 120, 30, null, null]],
      l1: [["2026-10-28", 1_000, 90, 10, null, null]],
    };
    const rows = await createTrackingApi(
      memorySource({ today: TODAY, now: NOW, videos: two, accounts: accs, readings: reads }),
    ).accounts({}, []);
    renderTable(rows);
    const pilled = [...document.querySelectorAll("span.rounded-full")].map((e) => e.textContent);
    expect(pilled).toContain("15.0%");
    expect(pilled).not.toContain("10.0%");
    expect(document.body.textContent).toContain("10.0%");
  });

  it("each header reads as its Add Columns label", async () => {
    renderTable(await api().accounts({}, []));
    const head = screen
      .getAllByRole("columnheader")
      .map((h) => h.textContent!.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const label = new Map(
      ACCOUNT_COLUMN_GROUPS.flatMap((g) => g.columns.map((c) => [c.id, c.label] as const)),
    );
    // Posting Activity names its period in the header: "Posting Activity (Last week)".
    const expected = ACCOUNT_DEFAULT_COLUMNS.map((id) =>
      id === "posting" ? "Posting Activity (Last week)" : label.get(id),
    );
    expect(head).toEqual(expected);
    // The Sort menu uses the same names.
    for (const c of ACCOUNT_SORT_COLUMNS) expect(c.label).toBe(label.get(c.id));
  });

  it("range mode: Posts for the range and no Viral Performance Rate column", async () => {
    const range = { from: "2026-10-01", to: "2026-10-27" };
    renderTable(await api().accounts({ range }, []), range);
    const head = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(head).toContain("Posts for Oct 1 - 27");
    expect(head.join("|")).not.toMatch(/Viral Performance Rate/);
  });

  it("uploaded in range: the bare count, and dashes for an account with no upload", async () => {
    const range = { from: "2026-10-20", to: "2026-10-27" };
    const rows = await api().accounts({ range, onlyUploadedInRange: true }, []);
    const quiet = rows.find((r) => r.videosTracked === 0)!;
    const busy = rows.find((r) => r.videosTracked > 0)!;
    expect(busy.username).toBe("creator_one");
    expect(quiet.username).toBe("creator_two");
    renderTable([busy, { ...quiet, videosOnPlatform: 9 }], range, true);
    const [b, q] = screen.getAllByRole("row").filter((r) => r.hasAttribute("data-row-id"));
    // "3", not "3/ 9"; "0" and dashes for views, likes, comments, ER and average.
    expect(within(b).getByTestId("videos-tracked").textContent).toBe(String(busy.videosTracked));
    const [, , , tracked, views, likes, comments, er, , avg] = cellsOf(q);
    expect([tracked, views, likes, comments, er, avg]).toEqual(["0", "—", "—", "—", "—", "—"]);
    expect(within(q).queryByLabelText("Partly tracked")).toBeNull();
  });
});

describe("partly tracked accounts", { timeout: 30_000 }, () => {
  it("the platform's count above ours shows n / m with the warning", async () => {
    const [row] = await api().accounts({}, []);
    renderTable([{ ...row, videosOnPlatform: row.videosTracked + 1 }]);
    expect(screen.getByTestId("videos-tracked").textContent).toBe(
      `${row.videosTracked}/ ${row.videosTracked + 1}`,
    );
    expect(screen.getByLabelText("Partly tracked")).toBeTruthy();
  });

  it("the one sentence for a partly tracked account, in the row and the pane", () => {
    expect(partialTrackingNote(193, 194)).toBe(
      "Stats cover the newest 193 of 194 videos. 1 older video is not tracked.",
    );
    expect(partialTrackingNote(10, 600)).toBe(
      "Stats cover the newest 10 of 600 videos. 590 older videos are not tracked.",
    );
  });
});

describe("account list helpers", { timeout: 30_000 }, () => {
  it("collection filter keeps the accounts with videos in the collection", async () => {
    const tagged = videos.map((v, i) =>
      v.accountId === "acc-1" && i % 2 === 0 ? { ...v, collectionIds: ["c1"] } : v,
    );
    const a = createTrackingApi(
      memorySource({ today: TODAY, now: NOW, videos: tagged, accounts, readings }),
    );
    const rows = await a.accounts({ collectionIds: ["c1"] }, []);
    expect(rows.map((r) => r.id)).toEqual(["acc-1"]);
    expect(rows[0].videosTracked).toBe(tagged.filter((v) => v.collectionIds.includes("c1")).length);
  });

  it("search, issues and Hide if no posts in", async () => {
    const rows = await api().accounts({}, []);
    expect(filterAccounts(rows, EMPTY_FILTERS, "@ONE", TODAY).map((r) => r.username)).toEqual([
      "creator_one",
    ]);
    const quiet = filterAccounts(rows, { ...EMPTY_FILTERS, hideIfNoPostsIn: 7 }, "", TODAY);
    expect(quiet.map((r) => r.username)).toEqual(["creator_one"]);
    const views = filterAccounts(
      rows,
      { ...EMPTY_FILTERS, metrics: [{ metric: "Views", op: ">", value: 10_000 }] },
      "",
      TODAY,
    );
    expect(views.map((r) => r.username)).toEqual(["creator_two"]);
    expect(filterAccounts(rows, { ...EMPTY_FILTERS, issues: ["empty"] }, "", TODAY)).toEqual([]);
  });

  it("short range labels and the chart's dashed pre-tracking segment", () => {
    expect(shortRange("2026-10-01", "2026-10-27")).toBe("Oct 1 - 27");
    expect(shortRange("2026-09-28", "2026-10-04")).toBe("Sep 28 - Oct 4");
    const series = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"].map((day, i) => ({
      day,
      views: 100 * i,
      likes: 0,
      comments: 0,
      shares: null,
      saves: null,
      engagement: 0,
      uploads: 0,
      tracked: 0,
    }));
    const pts = chartPoints(series, "views", true, "2026-10-03");
    expect(pts.map((p) => [p.day, p.pre, p.post])).toEqual([
      ["2026-10-02", 100, 100],
      ["2026-10-03", null, 200],
      ["2026-10-04", null, 300],
    ]);
    expect(chartPoints(series, "views", false, null).map((p) => p.value)).toEqual([100, 100, 100]);
  });
});

describe("edge cases", { timeout: 30_000 }, () => {
  it("stale videos leave out accounts that are no longer tracked", async () => {
    const api2 = createTrackingApi(
      memorySource({
        today: TODAY,
        now: "2027-01-01T00:00:00Z",
        videos,
        accounts: accounts.filter((x) => x.id !== "acc-1"),
        readings,
      }),
    );
    const f = await api2.freshness();
    const ig = f.platforms.find((p) => p.platform === "instagram")!;
    const tracked = videos.filter(
      (v) => v.platform === "instagram" && (v.accountId === null || v.accountId !== "acc-1"),
    ).length;
    expect(ig.staleVideos).toBe(tracked);
  });

  it("CSV cells that a spreadsheet would run as a formula are quoted", async () => {
    const [row] = await api().accounts({}, []);
    const csv = accountsCsv([
      { ...row, username: "=HYPERLINK(1)", url: "+1", lastRefreshedAt: "@x" },
    ]);
    const line = csv.split("\n")[1];
    expect(line.startsWith("'=HYPERLINK(1)")).toBe(true);
    expect(line).toContain(",'+1,");
    expect(line.endsWith(",'@x")).toBe(true);
    expect(
      accountsCsv([{ ...row, username: "-5" }])
        .split("\n")[1]
        .startsWith("'-5"),
    ).toBe(true);
  });
});
