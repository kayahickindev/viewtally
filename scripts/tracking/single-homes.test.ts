// @vitest-environment node
// One service-role client for the tracking scripts (service-client.ts), and
// no script reads keys from anywhere but the environment.
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const DIR = __dirname;
const SELF = path.basename(__filename);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") files(p, out);
    } else if (/\.(ts|mjs|js|sh)$/.test(name) && name !== SELF) out.push(p);
  }
  return out;
}

const holders = (pattern: RegExp) =>
  files(DIR)
    .filter((f) => pattern.test(readFileSync(f, "utf8")))
    .map((f) => path.relative(DIR, f).split(path.sep).join("/"))
    .sort();

describe("one home for the service-role client", () => {
  it("no script reads a system keychain", () => {
    expect(holders(/find-generic-password/)).toEqual([]);
  });

  it("only service-client.ts builds a Supabase client", () => {
    expect(holders(/\bcreateClient\s*(<[^>]*>)?\s*\(/)).toEqual(["service-client.ts"]);
  });
});
