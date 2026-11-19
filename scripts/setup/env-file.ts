// Reads and merges a dotenv file line by line, so every comment, blank line and
// variable the setup does not manage stays exactly where it was. Values are
// never returned in a report, only names, so a caller can print the report.

import { chmodSync, writeFileSync } from "node:fs";

/**
 * Writes a file only its owner can read: .env holds the service role key.
 * writeFileSync's mode applies only when it creates the file, so an existing
 * file is set to 0600 after the write as well.
 */
export function writePrivateFile(path: string, text: string): void {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export type EnvUpdate =
  | { kind: "value"; value: string }
  /** Generated secrets: filled when empty, never replaced, even with force. */
  | { kind: "fill"; value: string }
  /** A comma-separated list (PLATFORM_OPERATOR_USER_IDS): the item is added. */
  | { kind: "list-add"; value: string };

/**
 * set: written (was empty or missing). unchanged: already this value, or a
 * generated secret that already has one.
 * kept: a different value the user set stays (pass force to replace it).
 * replaced: a different value was replaced because of force.
 */
export type EnvAction = "set" | "unchanged" | "kept" | "replaced";

export interface EnvReportLine {
  name: string;
  action: EnvAction;
}

const LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/;

/** The value part of `NAME=value`: surrounding quotes and a trailing comment removed. */
export function parseEnvValue(raw: string): string {
  const text = raw.trim();
  const quote = text[0];
  if ((quote === '"' || quote === "'") && text.length > 1) {
    const end = text.indexOf(quote, 1);
    if (end > 0) return text.slice(1, end);
  }
  return text.slice(0, commentStart(text)).trim();
}

/** Where an unquoted value's trailing comment starts (`#` first, or after a space). */
function commentStart(text: string): number {
  if (text.startsWith("#")) return 0;
  const hash = text.search(/\s#/);
  return hash >= 0 ? hash : text.length;
}

/** Every uncommented `NAME=value` in the file. A later duplicate wins, as dotenv does. */
export function readEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) values.set(m[2], parseEnvValue(m[4]));
  }
  return values;
}

function listItems(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function decide(
  current: string | undefined,
  update: EnvUpdate,
  force: boolean,
): { action: EnvAction; value: string } {
  const cur = current ?? "";
  if (update.kind === "list-add") {
    const items = listItems(cur);
    if (items.includes(update.value)) return { action: "unchanged", value: cur };
    return { action: "set", value: [...items, update.value].join(",") };
  }
  if (cur === "") return { action: "set", value: update.value };
  // A generated secret that is already there is simply in place.
  if (cur === update.value || update.kind === "fill") return { action: "unchanged", value: cur };
  if (!force) return { action: "kept", value: cur };
  return { action: "replaced", value: update.value };
}

/**
 * Applies the updates to `text`. A variable already in the file is rewritten in
 * place (the last occurrence, the one dotenv reads); a missing one is appended.
 */
export function mergeEnv(
  text: string,
  updates: ReadonlyArray<readonly [string, EnvUpdate]>,
  options: { force?: boolean } = {},
): { text: string; report: EnvReportLine[] } {
  const lines = text.split("\n");
  const lastIndex = new Map<string, number>();
  lines.forEach((line, i) => {
    const m = LINE.exec(line.replace(/\r$/, ""));
    if (m) lastIndex.set(m[2], i);
  });
  const current = readEnv(text);
  const report: EnvReportLine[] = [];
  const appended: string[] = [];
  for (const [name, update] of updates) {
    const { action, value } = decide(current.get(name), update, options.force ?? false);
    report.push({ name, action });
    if (action === "unchanged" || action === "kept") continue;
    current.set(name, value);
    const at = lastIndex.get(name);
    if (at === undefined) {
      appended.push(`${name}=${value}`);
      lastIndex.set(name, -1);
      continue;
    }
    if (at === -1) {
      appended[appended.findIndex((l) => l.startsWith(`${name}=`))] = `${name}=${value}`;
      continue;
    }
    const cr = lines[at].endsWith("\r") ? "\r" : "";
    const m = LINE.exec(lines[at].replace(/\r$/, ""))!;
    const raw = m[4];
    const quoted = /^\s*["']/.test(raw);
    const comment = quoted ? "" : raw.slice(commentStart(raw)).trimStart();
    // An empty value keeps no space after "=": `A= # note` becomes `A=v # note`.
    const sep = !quoted && commentStart(raw) === 0 ? m[3].trimEnd() : m[3];
    lines[at] = `${m[1]}${name}${sep}${value}${comment ? ` ${comment}` : ""}${cr}`;
  }
  let out = lines.join("\n");
  if (appended.length) {
    if (out.length && !out.endsWith("\n")) out += "\n";
    out += appended.join("\n") + "\n";
  }
  return { text: out, report };
}
