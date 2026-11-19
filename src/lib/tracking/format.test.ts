import { describe, expect, it } from "vitest";
import {
  formatLensFull,
  EMPTY,
  formatAxisDate,
  formatCompact,
  formatDate,
  formatEr,
  formatFull,
  formatGain,
  formatMoney,
  formatPosted,
  formatRelative,
  formatTooltipDate,
  formatVsYesterday,
  isErHigh,
  isViralHigh,
  PLATFORM_MULTISELECT,
  PLATFORM_ORDER,
  rangeEndUtc,
  viralLabel,
  viralTooltip,
} from "./format";

describe("number formatting", () => {
  it("compacts counts with one decimal and drops .0", () => {
    expect([684, 352, 2_200, 36_140, 187_241, 3_416_902, 1_000_000].map(formatCompact)).toEqual([
      "684",
      "352",
      "2.2K",
      "36.1K",
      "187.2K",
      "3.4M",
      "1M",
    ]);
    expect(formatCompact(318_400)).toBe("318.4K");
  });

  it("writes full numbers with thousands commas, null as the dash glyph", () => {
    expect(formatFull(36_140)).toBe("36,140");
    expect(formatFull(1_482_306)).toBe("1,482,306");
    expect(formatFull(null)).toBe(EMPTY);
    expect(EMPTY).toBe("—");
  });

  it("prefixes gains", () => {
    expect(formatGain(417_236)).toBe("+417,236");
    expect(formatGain(342)).toBe("+342");
    expect(formatGain(7_012, true)).toBe("+7K");
    expect(formatGain(-1_500)).toBe("-1,500");
  });

  it("formats the vs-yesterday line", () => {
    expect(formatVsYesterday(23_655, 18_420)).toBe("+28.4% vs yesterday");
    expect(formatVsYesterday(11_570, 18_420)).toBe("-37.2% vs yesterday");
    expect(formatVsYesterday(5, 0)).toBeNull();
  });

  it("shows ER with one decimal in tables and two on cards", () => {
    expect(formatEr(5.3)).toBe("5.3%");
    expect(formatEr(7)).toBe("7.0%");
    expect(formatEr(4.6731, "card")).toBe("4.67%");
  });

  // The pills read a fixed bar, not the account's usual. The bars come from
  // 400 All Videos rows (2026-10-30): every ER of 12.01% or more had the blue pill,
  // every ER of 11.91% or less did not; the purple views and Viral Performance
  // pills went together, on at multiplier 11.58, off at 10.86 (label "10x above").
  it("puts the ER pill on 12% and over, whatever the account's rate", () => {
    expect(isErHigh(12.0123)).toBe(true);
    expect(isErHigh(20.6)).toBe(true);
    expect(isErHigh(11.9069)).toBe(false);
    expect(isErHigh(5)).toBe(false);
  });

  it("puts the purple views and viral pills on 11x the usual and over", () => {
    expect(isViralHigh(11.5772)).toBe(true);
    expect(isViralHigh(2025)).toBe(true);
    expect(isViralHigh(10.8553)).toBe(false);
    expect(isViralHigh(0.3)).toBe(false);
  });

  it("labels viral performance", () => {
    expect(viralLabel(0.31)).toBe("Below the usual views");
    expect(viralLabel(1)).toBe("Around the usual views");
    expect(viralLabel(1.5)).toBe("0.5x above usual");
    expect(viralLabel(29.5)).toBe("28.5x above usual");
    expect(viralLabel(1313.5)).toBe("1312.5x above usual");
    expect(viralTooltip(0.31)).toBe("69% fewer views than this account's median video");
  });

  it("formats dates in UTC whatever the viewer's zone", () => {
    expect(formatDate("2026-10-22")).toBe("10/22/2026");
    expect(formatDate("2026-07-05T23:30:00Z")).toBe("07/05/2026");
    expect(formatDate(null)).toBe(EMPTY);
    expect(formatAxisDate("2026-10-22")).toBe("10/22");
    expect(formatTooltipDate("2026-10-22")).toBe("Thursday, 10/22/2026");
    expect(formatTooltipDate("2026-10-25")).toBe("Sunday, 10/25/2026");
    expect(rangeEndUtc("2026-10-28")).toBe("2026-10-28T23:59:59.999Z");
  });

  it("writes relative times", () => {
    const now = new Date("2026-10-28T20:00:00Z");
    expect(formatRelative("2026-10-28T19:43:00Z", now)).toBe("17 minutes ago");
    expect(formatRelative("2026-10-28T19:00:00Z", now)).toBe("1 hour ago");
    expect(formatRelative("2026-10-28T18:00:00Z", now)).toBe("2 hours ago");
    expect(formatRelative("2026-10-28T19:59:30Z", now)).toBe("just now");
    expect(formatPosted("2026-10-28T02:00:00Z", now)).toBe("Posted 18 hours ago");
  });

  it("formats money and CPM", () => {
    expect(formatMoney(1955)).toBe("$1,955.00");
    expect(formatMoney(0.3)).toBe("$0.30");
    expect(formatMoney(null)).toBe(EMPTY);
  });

  it("orders platforms for toggles, alphabetically for the multi-select", () => {
    expect(PLATFORM_ORDER).toEqual(["tiktok", "instagram", "youtube", "facebook", "snapchat", "x"]);
    expect(PLATFORM_MULTISELECT.map((p) => p.label)).toEqual([
      "Facebook",
      "Instagram",
      "Snapchat",
      "TikTok",
      "Twitter / X",
      "YouTube",
    ]);
  });
});

describe("formatLensFull", () => {
  it("says so when a range count fell on the platform", () => {
    expect(formatLensFull(-197)).toBe("-197: the count fell on the platform in this range");
  });
  it("reads as formatFull otherwise", () => {
    expect(formatLensFull(304512)).toBe("304,512");
    expect(formatLensFull(null)).toBe("—");
  });
});
