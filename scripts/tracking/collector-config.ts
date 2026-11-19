// The collector's ScrapeCreators limits, from the environment, with the
// defaults in scrapecreators.ts and cadence.ts. Each value must be a positive
// whole number when it is set; an empty value means the default.
//
//   SC_MAX_CREDITS            one cap for every platform run (overrides the four below)
//   SC_CAP_TIKTOK             credits one TikTok run may spend
//   SC_CAP_INSTAGRAM          credits one Instagram run may spend
//   SC_CAP_FACEBOOK           credits one Facebook run may spend
//   SC_CAP_INSTAGRAM_CATCHUP  credits one Instagram catch-up run may spend
//   SC_DAILY_CREDIT_BUDGET    credits all runs may spend in any 24 hours
//   SC_CREDIT_FLOOR           the balance below which paid reads stop (0 never stops)

import { DAILY_CREDIT_BUDGET } from "../../src/lib/tracking/cadence";
import { CREDIT_CAPS, CREDIT_FLOOR } from "../../src/lib/tracking/scrapecreators";

export type CapPlatform = keyof typeof CREDIT_CAPS;

export interface CreditConfig {
  caps: Record<CapPlatform, number>;
  dailyBudget: number;
  floor: number;
}

const CAP_ENV: Record<CapPlatform, string> = {
  tiktok: "SC_CAP_TIKTOK",
  instagram: "SC_CAP_INSTAGRAM",
  facebook: "SC_CAP_FACEBOOK",
  instagramCatchUp: "SC_CAP_INSTAGRAM_CATCHUP",
};

function whole(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  allowZero = false,
): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  if (!(allowZero ? /^\d+$/ : /^[1-9]\d*$/).test(raw))
    throw new Error(`${name} must be a ${allowZero ? "non-negative" : "positive"} whole number`);
  return Number(raw);
}

export function creditConfig(env: Record<string, string | undefined> = process.env): CreditConfig {
  const all = env.SC_MAX_CREDITS?.trim() ? whole(env, "SC_MAX_CREDITS", 0) : null;
  const caps = Object.fromEntries(
    (Object.keys(CREDIT_CAPS) as CapPlatform[]).map((p) => [
      p,
      all ?? whole(env, CAP_ENV[p], CREDIT_CAPS[p]),
    ]),
  ) as Record<CapPlatform, number>;
  return {
    caps,
    dailyBudget: whole(env, "SC_DAILY_CREDIT_BUDGET", DAILY_CREDIT_BUDGET),
    floor: whole(env, "SC_CREDIT_FLOOR", CREDIT_FLOOR, true),
  };
}
