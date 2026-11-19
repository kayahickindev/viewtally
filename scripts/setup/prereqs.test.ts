// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkPrereqs, compareVersions, pinnedYtDlpVersion, type PrereqDeps } from "./prereqs";

const collectSource = readFileSync(join(__dirname, "../tracking/collect.ts"), "utf8");
const pinned = pinnedYtDlpVersion(collectSource);

function deps(over: Partial<PrereqDeps> = {}): PrereqDeps {
  return {
    bunVersion: "1.3.14",
    which: (p) => `/usr/bin/${p}`,
    version: (p) => (p === "python3" ? "Python 3.12.1" : pinned),
    collectSource,
    env: {},
    ...over,
  };
}

describe("prerequisites", () => {
  it("reads the pinned yt-dlp version from collect.ts without running it", () => {
    expect(pinned).toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
    expect(() => pinnedYtDlpVersion("nothing here")).toThrow(/YTDLP_VERSION/);
  });

  it("compares versions numerically", () => {
    expect(compareVersions("1.3.14", "1.3.0")).toBe(1);
    expect(compareVersions("3.9.18", "3.10.0")).toBe(-1);
    expect(compareVersions("1.3", "1.3.0")).toBe(0);
  });

  it("passes when everything is installed", () => {
    expect(checkPrereqs(deps()).every((r) => r.ok)).toBe(true);
  });

  it("stops on a missing Supabase CLI or old Bun, with how to get them", () => {
    const r = checkPrereqs(deps({ bunVersion: "1.1.0", which: () => null }));
    const bun = r.find((x) => x.name === "bun")!;
    const cli = r.find((x) => x.name === "supabase CLI")!;
    expect(bun).toMatchObject({ ok: false, required: true });
    expect(bun.detail).toMatch(/bun upgrade/);
    expect(cli).toMatchObject({ ok: false, required: true });
    expect(cli.detail).toMatch(/brew install supabase\/tap\/supabase/);
  });

  it("only warns about python3 and yt-dlp, and names the exact install command", () => {
    const r = checkPrereqs(deps({ version: () => null }));
    const py = r.find((x) => x.name === "python3")!;
    const yt = r.find((x) => x.name === "yt-dlp")!;
    expect(py).toMatchObject({ ok: false, required: false });
    expect(yt).toMatchObject({ ok: false, required: false });
    expect(yt.detail).toContain(`python3 -m pip install "yt-dlp[default,curl-cffi]==${pinned}"`);
  });

  it("flags a yt-dlp other than the pinned one and honours YTDLP_PATH", () => {
    const seen: string[] = [];
    const r = checkPrereqs(
      deps({
        env: { YTDLP_PATH: "/opt/yt-dlp" },
        version: (p) => {
          seen.push(p);
          return p === "python3" ? "Python 3.12.1" : "2020.01.01";
        },
      }),
    );
    expect(seen).toContain("/opt/yt-dlp");
    expect(r.find((x) => x.name === "yt-dlp")!.detail).toMatch(/2020\.01\.01 found/);
  });
});
