import { describe, expect, it } from "vitest";
import {
  formatPlatforms,
  isoWeek,
  isoWeekMonday,
  matchPreset,
  overviewDefaultRange,
  parsePlatforms,
  presetRange,
  readStored,
  validateCollectionSearch,
  validateCreatorsSearch,
  creatorsWeek,
  validateSettingsSearch,
  validateVideosSearch,
  weekLabel,
  writeStored,
  CHART_STORAGE_KEYS,
} from "./url-state";

const TODAY = "2026-10-28"; // a Wednesday

describe("URL params", () => {
  it("keeps a full lens and drops half or reversed ones", () => {
    expect(validateVideosSearch({ from: "2024-10-28", to: "2026-10-28" })).toEqual({
      from: "2024-10-28",
      to: "2026-10-28",
    });
    expect(validateVideosSearch({ from: "2026-10-01" })).toEqual({});
    expect(validateVideosSearch({ from: "2026-10-28", to: "2026-10-01" })).toEqual({});
    expect(validateVideosSearch({ from: "10/01/2026", to: "10/28/2026" })).toEqual({});
  });

  it("reads platforms as a comma list, as written", () => {
    expect(parsePlatforms("instagram,tiktok")).toEqual(["instagram", "tiktok"]);
    expect(parsePlatforms("TikTok,tiktok,myspace")).toEqual(["tiktok"]);
    expect(validateVideosSearch({ platforms: "instagram,tiktok,bogus" }).platforms).toBe(
      "instagram,tiktok",
    );
    expect(formatPlatforms([])).toBeUndefined();
    // The URL carries ?platforms=instagram%2Ctiktok.
    expect(encodeURIComponent(formatPlatforms(["instagram", "tiktok"])!)).toBe(
      "instagram%2Ctiktok",
    );
  });

  it("accepts known sort ids and display=grid only", () => {
    expect(validateVideosSearch({ sort: "views", display: "grid" })).toEqual({
      sort: "views",
      display: "grid",
    });
    expect(validateVideosSearch({ sort: "drop table", display: "list" })).toEqual({});
  });

  it("maps the collection and settings tabs", () => {
    expect(validateCollectionSearch({ tab: "collections_videos" }).tab).toBe("collections_videos");
    expect(validateCollectionSearch({ tab: "overview" }).tab).toBeUndefined();
    expect(validateSettingsSearch({ tab: "Team" }).tab).toBe("Team");
    // Usage, Creators, Workspace, Notifications, API and Integrations were dropped.
    expect(validateSettingsSearch({ tab: "Usage" }).tab).toBeUndefined();
    expect(validateSettingsSearch({ tab: "Nope" }).tab).toBeUndefined();
  });

  it("anchors creators on an ISO week and fills it on load", () => {
    expect(isoWeek(TODAY)).toBe("2026-W44");
    expect(isoWeekMonday("2026-W44")).toBe("2026-10-26");
    expect(weekLabel("2026-W44")).toBe("Week 44 · Oct 26 - Nov 1");
    expect(isoWeek("2027-01-01")).toBe("2026-W53");
    expect(isoWeekMonday("2026-W54")).toBeNull();
    expect(validateCreatorsSearch({ week: "2026-W99" })).toEqual({});
    expect(creatorsWeek(validateCreatorsSearch({}), TODAY)).toBe("2026-W44");
    expect(creatorsWeek(validateCreatorsSearch({ week: "2026-W40" }), TODAY)).toBe("2026-W40");
  });
});

describe("date presets", () => {
  it("resolves every relative preset against today", () => {
    expect(presetRange("today", TODAY)).toEqual({ from: TODAY, to: TODAY });
    expect(presetRange("yesterday", TODAY)).toEqual({ from: "2026-10-27", to: "2026-10-27" });
    // The Overview default reads 10/22/2026 - 10/28/2026.
    expect(presetRange("last7", TODAY)).toEqual({ from: "2026-10-22", to: TODAY });
    expect(presetRange("last30", TODAY)).toEqual({ from: "2026-09-28", to: TODAY });
    expect(presetRange("lastMonth", TODAY)).toEqual({ from: "2026-09-01", to: "2026-09-30" });
    expect(presetRange("monthToDate", TODAY)).toEqual({ from: "2026-10-01", to: TODAY });
    expect(presetRange("yearToDate", TODAY)).toEqual({ from: "2026-01-01", to: TODAY });
    expect(presetRange("lastYear", TODAY)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    // Pressing All Time writes ?from=2024-10-28&to=2026-10-28.
    expect(presetRange("allTime", TODAY)).toEqual({ from: "2024-10-28", to: TODAY });
    expect(presetRange("lastMonth", "2026-01-15")).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
  });

  it("matches a range back to its preset", () => {
    expect(matchPreset({ from: "2026-10-22", to: TODAY }, TODAY)).toBe("last7");
    expect(matchPreset({ from: "2026-10-21", to: TODAY }, TODAY)).toBeNull();
    expect(matchPreset(null, TODAY)).toBeNull();
  });

  it("rebuilds the Overview default on every visit", () => {
    expect(overviewDefaultRange(TODAY)).toEqual({ from: "2026-10-22", to: TODAY });
  });
});

describe("browser storage", () => {
  it("keeps chart options under fixed localStorage key names", () => {
    expect(CHART_STORAGE_KEYS.showDataLabels).toBe("vt.chart.data-labels");
    writeStored(CHART_STORAGE_KEYS.showDataLabels, true);
    expect(readStored(CHART_STORAGE_KEYS.showDataLabels, false)).toBe(true);
    writeStored(CHART_STORAGE_KEYS.showDataLabels, undefined);
    expect(readStored(CHART_STORAGE_KEYS.showDataLabels, false)).toBe(false);
  });

  it("falls back on unreadable values", () => {
    localStorage.setItem(CHART_STORAGE_KEYS.hiddenKpiMetrics, "{not json");
    expect(readStored(CHART_STORAGE_KEYS.hiddenKpiMetrics, [])).toEqual([]);
  });
});
