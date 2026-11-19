// The bonus ledger CSV, pinned byte for byte. The
// golden file was written once from the ledger code as it stood before the CSV
// module existed and must never be edited: every record of the ledger is that
// file's record, byte for byte, followed by the three trust columns
// (reading_method, unconfirmed, window_open). If this test goes red, the
// ledger's bytes changed, and the change is what has to go, not the golden file.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadLedger, ledgerCsv } from "./csv";
import type { CreatorsOverview } from "./types";

const GOLDEN = path.join(__dirname, "__golden__", "ledger.csv");

const line = (o: {
  caption: string | null;
  url: string;
  uploadDay: string;
  views: number | null;
  cents: number;
  platform?: string;
}) => ({
  videoId: o.url,
  platform: o.platform ?? "instagram",
  handle: "h",
  caption: o.caption,
  url: o.url,
  uploadDay: o.uploadDay,
  windowEnd: o.uploadDay,
  windowOpen: false,
  views: o.views,
  method: "read",
  source: null,
  capturedAt: null,
  unconfirmed: false,
  milestone: null,
  milestoneCents: o.cents,
  eligible: true,
});

const creator = (name: string, lines: ReturnType<typeof line>[]) => ({
  creator: { id: name, name, groupId: "g", offboardedAt: null, accounts: [] },
  active: true,
  posts: lines.length,
  earningPosts: lines.length,
  views: 0,
  bonusCents: 0,
  openWindows: 0,
  unconfirmed: 0,
  lines,
});

/** Every column type: commas, quotes, newlines, formula leads, unicode, empties, cents, dates. */
export const ledgerFixture = {
  rows: [
    creator("Smith, Jo", [
      // Sorted by upload day inside a creator: this one comes second.
      line({
        caption: "plain caption",
        url: "https://x.test/2",
        uploadDay: "2026-09-12",
        views: 1000000,
        cents: 100000,
      }),
      line({
        caption: 'she said "wow", twice',
        url: "https://x.test/1",
        uploadDay: "2026-09-02",
        views: 98891,
        cents: 2000,
      }),
      // No bonus: left out of the ledger.
      line({
        caption: "never paid",
        url: "https://x.test/0",
        uploadDay: "2026-09-01",
        views: 10,
        cents: 0,
      }),
    ]),
    creator('Jo "JJ" Lee', [
      line({
        caption: "first line\nsecond line",
        url: "https://x.test/3",
        uploadDay: "2026-09-03",
        views: null,
        cents: 1,
      }),
      line({
        caption: "carriage\r\nreturn",
        url: "https://x.test/4",
        uploadDay: "2026-09-03",
        views: 0,
        cents: 2550,
        platform: "tiktok",
      }),
    ]),
    creator('=HYPERLINK("http://evil")', [
      line({
        caption: "+1 555 0100",
        url: "https://x.test/5",
        uploadDay: "2026-09-04",
        views: 5,
        cents: 999,
      }),
      line({
        caption: "-minus lead",
        url: "https://x.test/6",
        uploadDay: "2026-09-05",
        views: 6,
        cents: 1050,
      }),
      line({
        caption: "@SUM(A1:A9)",
        url: "https://x.test/7",
        uploadDay: "2026-09-06",
        views: 7,
        cents: 12345,
      }),
      line({
        caption: "\ttab lead",
        url: "https://x.test/8",
        uploadDay: "2026-09-07",
        views: 8,
        cents: 50,
      }),
      line({ caption: "-5", url: "https://x.test/9", uploadDay: "2026-09-07", views: 9, cents: 5 }),
    ]),
    creator("Zoë 🌟 日本", [
      line({
        caption: null,
        url: "",
        uploadDay: "2026-09-08",
        views: 42,
        cents: 2500,
        platform: "youtube",
      }),
      line({
        caption: "",
        url: "https://x.test/é?a=1,2",
        uploadDay: "2026-09-30",
        views: 12,
        cents: 7500,
      }),
    ]),
    creator("+plus", []),
    creator("@at", [
      line({
        caption: "Ünïcödé ✓",
        url: "https://x.test/11",
        uploadDay: "2026-09-09",
        views: 3,
        cents: 10,
      }),
    ]),
  ],
} as unknown as CreatorsOverview;

/**
 * A CSV's records as their raw text, split at the line ends that are not
 * inside a quoted field, without the final line end.
 */
function records(text: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === "\n" && !quoted) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return out;
}

/** The golden records with the trust columns every fixture line carries: read, no, no. */
function expected(): Buffer {
  const golden = records(readFileSync(GOLDEN, "utf8"));
  const text = golden
    .map((r, i) => `${r},${i === 0 ? "reading_method,unconfirmed,window_open" : "read,no,no"}`)
    .join("\n");
  return Buffer.from(`${text}\n`, "utf8");
}

describe("the bonus ledger's bytes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("match the golden file exactly, then the trust columns", () => {
    const want = expected();
    expect(records(readFileSync(GOLDEN, "utf8"))).toHaveLength(13);
    expect(Buffer.from(ledgerCsv(ledgerFixture), "utf8").equals(want)).toBe(true);
    // The same check as text, so a failure shows where the bytes differ.
    expect(ledgerCsv(ledgerFixture)).toBe(want.toString("utf8"));
  });

  it("mark a line read after its window, a line with no read after its day, and an open window", () => {
    const lines = (ledgerFixture as unknown as { rows: { lines: Record<string, unknown>[] }[] })
      .rows[0].lines;
    const view = {
      rows: [
        {
          creator: { name: "Smith, Jo" },
          lines: [
            { ...lines[0], method: "backfill", unconfirmed: true, windowOpen: false },
            { ...lines[1], method: "carried", unconfirmed: true, windowOpen: false },
            {
              ...lines[2],
              method: "snapshot",
              unconfirmed: false,
              windowOpen: true,
              milestoneCents: 1,
            },
          ],
        },
      ],
    } as unknown as CreatorsOverview;
    expect(records(ledgerCsv(view)).map((r) => r.split(",").slice(-3).join(","))).toEqual([
      "reading_method,unconfirmed,window_open",
      "snapshot,no,yes",
      "carried,yes,no",
      "backfill,yes,no",
    ]);
  });

  it("download as those bytes: no BOM, the csv type, the name given", async () => {
    let blob: Blob | undefined;
    // Jsdom has no object URLs: stand them in for this test only.
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: (b: Blob) => {
        blob = b;
        return "blob:ledger";
      },
      revokeObjectURL: () => {},
    });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.download);
    });
    downloadLedger("September 2026", ledgerFixture);
    expect(clicked).toEqual(["September 2026 bonus ledger.csv"]);
    expect(blob?.type).toBe("text/csv;charset=utf-8");
    // Jsdom's Blob has no arrayBuffer(); FileReader reads the raw bytes.
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(Buffer.from(r.result as ArrayBuffer));
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(blob!);
    });
    expect(bytes.equals(expected())).toBe(true);
  });
});
