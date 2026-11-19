// The month's bonus ledger as a CSV, in the ledger's columns
// (creator, platform, posted, views_day30, bonus, title, link) and then three
// that say how far to trust each line: reading_method (how the views were
// read: snapshot, interpolated, carried, backfill or missing), unconfirmed
// (a closed window whose count no read after its day confirms) and
// window_open (the window is still open, so the views are to date and the
// bonus may still rise). One row per post that earned a milestone. It is not
// a payment file.

import { download, toCsv } from "@/lib/csv";
import type { CreatorsOverview } from "./types";

const dollars = (cents: number) => (cents / 100).toFixed(2);

const LEDGER_COLUMNS = [
  "creator",
  "platform",
  "posted",
  "views_day30",
  "bonus",
  "title",
  "link",
  "reading_method",
  "unconfirmed",
  "window_open",
];

/** LF lines with a trailing LF, no BOM: the ledger's bytes, pinned by its golden test. */
export function ledgerCsv(view: CreatorsOverview): string {
  return toCsv(
    view.rows.flatMap((r) =>
      r.lines
        .filter((l) => l.milestoneCents > 0)
        .sort((a, b) => (a.uploadDay < b.uploadDay ? -1 : a.uploadDay > b.uploadDay ? 1 : 0))
        .map((l) => [
          r.creator.name,
          l.platform,
          l.uploadDay,
          l.views,
          dollars(l.milestoneCents),
          l.caption,
          l.url,
          l.method,
          l.unconfirmed ? "yes" : "no",
          l.windowOpen ? "yes" : "no",
        ]),
    ),
    LEDGER_COLUMNS,
    { guardFormulas: true },
  );
}

/** Save the month's ledger: its bytes as they are, no BOM, under a stable file name. */
export function downloadLedger(monthName: string, view: CreatorsOverview): void {
  download(`${monthName} bonus ledger.csv`, ledgerCsv(view));
}
