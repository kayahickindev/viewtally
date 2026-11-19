// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeEnv, parseEnvValue, readEnv, writePrivateFile } from "./env-file";

const example = readFileSync(join(__dirname, "../../.env.example"), "utf8");

describe("parseEnvValue", () => {
  it("strips quotes, spaces and trailing comments", () => {
    expect(parseEnvValue("abc")).toBe("abc");
    expect(parseEnvValue("  abc  ")).toBe("abc");
    expect(parseEnvValue('"a b # c"')).toBe("a b # c");
    expect(parseEnvValue("'x'")).toBe("x");
    expect(parseEnvValue("abc # note")).toBe("abc");
    expect(parseEnvValue("# note")).toBe("");
    expect(parseEnvValue("")).toBe("");
  });
});

describe("readEnv", () => {
  it("reads uncommented assignments, export prefixes and the last duplicate", () => {
    const env = readEnv("# A=1\nA=2\nexport B=3\nA=4\n  C = 5\n");
    expect(Object.fromEntries(env)).toEqual({ A: "4", B: "3", C: "5" });
  });
});

describe("mergeEnv", () => {
  it("fills empty values in .env.example and keeps every other line as it was", () => {
    const { text, report } = mergeEnv(example, [
      ["SUPABASE_URL", { kind: "value", value: "https://x.supabase.co" }],
      ["CRON_SECRET", { kind: "fill", value: "c".repeat(64) }],
    ]);
    expect(readEnv(text).get("SUPABASE_URL")).toBe("https://x.supabase.co");
    expect(readEnv(text).get("CRON_SECRET")).toBe("c".repeat(64));
    expect(report).toEqual([
      { name: "SUPABASE_URL", action: "set" },
      { name: "CRON_SECRET", action: "set" },
    ]);
    const before = example.split("\n");
    const after = text.split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.filter((line, i) => line !== before[i]);
    expect(changed).toEqual([
      "SUPABASE_URL=https://x.supabase.co",
      `CRON_SECRET=${"c".repeat(64)}`,
    ]);
  });

  it("never replaces a value the user set unless forced, and reports it as kept", () => {
    const base = "SUPABASE_URL=https://mine.supabase.co\n";
    const update = [["SUPABASE_URL", { kind: "value", value: "https://new.supabase.co" }]] as const;
    const kept = mergeEnv(base, update);
    expect(kept.text).toBe(base);
    expect(kept.report).toEqual([{ name: "SUPABASE_URL", action: "kept" }]);
    const forced = mergeEnv(base, update, { force: true });
    expect(forced.text).toBe("SUPABASE_URL=https://new.supabase.co\n");
    expect(forced.report).toEqual([{ name: "SUPABASE_URL", action: "replaced" }]);
  });

  it("never rotates a generated secret, even when forced", () => {
    const base = "CRON_SECRET=old\n";
    const r = mergeEnv(base, [["CRON_SECRET", { kind: "fill", value: "new" }]], { force: true });
    expect(r.text).toBe(base);
    expect(r.report).toEqual([{ name: "CRON_SECRET", action: "unchanged" }]);
  });

  it("adds to a comma-separated list once", () => {
    const add = [["PLATFORM_OPERATOR_USER_IDS", { kind: "list-add", value: "u2" }]] as const;
    expect(mergeEnv("PLATFORM_OPERATOR_USER_IDS=\n", add).text).toBe(
      "PLATFORM_OPERATOR_USER_IDS=u2\n",
    );
    expect(mergeEnv("PLATFORM_OPERATOR_USER_IDS=u1\n", add).text).toBe(
      "PLATFORM_OPERATOR_USER_IDS=u1,u2\n",
    );
    const again = mergeEnv("PLATFORM_OPERATOR_USER_IDS=u1, u2\n", add);
    expect(again.text).toBe("PLATFORM_OPERATOR_USER_IDS=u1, u2\n");
    expect(again.report[0].action).toBe("unchanged");
  });

  it("appends a variable the file does not have, after a final newline", () => {
    expect(
      mergeEnv("# mine\nOTHER=1", [["APP_URL", { kind: "value", value: "https://a" }]]).text,
    ).toBe("# mine\nOTHER=1\nAPP_URL=https://a\n");
  });

  it("rewrites the last occurrence and keeps export prefixes, inline comments and CRLF", () => {
    const base = "A=\r\nexport A= # first\r\n";
    const r = mergeEnv(base, [["A", { kind: "value", value: "v" }]]);
    expect(r.text).toBe("A=\r\nexport A=v # first\r\n");
  });

  it("is idempotent: a second merge with the same updates changes nothing", () => {
    const updates = [
      ["SUPABASE_URL", { kind: "value", value: "https://x.supabase.co" }],
      ["CRON_SECRET", { kind: "fill", value: "s1" }],
      ["PLATFORM_OPERATOR_USER_IDS", { kind: "list-add", value: "u1" }],
      ["APP_URL", { kind: "value", value: "https://app.example.com" }],
    ] as const;
    const first = mergeEnv(example, updates);
    const second = mergeEnv(first.text, [
      ...updates.slice(0, 1),
      ["CRON_SECRET", { kind: "fill", value: "s2" }],
      ...updates.slice(2),
    ]);
    expect(second.text).toBe(first.text);
    expect(second.report.map((r) => r.action)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
      "unchanged",
    ]);
  });
});

describe.skipIf(process.platform === "win32")("writePrivateFile", () => {
  it("leaves .env readable by its owner only, also when it already existed with wider rights", () => {
    const dir = mkdtempSync(join(tmpdir(), "env-file-"));
    try {
      const fresh = join(dir, "fresh.env");
      writePrivateFile(fresh, "A=1\n");
      expect(statSync(fresh).mode & 0o777).toBe(0o600);

      const existing = join(dir, "existing.env");
      writeFileSync(existing, "A=1\n", { mode: 0o644 });
      expect(statSync(existing).mode & 0o777).toBe(0o644);
      writePrivateFile(existing, "SUPABASE_SERVICE_ROLE_KEY=x\n");
      expect(statSync(existing).mode & 0o777).toBe(0o600);
      expect(readFileSync(existing, "utf8")).toBe("SUPABASE_SERVICE_ROLE_KEY=x\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
