#!/usr/bin/env bun
// Captures the README screenshots and the demo GIF from the app running
// locally against the demo data (`bun run demo:seed`), in light and dark.
//
//   bun scripts/demo-capture.ts [--app=http://localhost:8080] [--out=docs/screenshots] [--only=shots|gif]
//
// It signs in as demo@example.com with a magic link minted by the local auth
// admin API (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env; the link is
// never printed), so it refuses anything but a local stack. Screenshots are
// 1792x1120 at 2x. The Overview's KPI strip, its three Most Viral cards and All
// Accounts' default columns scroll sideways by design on narrower windows; the
// viral cards need about 1780 px to show whole. The GIF and MP4 are made from
// Playwright's recording with ffmpeg (FFMPEG, else ffmpeg on the PATH).
//
// The Overview and the account detail pane are shown over the 30 days ending
// yesterday, picked with their own date range calendars: the default ranges
// end today, a partial day whose dip reads as a decline. The pane's divider is
// dragged so its KPI row shows the six range cards whole and stops in the gap
// before Followers, which scroll in from the right by design; at its default
// width the pane shows three cards and cuts a column of the list.
//
// Every shot waits for the page to settle (no skeleton, spinner or toast,
// charts drawn) and fails if the page shows an error, an empty table or an
// email address, or if the browser logs an error. No selector names the
// product, so a rename needs no change here.

import { execFile } from "child_process";
import { mkdir, mkdtemp, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { THEME_STORAGE_KEY } from "../src/lib/theme";
import { addDays } from "../src/lib/shared/day-math";
import { formatDate, toDay } from "../src/lib/tracking/format";
import { overviewDefaultRange } from "../src/lib/tracking/url-state";
import { serviceClient, serviceRoleKey, supabaseUrl } from "./tracking/service-client";

const VIEWPORT = { width: 1792, height: 1120 };
const EMAIL = "demo@example.com";
const GIF_MAX_BYTES = 6 * 1024 * 1024;
const execFileAsync = promisify(execFile);

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((a) => a.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
}

const APP = (arg("app") ?? "http://localhost:8080").replace(/\/$/, "");
const OUT = arg("out") ?? "docs/screenshots";
const ONLY = arg("only");
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";

type Scheme = "light" | "dark";

/** A magic link for the demo user, straight from the local auth admin API. */
async function signInLink(): Promise<string> {
  const url = supabaseUrl();
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host))
    throw new Error(`refusing to mint a sign-in link on ${host}: SUPABASE_URL is not local`);
  const client = serviceClient(await serviceRoleKey());
  const { data, error } = await client.auth.admin.generateLink({
    type: "magiclink",
    email: EMAIL,
    options: { redirectTo: `${APP}/auth` },
  });
  if (error) throw new Error(`magic link: ${error.message}`);
  return data.properties.action_link;
}

/** A signed-in browser state: the session lives in localStorage. */
async function signedInState(browser: Browser) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  const page = await ctx.newPage();
  await page.goto(await signInLink());
  await page.waitForURL(/\/tracking/, { timeout: 60_000 });
  await settle(page);
  const state = await ctx.storageState();
  await ctx.close();
  return state;
}

async function newContext(
  browser: Browser,
  state: Awaited<ReturnType<BrowserContext["storageState"]>>,
  scheme: Scheme,
  extra: Parameters<Browser["newContext"]>[0] = {},
) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    storageState: state,
    colorScheme: scheme,
    ...extra,
  });
  // The app keeps its scheme in localStorage (src/lib/theme.tsx).
  await ctx.addInitScript(
    ([key, t]) => {
      try {
        window.localStorage.setItem(key, t);
      } catch {
        /* storage blocked: the app stays light */
      }
    },
    [THEME_STORAGE_KEY, scheme] as const,
  );
  return ctx;
}

/** Fails the run on anything the browser logs as an error. */
function watchErrors(page: Page, errors: string[]) {
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`page: ${e.message}`));
  page.on("response", (r) => {
    if (r.url().includes("/api/") && r.status() >= 400)
      errors.push(`api ${r.status()}: ${new URL(r.url()).pathname}`);
  });
}

/** Waits until no skeleton, spinner or toast is on the page. */
async function ready(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '.animate-pulse, .animate-spin, [aria-busy="true"], [data-sonner-toast]',
      ),
    undefined,
    { timeout: 60_000 },
  );
}

/** Waits until nothing is loading, toasting or animating. */
async function settle(page: Page, extraMs = 0) {
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '.animate-pulse, .animate-spin, [aria-busy="true"], [data-sonner-toast]',
      ),
    undefined,
    { timeout: 60_000 },
  );
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
  // Recharts draws its lines over 1.5 s.
  await page.waitForTimeout(1800 + extraMs);
}

