// The Vercel cron jobs the build registers. Vercel's Hobby plan rejects a
// deployment with any cron that runs more than once a day, so the per-minute
// warm cron is opt-in: set TRACKING_WARM_CRON=1 in the build environment on a
// plan that allows it. Without it the collector's warm after each run and
// stale-while-revalidate keep pages current; see the README's deploy section.

export const WARM_CRON = { path: "/api/cron/tracking-warm", schedule: "* * * * *" } as const;

/** Whether the build should register the per-minute warm cron. */
export function warmCronEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env.TRACKING_WARM_CRON?.trim().toLowerCase();
  return value === "1" || value === "true";
}

/** Nitro's `vercel.config`: the crons entry only when the warm cron is enabled. */
export function vercelConfig(env: Record<string, string | undefined> = process.env) {
  return warmCronEnabled(env)
    ? { version: 3 as const, crons: [{ ...WARM_CRON }] }
    : { version: 3 as const };
}
