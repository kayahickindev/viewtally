// The one place CSV text is built and downloaded. Every export goes
// through toCsv, so a new one cannot ship without the formula guard, and the
// bonus ledger payouts are made from keeps its exact bytes (pinned by
// payouts/ledger-golden.test.ts).

/** A number already formatted to fixed decimals: written as is, never guarded. */
interface CsvFixed {
  readonly fixed: string;
}

export type CsvCell = string | number | null | undefined | CsvFixed;

interface CsvOptions {
  /**
   * Prefix text that starts with = + - @, a tab or a CR with a `'`, so a
   * spreadsheet shows it instead of running it as a formula. Numbers (and
   * fixed() values) are data and pass through.
   */
  guardFormulas: boolean;
  /** The line ending between rows and after the last one. Default "\n". */
  eol?: "\n" | "\r\n";
}

/** n to `digits` decimals as a number cell: `-2.00` stays a number, not a guarded text. */
export const fixed = (n: number, digits: number): CsvFixed => ({ fixed: n.toFixed(digits) });

const FORMULA_LEAD = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

function cell(v: CsvCell, guard: boolean): string {
  if (v == null) return "";
  if (typeof v === "object") return v.fixed;
  const s = guard && typeof v === "string" && FORMULA_LEAD.test(v) ? `'${v}` : String(v);
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The header row, then one line per row; every line, the last too, ends with `eol`. */
export function toCsv(
  rows: readonly (readonly CsvCell[])[],
  columns: readonly string[],
  { guardFormulas, eol = "\n" }: CsvOptions,
): string {
  return [columns, ...rows]
    .map((r) => r.map((v) => cell(v, guardFormulas)).join(",") + eol)
    .join("");
}

/** Characters no common file system allows in a name, and control characters. */
// eslint-disable-next-line no-control-regex
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/g;

/**
 * Save text as a file in the browser: a Blob behind a temporary anchor. The
 * name keeps its spaces and case; only characters a file system refuses become
 * "-". `bom` prepends U+FEFF so Excel reads emoji and accents as UTF-8.
 */
export function download(
  name: string,
  text: string,
  { type = "text/csv;charset=utf-8", bom = false }: { type?: string; bom?: boolean } = {},
): void {
  const url = URL.createObjectURL(new Blob(bom ? ["\uFEFF", text] : [text], { type }));
  const revoke = URL.revokeObjectURL.bind(URL);
  const a = Object.assign(document.createElement("a"), {
    href: url,
    download: name.replace(BAD_NAME, "-"),
  });
  document.body.append(a);
  a.click();
  a.remove();
  // Some browsers read the URL after click() returns: revoke it a moment later.
  setTimeout(() => revoke(url), 1000);
}
