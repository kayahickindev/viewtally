import { afterEach, describe, expect, it, vi } from "vitest";
import { download, fixed, toCsv } from "./csv";

const guard = { guardFormulas: true } as const;

describe("toCsv", () => {
  it("writes the header, then a line per row, each ending in the line ending", () => {
    expect(toCsv([["x", 1]], ["a", "b"], guard)).toBe("a,b\nx,1\n");
    expect(toCsv([["x", 1]], ["a", "b"], { ...guard, eol: "\r\n" })).toBe("a,b\r\nx,1\r\n");
    expect(toCsv([], ["a"], guard)).toBe("a\n");
  });

  it("quotes commas, quotes, LF and a lone CR, and leaves null and undefined empty", () => {
    expect(toCsv([["x,y", 'say "hi"', "a\nb", "a\rb", null, undefined]], ["h"], guard)).toBe(
      'h\n"x,y","say ""hi""","a\nb","a\rb",,\n',
    );
  });

  it("never lets a text cell start a spreadsheet formula", () => {
    expect(
      toCsv([['=HYPERLINK("x")', "+1", "-2", "@SUM(A1)", "\tx", "\rx", "fine", -3]], [], guard),
    ).toBe(`\n"'=HYPERLINK(""x"")",'+1,'-2,'@SUM(A1),'\tx,"'\rx",fine,-3\n`);
  });

  it("guards a header cell too", () => {
    expect(toCsv([], ["=cmd"], guard)).toBe("'=cmd\n");
  });

  it("writes fixed() numbers as numbers, a negative one unguarded", () => {
    expect(toCsv([[fixed(-2, 2), fixed(5.2887, 2), "-2.00"]], ["a", "b", "c"], guard)).toBe(
      "a,b,c\n-2.00,5.29,'-2.00\n",
    );
  });

  it("leaves formula leads alone when the guard is off", () => {
    expect(toCsv([["=1+1"]], ["a"], { guardFormulas: false })).toBe("a\n=1+1\n");
  });
});

describe("download", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function capture(run: () => void) {
    vi.useFakeTimers();
    let blob: Blob | undefined;
    const revoked: string[] = [];
    vi.stubGlobal("URL", {
      createObjectURL: (b: Blob) => {
        blob = b;
        return "blob:x";
      },
      revokeObjectURL: (u: string) => revoked.push(u),
    });
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
      expect(this.isConnected).toBe(true);
    });
    run();
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(revoked).toEqual(["blob:x"]);
    // Jsdom's FileReader runs on timers.
    vi.useRealTimers();
    const bytes = await new Promise<Buffer>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(Buffer.from(r.result as ArrayBuffer));
      r.readAsArrayBuffer(blob!);
    });
    return { names, type: blob!.type, bytes, left: document.querySelectorAll("a").length };
  }

  it("saves the text as UTF-8 csv under the name, with no anchor left behind", async () => {
    const got = await capture(() => download("ACME September 2026 bonus ledger.csv", "a,é\n"));
    expect(got.names).toEqual(["ACME September 2026 bonus ledger.csv"]);
    expect(got.type).toBe("text/csv;charset=utf-8");
    expect(got.bytes.equals(Buffer.from("a,é\n", "utf8"))).toBe(true);
    expect(got.left).toBe(0);
  });

  it("prepends a BOM only when asked, and takes another type", async () => {
    const got = await capture(() =>
      download("x.json", "{}", { type: "application/json", bom: true }),
    );
    expect(got.type).toBe("application/json");
    expect([...got.bytes]).toEqual([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
  });

  it("turns characters a file system refuses into dashes", async () => {
    const got = await capture(() => download('a/b\\c:d*e?f"g<h>i|j.csv', ""));
    expect(got.names).toEqual(["a-b-c-d-e-f-g-h-i-j.csv"]);
  });
});
