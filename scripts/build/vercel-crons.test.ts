// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { vercelConfig, WARM_CRON, warmCronEnabled } from "./vercel-crons";

describe("vercelConfig", () => {
  it("registers no cron by default, so a Hobby-plan deployment is accepted", () => {
    expect(vercelConfig({})).toEqual({ version: 3 });
    expect(vercelConfig({ TRACKING_WARM_CRON: "" })).toEqual({ version: 3 });
    expect(vercelConfig({ TRACKING_WARM_CRON: "0" })).toEqual({ version: 3 });
    expect(vercelConfig({ TRACKING_WARM_CRON: "false" })).toEqual({ version: 3 });
  });

  it("registers the per-minute warm cron when TRACKING_WARM_CRON is 1 or true", () => {
    for (const value of ["1", "true", " TRUE "]) {
      expect(warmCronEnabled({ TRACKING_WARM_CRON: value })).toBe(true);
      expect(vercelConfig({ TRACKING_WARM_CRON: value })).toEqual({
        version: 3,
        crons: [{ path: "/api/cron/tracking-warm", schedule: "* * * * *" }],
      });
    }
  });

  it("points the cron at a route that exists", () => {
    const route = readFileSync(
      join(__dirname, "../../src/routes/api/cron/tracking-warm.ts"),
      "utf8",
    );
    expect(route).toContain(`createFileRoute("${WARM_CRON.path}")`);
  });
});
