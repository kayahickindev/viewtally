// The build that answers, sent as a response header so a client can tell
// when two answers came from two different deployments.

export const BUILD_HEADER = "x-tracking-build";

interface BuildName {
  /** Vercel's deployment id; null off Vercel. */
  deployment: string | null;
  /** The deployed commit, 12 characters; null off Vercel. */
  commit: string | null;
}

export function buildName(env: Record<string, string | undefined> = process.env): BuildName {
  return {
    deployment: env.VERCEL_DEPLOYMENT_ID || null,
    commit: env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || null,
  };
}

/** One string for a build, for comparing two answers; null when the build is unnamed. */
export function buildKey(b: BuildName | null | undefined): string | null {
  if (!b || (!b.deployment && !b.commit)) return null;
  return `${b.deployment ?? "-"}@${b.commit ?? "-"}`;
}