/** What a shot must never show. */
async function check(page: Page, name: string, errors: string[]) {
  const text = await page.evaluate(() => document.body.innerText);
  const problems: string[] = [];
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) problems.push("an email address is visible");
  // Every list's empty and error state is an EmptyState (data-testid empty-none,
  // empty-filters or empty-error), whatever its wording.
  const empty = await page.locator('[data-testid^="empty-"]').count();
  if (empty) problems.push(`${empty} empty or error state(s) on the page`);
  for (const phrase of [
    "Something went wrong",
    "Couldn't",
    "Failed to",
    "Nothing matches",
    "No results",
    "No videos",
    "No accounts",
    "No creators",
    "Try again",
    "Loading",
  ])
    if (text.includes(phrase)) problems.push(`the page says "${phrase}"`);
  if (errors.length) problems.push(...errors);
  if (problems.length) throw new Error(`${name}: ${problems.join("; ")}`);
}

/** The ISO week (2026-W42) holding the 15th of last month: the newest month with closed windows. */
function lastMonthWeek(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** "October 2026": last month, as the Creators page names its card. */
function lastMonthName(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toLocaleDateString(
    "en-US",
    { month: "long", year: "numeric", timeZone: "UTC" },
  );
}

/** A range button, labelled with its range ("10/19/2026 - 11/17/2026"). */
const rangeButton = (page: Page | Locator, r: { from: string; to: string }) =>
  page.getByRole("button", { name: `${formatDate(r.from)} - ${formatDate(r.to)}`, exact: true });

/** Clicks `day` on an open range calendar, moving one month at a time until it shows. */
async function pickDay(cal: Locator, day: string) {
  const cell = cal.locator(`td[data-day="${day}"]:not([data-outside]) button`);
  for (let i = 0; i < 3 && !(await cell.count()); i++) {
    const shown = await cal
      .locator("td[data-day]:not([data-outside])")
      .first()
      .getAttribute("data-day");
    const label = shown && day < shown ? /previous month/i : /next month/i;
    await cal.getByRole("button", { name: label }).click();
  }
  await cell.click();
}

/**
 * Sets a range filter to the 30 days ending yesterday with its own calendar
 * (the range is not in the URL): Reset, the first day, the last day, Apply.
 * The default ranges end today, a partial day whose dip reads as a decline.
 */
async function throughYesterday(page: Page, trigger: Locator) {
  const today = toDay(new Date());
  const range = { from: addDays(today, -30), to: addDays(today, -1) };
  await trigger.click();
  // The popover the trigger opens: the Overview's and the pane's calendars differ.
  const cal = page.locator(`[id="${await trigger.getAttribute("aria-controls")}"]`);
  await cal.getByRole("button", { name: "Reset", exact: true }).click();
  await pickDay(cal, range.from);
  await pickDay(cal, range.to);
  await cal.getByRole("button", { name: "Apply", exact: true }).click();
  await rangeButton(page, range).waitFor();
  await page.mouse.move(VIEWPORT.width - 4, 4);
  await settle(page);
}

/** The Overview's range, from its default of the last 7 days. */
const overviewThroughYesterday = (page: Page) =>
  throughYesterday(page, rangeButton(page, overviewDefaultRange(toDay(new Date()))));

/** The open account pane's range, the first button in its range bar. */
const paneThroughYesterday = (page: Page) =>
  throughYesterday(page, page.getByTestId("account-range-bar").getByRole("button").first());

/** The account the detail shot opens: the first row of All Accounts sorted by views. */
async function openTopAccount(page: Page) {
  const row = page.locator("tbody tr").first();
  await row.locator("td").nth(1).click();
  await page.mouse.move(VIEWPORT.width - 4, 4);
  await settle(page, 400);
}

/**
 * Drags the pane's divider so the KPI row ends in the gap after its sixth card
 * (Saves): every range card shows whole and no sliver of Followers peeks in.
 * The list on the left must then end at a column's edge, not through its text.
 */
async function fitPane(page: Page) {
  const divider = page.locator('[role="separator"]').first();
  const box = await divider.boundingBox();
  if (!box) throw new Error("account detail: no pane divider to drag");
  const strip = await page.getByTestId("account-kpis").evaluate((el) => {
    const s = el.getBoundingClientRect();
    const [, , , , , sixth, seventh] = [...el.children].map((c) => c.getBoundingClientRect());
    return { width: el.clientWidth, end: sixth.right - s.left, next: seventh.left - s.left };
  });
  const x = box.x + box.width / 2 + strip.width - Math.round((strip.end + strip.next) / 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  await page.mouse.move(VIEWPORT.width - 4, 4);
  await settle(page);
  const edge = (await divider.boundingBox())!.x;
  const cut = await page.evaluate((edge) => {
    const th = [...document.querySelectorAll("thead th")]
      .map((t) => t.getBoundingClientRect())
      .find((r) => r.left <= edge && r.right > edge);
    return th ? Math.min(edge - th.left, th.right - edge) : 0;
  }, edge);
  if (cut > 12)
    throw new Error(
      `account detail: the divider at ${edge}px cuts a column ${cut}px from its edge`,
    );
}

const SHOTS: Array<{ name: string; path: string; then?: (page: Page) => Promise<void> }> = [
  { name: "overview", path: "/tracking", then: overviewThroughYesterday },
  { name: "accounts", path: "/tracking/accounts?sort=views" },
  { name: "videos", path: "/tracking/videos?sort=views" },
  {
    name: "account-detail",
    path: "/tracking/accounts?sort=views",
    then: async (page) => {
      await openTopAccount(page);
      await paneThroughYesterday(page);
      await fitPane(page);
    },
  },
  { name: "creators", path: `/tracking/creators/all-creators?week=${lastMonthWeek()}` },
];

async function screenshots(
  browser: Browser,
  state: Awaited<ReturnType<BrowserContext["storageState"]>>,
) {
  for (const scheme of ["light", "dark"] as const) {
    const ctx = await newContext(browser, state, scheme, { deviceScaleFactor: 2 });
    for (const shot of SHOTS) {
      const page = await ctx.newPage();
      const errors: string[] = [];
      watchErrors(page, errors);
      await page.goto(`${APP}${shot.path}`);
      await settle(page);
      if (shot.then) await shot.then(page);
      await page.mouse.move(VIEWPORT.width - 4, 4);
      await check(page, `${shot.name} (${scheme})`, errors);
      const file = join(OUT, `${shot.name}-${scheme}.png`);
      await page.screenshot({ path: file });
      console.log(`wrote ${file}`);
      await page.close();
    }
    await ctx.close();
  }
}

/** Overview, then an account's detail, then the creators' bonus ledger. */
async function demoGif(
  browser: Browser,
  state: Awaited<ReturnType<BrowserContext["storageState"]>>,
) {
  const dir = await mkdtemp(join(tmpdir(), "demo-capture-"));
  try {
    // Warm every read the recording makes, so nothing loads on camera.
    const warm = await newContext(browser, state, "light");
    const warmPage = await warm.newPage();
    for (const shot of SHOTS) {
      await warmPage.goto(`${APP}${shot.path}`);
      await settle(warmPage, -1000);
      if (shot.then) await shot.then(warmPage);
    }
    await warm.close();

    const ctx = await newContext(browser, state, "light", {
      recordVideo: { dir, size: VIEWPORT },
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    watchErrors(page, errors);
    const opened = Date.now();
    const at = () => (Date.now() - opened) / 1000;
    // Stretches of the raw recording to drop: from each click until the new
    // page has rendered, so the cut lands on finished pages and no skeleton
    // reaches the GIF.
    const cuts: Array<[number, number]> = [];
    const step = async (action: () => Promise<unknown>, holdMs: number) => {
      const from = at();
      await action();
      await page.mouse.move(VIEWPORT.width - 4, 4);
      await ready(page);
      cuts.push([Math.max(from - 0.05, 0), at() + 0.1]);
      await page.waitForTimeout(holdMs);
    };
    await page.goto(`${APP}/tracking`);
    await settle(page);
    await overviewThroughYesterday(page);
    const start = at();
    await page.waitForTimeout(2400);
    await step(() => page.getByRole("link", { name: "All Accounts" }).click(), 900);
    await step(() => page.locator("th").filter({ hasText: "Total Views" }).first().click(), 1000);
    await step(() => page.locator("tbody tr").first().locator("td").nth(1).click(), 0);
    // Cut away: the pane's range moves to end yesterday and its divider to fit the cards.
    await step(async () => {
      await paneThroughYesterday(page);
      await fitPane(page);
    }, 3000);
    await step(() => page.getByRole("link", { name: "Creator Groups" }).click(), 1300);
    await step(() => page.getByText(lastMonthName(), { exact: true }).first().click(), 2600);
    const end = at();
    await check(page, "demo recording", errors);
    const video = page.video();
    await ctx.close();
    const raw = await video!.path();

    const keep = [
      `gte(t,${start.toFixed(2)})`,
      `lte(t,${end.toFixed(2)})`,
      ...cuts.map(([a, b]) => `not(between(t,${a.toFixed(2)},${b.toFixed(2)}))`),
    ].join("*");
    const mp4 = join(OUT, "demo.mp4");
    const gif = join(OUT, "demo.gif");
    await execFileAsync(FFMPEG, [
      "-y",
      "-loglevel",
      "error",
      "-i",
      raw,
      "-vf",
      `select='${keep}',setpts=N/FRAME_RATE/TB,fps=30,scale=1440:-2:flags=lanczos`,
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "22",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-an",
      mp4,
    ]);
    for (const [width, fps] of [
      [1100, 12],
      [960, 10],
      [800, 10],
    ] as const) {
      await execFileAsync(FFMPEG, [
        "-y",
        "-loglevel",
        "error",
        "-i",
        mp4,
        "-vf",
        `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
        gif,
      ]);
      if ((await stat(gif)).size <= GIF_MAX_BYTES) break;
    }
    console.log(
      `wrote ${mp4} (${(await stat(mp4)).size} bytes) and ${gif} (${(await stat(gif)).size} bytes)`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    const state = await signedInState(browser);
    if (ONLY !== "gif") await screenshots(browser, state);
    if (ONLY !== "shots") await demoGif(browser, state);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
