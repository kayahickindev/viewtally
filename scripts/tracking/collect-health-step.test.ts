// @vitest-environment node
// Every collector run ends with its health step.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { RunOutcome } from "../../src/lib/tracking/cadence";
import { ALERT } from "../../src/lib/tracking/alerts";
import { healthAlert, runHealthStep } from "./collect-health-step";

const jobOf = (p: string) => (p === "instagram" ? "instagram-window" : p);

describe("the collector's health step", () => {
  it("checks health with the run's outcomes, a platform that threw counted as failed", async () => {
    const outcomes: RunOutcome[] = [{ job: "tiktok", status: "ok", errors: [] }];
    const check = vi.fn(async (_: RunOutcome[]) => {});
    const ok = await runHealthStep({
      outcomes,
      failed: ["instagram", "tiktok"],
      jobOf,
      check,
      log: () => {},
    });
    expect(ok).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0][0]).toEqual([
      { job: "tiktok", status: "ok", errors: [] },
      {
        job: "instagram-window",
        status: "failed",
        errors: ["the platform step threw; see the collector log"],
      },
    ]);
  });

  it("checks health on a run with nothing to report too", async () => {
    const check = vi.fn(async () => {});
    await runHealthStep({ outcomes: [], failed: [], jobOf, check, log() {} });
    expect(check).toHaveBeenCalledWith([]);
  });

  it("logs an ERROR and fails the run when the check throws, without throwing", async () => {
    const lines: string[] = [];
    const ok = await runHealthStep({
      outcomes: [],
      failed: [],
      jobOf,
      check: async () => {
        throw new Error("sync_runs: timeout");
      },
      log: (l) => lines.push(l),
    });
    expect(ok).toBe(false);
    expect(lines).toEqual(["ERROR health check failed: sync_runs: timeout"]);
  });

  it("is what collect.ts runs after its platforms and before it ends the run", () => {
    const src = readFileSync(`${__dirname}/collect.ts`, "utf8");
    const platforms = src.indexOf("await runPlatforms(");
    const step = src.indexOf("await runHealthStep(");
    const failsRun = src.indexOf("if (!healthy) process.exitCode = 1;");
    const end = src.indexOf("await endRun()");
    expect(platforms).toBeGreaterThan(0);
    expect(step).toBeGreaterThan(platforms);
    expect(failsRun).toBeGreaterThan(step);
    expect(end).toBeGreaterThan(failsRun);
    expect(src.match(/await runHealthStep\(/g)).toHaveLength(1);
    expect(src).toContain("check: (runs) => checkHealth(client, workspaceId, slotAt, runs, false)");
  });
});

describe("the health row's alert", () => {
  const run = (over: Partial<Parameters<typeof healthAlert>[0]> = {}) => {
    const lines: string[] = [];
    return {
      lines,
      out: healthAlert({
        alert: "2 accounts overdue",
        dryRun: false,
        alertedRecently: async () => false,
        log: (l) => lines.push(l),
        ...over,
      }),
    };
  };

  it("records the alert on the health row and in the log", async () => {
    const { out, lines } = run();
    expect(await out).toEqual([`${ALERT}: 2 accounts overdue`]);
    expect(lines).toEqual([`${ALERT}: 2 accounts overdue`]);
  });

  it("raises none when a health row of the last 20 hours recorded one", async () => {
    const { out, lines } = run({ alertedRecently: async () => true });
    expect(await out).toEqual([]);
    expect(lines).toEqual(["an alert was recorded in the last 20 hours: no new one"]);
  });

  it("is an ERROR line when the alert history cannot be read", async () => {
    const { out } = run({
      alertedRecently: async () => {
        throw new Error("timeout");
      },
    });
    expect(await out).toEqual(["ERROR alert history not read: timeout"]);
  });

  it("only says what it would do on a dry run", async () => {
    const recently = vi.fn(async () => false);
    const { out, lines } = run({ dryRun: true, alertedRecently: recently });
    expect(await out).toEqual([]);
    expect(recently).not.toHaveBeenCalled();
    expect(lines).toEqual([`would record: ${ALERT}: 2 accounts overdue`]);
  });
});
