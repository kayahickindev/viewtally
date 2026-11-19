// The order of one collector run (scripts/tracking/collect.ts): each platform
// in turn, then the steps that follow every run. A platform that throws,
// including a setup check such as the pinned yt-dlp version, is logged and
// marks the run failed; it never stops the platforms after it.

export interface PlatformStep {
  platform: string;
  run: () => Promise<void>;
}

export async function runPlatforms(
  steps: PlatformStep[],
  after: Array<() => Promise<void>>,
  log: (line: string) => void,
  /** `stopped` true (the collector got a signal): nothing more starts. */
  control: { stopped?: () => boolean; onStep?: (platform: string) => void } = {},
): Promise<{ failed: string[] }> {
  const failed: string[] = [];
  for (const step of steps) {
    if (control.stopped?.()) return { failed };
    control.onStep?.(step.platform);
    try {
      await step.run();
    } catch (e) {
      failed.push(step.platform);
      log(`${step.platform} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const next of after) {
    if (control.stopped?.()) return { failed };
    await next();
  }
  return { failed };
}

/**
 * The daily credit guard (cadence.ts DAILY_CREDIT_BUDGET): each platform's
 * ScrapeCreators cap is the smaller of its per-run cap and what the last 24
 * hours left. Reaching the budget is logged as an ERROR.
 */
export function creditBudget(left: number, log: (line: string) => void) {
  return {
    left: () => left,
    /** The cap for one platform run; 0 means no paid reads. */
    cap: (platformCap: number) => Math.max(0, Math.min(platformCap, left)),
    /** Records a platform run's spend; `cap` is what cap() gave it. */
    spend(platform: string, credits: number, cap: number, platformCap: number) {
      left -= credits;
      if (cap < platformCap && credits >= cap)
        log(
          `ERROR daily credit budget reached during ${platform}: paid reads stopped, ${Math.max(0, left)} credits left for the last 24 hours`,
        );
    },
  };
}
