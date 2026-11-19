// The collector's health step and its alert, out of collect.ts so a test
// reaches them: collect.ts runs its main on import.
import { ALERT } from "../../src/lib/tracking/alerts";
import type { RunOutcome } from "../../src/lib/tracking/cadence";

/**
 * After the platform steps of every run: a platform that threw before it
 * could report is a failed run too, then health checks the run's outcomes. A
 * health check that throws is an ERROR line and false (exit 1), never the end
 * of the run: its marks and lock still end after it.
 */
export async function runHealthStep(opts: {
  outcomes: RunOutcome[];
  /** Platforms whose step threw. */
  failed: readonly string[];
  /** The job a platform ran under this run (the catch-up step's name is its job). */
  jobOf: (platform: string) => string;
  check: (outcomes: RunOutcome[]) => Promise<void>;
  log: (line: string) => void;
}): Promise<boolean> {
  const { outcomes, failed, jobOf, check, log } = opts;
  for (const p of failed)
    if (!outcomes.some((o) => o.job === jobOf(p)))
      outcomes.push({
        job: jobOf(p),
        status: "failed",
        errors: ["the platform step threw; see the collector log"],
      });
  try {
    await check(outcomes);
    return true;
  } catch (e) {
    log(`ERROR health check failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * The health row's alert: at most one a day, recorded on the collector-health
 * row and printed to the collector log. Returns the lines for the health row.
 */
export async function healthAlert(opts: {
  alert: string;
  dryRun: boolean;
  /** Whether a health row of the last 20 hours records an alert (alertSentSince). */
  alertedRecently: () => Promise<boolean>;
  log: (line: string) => void;
}): Promise<string[]> {
  const { alert, dryRun, alertedRecently, log } = opts;
  if (dryRun) {
    log(`would record: ${ALERT}: ${alert}`);
    return [];
  }
  try {
    if (await alertedRecently()) {
      log("an alert was recorded in the last 20 hours: no new one");
      return [];
    }
  } catch (e) {
    const line = `ERROR alert history not read: ${e instanceof Error ? e.message : String(e)}`;
    log(line);
    return [line];
  }
  const line = `${ALERT}: ${alert}`;
  log(line);
  return [line];
}
