# Viewtally

Viewtally follows short-form video on TikTok, Instagram and Facebook. You add accounts or single video links, and a collector reads their views, likes, comments, shares and saves every few hours. The web app shows the results: an overview with charts, every video and every account in sortable tables, collections, creators with an optional per-view bonus program, and a team with roles.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="The overview: views, engagement, likes, comments, shares and saves for the selected days, above a daily views chart" src="docs/screenshots/overview-light.png">
</picture>

<img alt="A short tour: the overview, All Accounts sorted by views, one account's detail pane, and the creators' monthly bonus ledger" src="docs/screenshots/demo.gif">

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/videos-dark.png">
        <img alt="All Videos: every tracked video in a sortable table" src="docs/screenshots/videos-light.png">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/account-detail-dark.png">
        <img alt="One account's detail pane: its totals and a daily chart" src="docs/screenshots/account-detail-light.png">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/accounts-dark.png">
        <img alt="All Accounts: every tracked account with its totals and posting activity" src="docs/screenshots/accounts-light.png">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/creators-dark.png">
        <img alt="Creators: each creator's views and bonus for one month" src="docs/screenshots/creators-light.png">
      </picture>
    </td>
  </tr>
</table>

It runs on infrastructure you own: a Supabase project for the database and sign-in, a web host for the app (Vercel or any Node host), and a scheduler for the collector (a cron line on any machine, or the GitHub Actions workflow in this repository).

> **Status: early.** This was built for one team's own use and has not had many outside users yet. Expect rough edges, and please open an issue when you find one.

## Quick start

