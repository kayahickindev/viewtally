// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DAILY_CREDIT_BUDGET } from "../../src/lib/tracking/cadence";
import { CREDIT_CAPS, CREDIT_FLOOR } from "../../src/lib/tracking/scrapecreators";
import { creditConfig } from "./collector-config";

describe("creditConfig", () => {
  it("uses the built-in defaults when nothing is set", () => {
    expect(creditConfig({})).toEqual({
      caps: CREDIT_CAPS,
      dailyBudget: DAILY_CREDIT_BUDGET,
      floor: CREDIT_FLOOR,
    });
    expect(creditConfig({ SC_CAP_TIKTOK: "", SC_DAILY_CREDIT_BUDGET: " " })).toEqual(
      creditConfig({}),
    );
  });

  it("takes each override on its own", () => {
    const c = creditConfig({
      SC_CAP_TIKTOK: "10",
      SC_CAP_INSTAGRAM: "20",
      SC_CAP_FACEBOOK: "30",
      SC_CAP_INSTAGRAM_CATCHUP: "40",
      SC_DAILY_CREDIT_BUDGET: "500",
      SC_CREDIT_FLOOR: "0",
    });
    expect(c).toEqual({
      caps: { tiktok: 10, instagram: 20, facebook: 30, instagramCatchUp: 40 },
      dailyBudget: 500,
      floor: 0,
    });
  });

  it("lets SC_MAX_CREDITS set every cap at once", () => {
    expect(creditConfig({ SC_MAX_CREDITS: "7", SC_CAP_TIKTOK: "10" }).caps).toEqual({
      tiktok: 7,
      instagram: 7,
      facebook: 7,
      instagramCatchUp: 7,
    });
  });

  it("refuses values that are not whole numbers", () => {
    expect(() => creditConfig({ SC_MAX_CREDITS: "0" })).toThrow(/SC_MAX_CREDITS/);
    expect(() => creditConfig({ SC_CAP_FACEBOOK: "1.5" })).toThrow(/SC_CAP_FACEBOOK/);
    expect(() => creditConfig({ SC_DAILY_CREDIT_BUDGET: "-1" })).toThrow(/SC_DAILY/);
    expect(() => creditConfig({ SC_CREDIT_FLOOR: "lots" })).toThrow(/SC_CREDIT_FLOOR/);
  });
});
