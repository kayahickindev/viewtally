// Local prerequisite checks. They look at the PATH and ask local programs for
// their version; nothing here touches the network.

export const MIN_BUN = "1.3.0";
export const MIN_PYTHON = "3.10.0";

export interface PrereqDeps {
  /** process.versions.bun, undefined under Node. */
  bunVersion: string | undefined;
  /** Full path of a program on the PATH, or null. */
  which: (program: string) => string | null;
  /** Runs `program args`, returning trimmed stdout, or null when it cannot run. */
  version: (program: string, args: string[]) => string | null;
  /** The source of scripts/tracking/collect.ts, for the pinned yt-dlp version. */
  collectSource: string;
  env: Record<string, string | undefined>;
}

export interface PrereqResult {
  name: string;
  ok: boolean;
  /** A missing requirement stops the setup; a missing optional one only warns. */
  required: boolean;
  detail: string;
}

/** Compares dotted versions numerically: -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** YTDLP_VERSION from collect.ts, read as text so the collector does not run. */
export function pinnedYtDlpVersion(collectSource: string): string {
  const m = /export const YTDLP_VERSION = "([^"]+)"/.exec(collectSource);
  if (!m) throw new Error("YTDLP_VERSION not found in scripts/tracking/collect.ts");
  return m[1];
}

export function ytDlpInstallCommand(version: string): string {
  return `python3 -m pip install "yt-dlp[default,curl-cffi]==${version}"`;
}

export function checkPrereqs(deps: PrereqDeps): PrereqResult[] {
  const out: PrereqResult[] = [];

  const bun = deps.bunVersion;
  out.push(
    bun && compareVersions(bun, MIN_BUN) >= 0
      ? { name: "bun", ok: true, required: true, detail: bun }
      : {
          name: "bun",
          ok: false,
          required: true,
          detail: bun
            ? `${bun} is older than ${MIN_BUN}: run \`bun upgrade\``
            : "run this with Bun (https://bun.sh): `bun run setup`",
        },
  );

  const supabase = deps.which("supabase");
  out.push(
    supabase
      ? { name: "supabase CLI", ok: true, required: true, detail: supabase }
      : {
          name: "supabase CLI",
          ok: false,
          required: true,
          detail:
            "not found: install it with `brew install supabase/tap/supabase` or see https://supabase.com/docs/guides/local-development/cli/getting-started",
        },
  );

  const pinned = pinnedYtDlpVersion(deps.collectSource);
  const install = ytDlpInstallCommand(pinned);
  const python = deps.version("python3", ["--version"]);
  const pyVersion = python?.replace(/^Python\s+/i, "");
  out.push(
    pyVersion && compareVersions(pyVersion, MIN_PYTHON) >= 0
      ? { name: "python3", ok: true, required: false, detail: pyVersion }
      : {
          name: "python3",
          ok: false,
          required: false,
          detail: `${pyVersion ? `${pyVersion} is older than ${MIN_PYTHON}` : "not found"}: the collector needs Python ${MIN_PYTHON} or newer for yt-dlp (https://www.python.org/downloads/). The web app does not.`,
        },
  );

  const ytdlpPath = deps.env.YTDLP_PATH || "yt-dlp";
  const ytdlp = deps.version(ytdlpPath, ["--version"]);
  out.push(
    ytdlp === pinned
      ? { name: "yt-dlp", ok: true, required: false, detail: ytdlp }
      : {
          name: "yt-dlp",
          ok: false,
          required: false,
          detail: `${ytdlp ? `${ytdlp} found, ${pinned} pinned` : "not found"}: TikTok collection needs it, the web app does not. Install it with: ${install}`,
        },
  );
  return out;
}