You need [Bun](https://bun.sh) 1.3 or newer, the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), and an empty [Supabase project](https://supabase.com/dashboard/new). The free plan is enough. Then, from this folder:

```sh
bun install
bun run setup
```

The setup asks for a Supabase [personal access token](https://supabase.com/dashboard/account/tokens), lets you pick the project, and then:

- applies the database migration,
- exposes the `tracking` schema, turns off public sign-ups, and sets the sign-in URLs,
- writes `.env` with the project's URL and keys, plus generated `CRON_SECRET` and `TRACKING_WARM_SECRET`,
- creates your user and first workspace and writes `PLATFORM_OPERATOR_USER_IDS` and `WORKSPACE_ID`.

It asks for the database password with hidden input; press Enter to skip it and the Supabase CLI signs in with a temporary role instead. It never prints a secret, keeps any value you already set in `.env` (`--force` replaces them), and is safe to run again. `bun run setup --dry-run` shows the plan without contacting anything. Without a terminal, pass everything up front:

```sh
SUPABASE_ACCESS_TOKEN=... bun run setup --yes --project-ref=<ref> --email=you@example.com --workspace="My Workspace"
```

Then run `bun run dev`, open http://localhost:8080 and sign in with your email.

### Try it with demo data

To look around before tracking anything real, run everything locally against fictional creators and videos. This needs Bun, the Supabase CLI and a running Docker engine, and it does not touch a hosted project. Run `bun install` first if you have not.

1. Start the local stack and print its address and keys:

   ```sh
   supabase start
   supabase status
   ```

   The first start downloads the Supabase images and takes a few minutes. The stack uses ports 54321 to 54324; if another local Supabase project already holds them, stop that one first (`supabase stop` in its folder) or change the ports and `project_id` in `supabase/config.toml`.

2. Point `.env` at it. If you have no `.env` yet, create it with `cp .env.example .env`; if yours holds a hosted project's values, keep a copy first. From the `supabase status` output, `SUPABASE_URL` and `VITE_SUPABASE_URL` get the Project URL (`http://127.0.0.1:54321` by default), `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY` get the Publishable key (`sb_publishable_...`), and `SUPABASE_SERVICE_ROLE_KEY` gets the Secret key (`sb_secret_...`). `supabase status -o env` prints the same values as `API_URL`, `PUBLISHABLE_KEY` and `SECRET_KEY`. Older CLI versions show an anon key and a service_role key instead; they work the same way.

3. Create the demo user and workspace, then fill the workspace:

   ```sh
   bun scripts/bootstrap.ts --email=demo@example.com --workspace="Demo Workspace"
   bun run demo:seed
   ```

   The seed writes 56 days of readings for invented accounts, collections and a bonus program, ending a few minutes before you run it. It refuses any `SUPABASE_URL` that is not local. Running it again deletes every account, video, reading, collection, creator and cover in that workspace and writes fresh demo data, so do not run it against a local workspace you want to keep. Bootstrap also prints `PLATFORM_OPERATOR_USER_IDS` and `WORKSPACE_ID` lines; the demo works without setting either.

4. Run `bun run dev`, open http://localhost:8080 and sign in with `demo@example.com`. The local stack sends no real email: open Mailpit, the mail catcher at the Mailpit URL that `supabase status` prints (http://127.0.0.1:54324 by default), open the "Your sign-in link" message and click Sign in. The dev server's note that `VERCEL_OIDC_TOKEN` is not set is harmless locally.

5. When you are done, stop the stack with `supabase stop`. Docker keeps the database for the next `supabase start`; `supabase stop --no-backup` deletes it instead.

### Collect

TikTok needs no API key. Install the yt-dlp version the collector was tested with, then run it:

```sh
python3 -m pip install "yt-dlp[default,curl-cffi]==2026.10.26"
bun scripts/tracking/collect.ts --dry-run
bun scripts/tracking/collect.ts
```

For Instagram and Facebook, set `SCRAPECREATORS_API_KEY` in `.env` (a [ScrapeCreators](https://scrapecreators.com) key, paid per request). Then schedule the collector as described under [Schedule the collector](#7-schedule-the-collector).

### Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fkayahickindev%2Fviewtally&project-name=viewtally&repository-name=viewtally&env=VITE_SUPABASE_URL,VITE_SUPABASE_PUBLISHABLE_KEY,SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,SUPABASE_SERVICE_ROLE_KEY,PLATFORM_OPERATOR_USER_IDS,CRON_SECRET,TRACKING_WARM_SECRET&envDescription=Run%20bun%20run%20setup%20in%20a%20clone%20of%20this%20repository%20first%2C%20then%20copy%20each%20value%20from%20the%20.env%20file%20it%20wrote.&envLink=https%3A%2F%2Fgithub.com%2Fkayahickindev%2Fviewtally%23deploy)

Run `bun run setup` first, then paste the eight values the button asks for from your `.env`. Once the app is live, run `bun run setup --app-url=https://<your app>` so sign-in links reach it and the collector can warm its cache.

The default build deploys on any Vercel plan, including the free Hobby plan. On a plan that allows per-minute cron jobs, add `TRACKING_WARM_CRON=1` to the project's environment variables and redeploy to turn on the [warm cron](#8-deploy-the-web-app).

## How it collects data

Know what this does before you run it. You are responsible for using it within the terms of the platforms you track and the laws that apply to you.

- **TikTok** is read from public pages, the same ones a signed-out visitor sees. Account listings go through [yt-dlp](https://github.com/yt-dlp/yt-dlp) with browser impersonation. A single video is read with a plain page fetch that sends a browser user agent, and with yt-dlp when that fetch fails or shows no counts. The collector waits 1.5 to 3 seconds between TikTok requests.
- **Instagram and Facebook** are read only through the paid [ScrapeCreators](https://scrapecreators.com) API with your key. For an Instagram account with no linked Facebook page yet, it also searches Facebook's Ad Library through ScrapeCreators, by handle and then by display name, to find the creator's Facebook page, so that reels the creator shared to Facebook count toward the Instagram reel. An account with no match is searched again after 30 days.
- **How often**: a scheduled run starts every 3 hours and reads only what is due. TikTok videos posted in the last 7 days are read every 3 hours and every TikTok video every 12 hours. Instagram and Facebook videos from the last 7 days are read every 6 hours and those from the last 35 days every 12 hours; every Facebook video is read once a day and every Instagram video every 3 days.
- **It never signs in.** No cookies, logins, sessions, proxies or CAPTCHA solving. A read that fails is recorded as an error, and nothing tries to get around a block.
- **What it stores**: for each video, its link, caption, upload time, length, sound and its view, like, comment, share and save counts at every reading; for each account, its handle, and its follower count and other profile totals at every reading; and a copy of each video's cover image in a private storage bucket. It never downloads video files. History is kept; nothing is deleted automatically.

## Costs and limits

- **TikTok** reads public pages and costs nothing. With `SCRAPECREATORS_API_KEY` set, a few paid reads of one credit each fill the gaps: a tracked video that no public read found, and, only for accounts in a bonus program, exact counts where TikTok's page rounds them (videos at 1 million views or more, and at 10,000 or more in the days around day 30). Without the key, TikTok costs nothing at all.
- **Instagram and Facebook** go through ScrapeCreators, which charges credits per request. A run spends credits on each due account's profile and listing pages and on each video it reads on its own. See their pricing page for the price of a credit.
- The collector protects your balance with these limits, all configurable through the environment:

| Variable                   | Default | What it limits                                           |
| -------------------------- | ------- | -------------------------------------------------------- |
| `SC_CAP_TIKTOK`            | 200     | Credits one TikTok run may spend                         |
| `SC_CAP_INSTAGRAM`         | 1500    | Credits one Instagram run may spend                      |
| `SC_CAP_FACEBOOK`          | 800     | Credits one Facebook run may spend                       |
| `SC_CAP_INSTAGRAM_CATCHUP` | 600     | Credits one Instagram catch-up run may spend             |
| `SC_MAX_CREDITS`           | unset   | One cap for every platform run, replacing the four above |
| `SC_DAILY_CREDIT_BUDGET`   | 2500    | Credits all runs together may spend in any 24 hours      |
| `SC_CREDIT_FLOOR`          | 5000    | Balance below which paid reads stop; 0 means never stop  |

To track more accounts, raise the caps and the daily budget together, and keep the floor at a balance you are comfortable holding. `--dry-run` shows what the next run would spend. The overview's freshness note tells you when an account fell behind. Each run also records a `collector-health` row in `tracking.sync_runs` and prints the same findings to its log; a line starting with `ALERT:` means data is more than a day late or the credit balance fell under the floor.

- **Supabase**: the database holds one row per video per reading and one per video per day, so storage grows with videos tracked times days. The free plan is enough to start.
- **Hosting**: one small web app, plus the optional warm cron.

## How it fits together

- **Web app** (`src/`). A TanStack Start app with React, Tailwind and shadcn/ui components. Pages live in `src/routes/_app/tracking`, and the data API they call lives in `src/routes/api/v1`. The API computes every number from the database with the engine in `src/lib/tracking/api` and caches answers in the database, keyed on a data version that moves whenever tracking data changes.
- **Sign-in**. Supabase Auth with an emailed magic link. Accounts are invite-only: a workspace owner invites people from Settings > Team, and each person gets the role Admin, Member or Viewer.
- **Database** (`supabase/`). One baseline migration with three schemas: `public` (workspaces and members), `tracking` (creators, accounts, videos, snapshots, daily rollups, collections, payouts, collector runs) and `tracking_cache`. `supabase/README.md` describes it in detail.
- **Collector** (`scripts/tracking/collect.ts`). Reads TikTok from public pages with yt-dlp and plain page fetches, which costs nothing, and reads Instagram and Facebook through the ScrapeCreators API, which costs credits. After each run it rolls snapshots up into daily rows, copies video covers into a private storage bucket, records a health row, and warms the web app's cache.
- **First reads** (`scripts/tracking/read-tracked.ts`). An optional companion that reads a newly tracked link within seconds instead of at the next collect.
- **Warm cron** (`/api/cron/tracking-warm`). Precomputes the busiest pages after the data changes. It is optional and off by default on Vercel (`TRACKING_WARM_CRON=1` at build time turns it on); the collector also warms after each run.

## Manual setup

The quick start does all of this for you. Use these steps if you would rather not create a Supabase access token, or want to see exactly what the setup changes.

### What you need

- [Bun](https://bun.sh) 1.3 or newer.
- The [Supabase CLI](https://supabase.com/docs/guides/cli) and a Supabase project.
- Python 3.10 or newer for yt-dlp, on the machine that runs the collector.
- A [ScrapeCreators](https://scrapecreators.com) API key if you want Instagram or Facebook. TikTok works without one.
- A web host. The build targets Vercel by default and can target a plain Node server.
- Docker, only for the local Supabase stack: the demo data and the database tests.

### 1. Install

```sh
bun install
cp .env.example .env
```

Every setting is an environment variable. `.env.example` lists them all with a one-line note each. Bun loads `.env` automatically for every script.

### 2. Create the database

Create a Supabase project, then from this folder:

```sh
supabase link --project-ref <your-project-ref>
supabase db push
```

In the Supabase dashboard:

1. Under Data API settings, add `tracking` to the exposed schemas.
2. Under Authentication > Sign In / Providers, turn off new user sign-ups. The app is invite-only.
3. Under Authentication > URL Configuration, set the Site URL to your app's address and add `https://<your app>/auth` (and `http://localhost:8080/auth` for local work) to the redirect URLs.

Then fill in `.env` from Project Settings > API: `SUPABASE_URL` and `VITE_SUPABASE_URL` get the project URL, `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY` get the publishable key, and `SUPABASE_SERVICE_ROLE_KEY` gets the service role key. Keep the service role key on servers only.

### 3. Create the first user and workspace

```sh
bun scripts/bootstrap.ts --email=you@example.com --workspace="My Workspace"
```

This creates your user (already confirmed), the workspace, and your owner membership. It is safe to run again. It prints two lines to act on:

- `PLATFORM_OPERATOR_USER_IDS=<your user id>`: set it on the web host so your workspace can invite teammates.
- `WORKSPACE_ID=<id>`: when this is unset, the collector and the other scripts use the oldest workspace. Any member can create another workspace in the app; when more than one exists the scripts keep using the oldest and print a warning, so set `WORKSPACE_ID` to choose one explicitly.

Add `--invite` to send Supabase's invite email instead of creating a confirmed user.

### 4. Run the app locally

```sh
bun run dev
```

Open http://localhost:8080. The root page sends you to sign-in or to the overview. Enter your email, open the link in the email, and you land in your workspace.

### 5. Add what you want to track

- **Accounts**: on All Accounts, use Track Accounts and paste profile links or handles. Every video an account posts is tracked.
- **Single videos**: on All Videos, use Track Videos and paste video links.
- **Creators and bonuses**: the Creators page runs one bonus program per workspace. Each video earns the single highest view milestone it reaches within a window after posting, and the page builds a monthly bonus ledger you can download as CSV. Its last three columns say how each line was read (`reading_method`), whether its day-30 count is unconfirmed, and whether its window is still open. There are no default terms. The program is a row in `tracking.creator_groups` that you create once, in the Supabase SQL editor, with your own numbers:

  ```sql
  insert into tracking.creator_groups (workspace_id, name, currency, bonus_window_days, milestones)
  values ('<workspace id>', 'Creator bonus', 'USD', 30,
          '[{"views": 10000, "cents": 1000}, {"views": 100000, "cents": 5000}]');
  ```

  After that, workspace owners add creators and link their accounts on the Creators page.

### 6. Install yt-dlp and run the collector

The collector checks for one exact yt-dlp version, the one it was tested with (`YTDLP_VERSION` in `scripts/tracking/collect.ts`), with curl-cffi for browser impersonation:

```sh
python3 -m pip install "yt-dlp[default,curl-cffi]==2026.10.26"
```

If yt-dlp is not on the `PATH`, set `YTDLP_PATH`. Then:

```sh
bun scripts/tracking/collect.ts --dry-run       # what it would read and the credit budget; writes nothing
bun scripts/tracking/collect.ts                 # read what is due now
bun scripts/tracking/collect.ts --mode=full     # read every video once, for the first fill
```

`--platforms=tiktok` limits a run to one or more platforms. Without `SCRAPECREATORS_API_KEY`, Instagram and Facebook are skipped.

Other scripts for running by hand:

- `bun scripts/tracking/rollup-daily.ts` rebuilds the daily rows from every snapshot.
- `bun scripts/tracking/cache-thumbnails.ts` copies missing video covers.
- `bun scripts/tracking/read-tracked.ts` watches for newly tracked links and reads them within seconds. Run it under a process supervisor, or with `--once` from cron. Run it on the same machine as the collector: it detects a running collect through a local lock file, and on another machine both could spend ScrapeCreators credits at the same time.

### 7. Schedule the collector

The collector is built to run every 3 hours at 20 minutes past the hour, New York time: 02:20, 05:20, 08:20, 11:20, 14:20, 17:20, 20:20 and 23:20. Each run decides per platform what is due, so extra runs read nothing new. Two runs never overlap on one machine.

**Option A: cron on any always-on machine.** For example, with `crontab -e`:

```
CRON_TZ=America/New_York
20 2-23/3 * * * cd /path/to/viewtally && bun scripts/tracking/collect.ts >> collect.log 2>&1
* * * * * cd /path/to/viewtally && bun scripts/tracking/read-tracked.ts --once >> read-tracked.log 2>&1
```

The second line is optional. If your cron does not support `CRON_TZ`, convert the hours to your machine's zone.

**Option B: GitHub Actions.** `.github/workflows/collect.yml` runs on that schedule once you set the repository variable `COLLECT_ENABLED` to `true` and add the repository secrets `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Until then scheduled runs are skipped and use no runner minutes. Add `SCRAPECREATORS_API_KEY` for Instagram and Facebook, and optionally `WORKSPACE_ID`, `APP_URL` and `TRACKING_WARM_SECRET`. Credit limits go in repository variables with the `SC_*` names. You can also start a run by hand from the Actions tab, for example with `--dry-run`. GitHub may start scheduled runs a few minutes late, which is fine.

### 8. Deploy the web app

**Vercel.** Import the repository, keep the build command `bun run build`, and set the environment variables from `.env.example` (everything under "Web app"). The build writes Vercel's output format directly and deploys on any plan.

On a plan that allows per-minute cron jobs (Hobby allows only daily ones), set `TRACKING_WARM_CRON=1` in the project's environment and redeploy: the build then registers a cron that calls `/api/cron/tracking-warm` every minute, and `CRON_SECRET` must be set so Vercel can call it. Without the cron, pages still show current numbers: the collector warms the cache after each run, and a page whose data changed without a warm shows the previous numbers for a few seconds while it refreshes itself. What you lose is speed on the first visit after a new UTC day or a new deployment, which is computed on request instead of read from the cache.

**Any Node host.** Build with `NITRO_PRESET=node-server bun run build` and start with `node .output/server/index.mjs` (it listens on `PORT`, default 3000).

The shared response cache keys on the Vercel deployment id. On another host it stays off against a hosted Supabase database: every page is computed on request, and the warms have nothing to do. The app works the same, only slower on large workspaces. Against a database that is not on `supabase.co`, such as a self-hosted Supabase, set `API_CACHE_BUILD` to a new value for each build to turn the cache on, and call the warm route every minute from any scheduler:

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<your app>/api/cron/tracking-warm
```

Once deployed, set `APP_URL` and `TRACKING_WARM_SECRET` for the collector (the same `TRACKING_WARM_SECRET` as on the web host) so each run warms the app.

## Development

```sh
bun run lint        # ESLint and Prettier, zero warnings
bun run typecheck
bun run test        # unit and route tests
bun run build
```

`.github/workflows/ci.yml` runs the same four on every pull request. The database tests need Docker:

```sh
supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
supabase db reset   # only if the stack holds demo or other data: it deletes it
supabase test db
LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/api/day30.integration.test.ts
```

`.github/workflows/db.yml` does this in CI. Integration suites skip unless `LOCAL_SUPABASE_TESTS=1`; the other variables under "Tests only" in `.env.example` (`LOCAL_API_URL`, `LOCAL_DB_CONTAINER`, `SCRAPECREATORS_BASE_URL`, `LIVE_TIKTOK_URL`, `SHOW_OUTPUT`, `GOLDEN_UPDATE`) tune them. After a schema change, `bun run db:types` regenerates `src/integrations/supabase/types.ts` from the local stack. [CONTRIBUTING.md](CONTRIBUTING.md) covers the checks, the local stack and the screenshots in more detail.

To report a security problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
