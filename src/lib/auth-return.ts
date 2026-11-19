// Where to send someone after sign-in: the page they were on when
// the session ended. Only same-origin app paths are accepted, so a crafted
// ?redirect= can never send a user off-site. The magic link opens /auth again,
// so the path also survives that round trip in localStorage.
const KEY = "vt.auth-return";

export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) return null;
  // Control, whitespace and backslash characters: a browser reads "/\t/x" as "//x".
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\x00-\x20\x7f\\]/.test(raw) || /^\/auth(\/|\?|$)/i.test(raw)) return null;
  return raw;
}

export function rememberReturnPath(raw: unknown) {
  const path = safeReturnPath(raw);
  try {
    // An invalid value clears any older path, so it never carries to the next person.
    if (path) localStorage.setItem(KEY, path);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: sign-in still works and lands on the default page.
  }
}

/** On sign-out, so a shared browser never hands the next person this one's page. */
export function clearReturnPath() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Ignore
  }
}

export function takeReturnPath(raw: unknown): string | null {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(KEY);
    localStorage.removeItem(KEY);
  } catch {
    // Ignore
  }
  return safeReturnPath(raw) ?? safeReturnPath(stored);
}
