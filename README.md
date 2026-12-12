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

Host the app on Vercel or Node, store data in Supabase and schedule the collector with cron or GitHub Actions.

> **Early release.** Built for one team and lightly tested outside it. Please report rough edges in Issues.

## Quick start

Use [Bun](https://bun.sh) 1.3+, the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) and an empty [Supabase project](https://supabase.com/dashboard/new). For local sample data, skip hosted setup and [start the demo](#try-it-with-demo-data). For setup without a personal access token, follow [manual setup](#manual-setup).

```sh
bun install
bun run setup --dry-run  # offline preview
bun run setup
```

Choose the project with a [personal access token](https://supabase.com/dashboard/account/tokens). Enter the database password at the hidden prompt or press Enter for a temporary CLI role. Setup applies the migration, exposes `tracking`, disables public sign-ups, sets sign-in URLs and creates the user and workspace. It writes keys, `CRON_SECRET`, `TRACKING_WARM_SECRET`, `PLATFORM_OPERATOR_USER_IDS` and `WORKSPACE_ID` to `.env` without printing secrets. Reruns keep existing values unless you use `--force`.

For noninteractive setup, set `PROJECT_REF` to the project reference and supply `SUPABASE_ACCESS_TOKEN` through the environment.

```sh
bun run setup --yes --project-ref="$PROJECT_REF" --email=you@example.com --workspace="My Workspace"
```

[Start the app](#4-run-the-app-locally) and [add accounts or videos](#5-add-what-you-want-to-track).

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

[Install the pinned collector and preview costs](#6-install-yt-dlp-and-run-the-collector), then [choose one schedule](#7-schedule-the-collector). TikTok works without a key. Instagram and Facebook require a paid `SCRAPECREATORS_API_KEY`.

### Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fkayahickindev%2Fviewtally&project-name=viewtally&repository-name=viewtally&env=VITE_SUPABASE_URL,VITE_SUPABASE_PUBLISHABLE_KEY,SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,SUPABASE_SERVICE_ROLE_KEY,PLATFORM_OPERATOR_USER_IDS,CRON_SECRET,TRACKING_WARM_SECRET&envDescription=Run%20bun%20run%20setup%20in%20a%20clone%20of%20this%20repository%20first%2C%20then%20copy%20each%20value%20from%20the%20.env%20file%20it%20wrote.&envLink=https%3A%2F%2Fgithub.com%2Fkayahickindev%2Fviewtally%23deploy)

Paste the eight web app values from the `.env` generated by `bun run setup`. Once live, run `bun run setup --app-url=https://your-app.example.com` for sign-in redirects and cache warming. See [hosting options](#8-deploy-the-web-app) for manual deployment and optional cron.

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

- The [TanStack Start pages](src/routes/_app/tracking/) use React, Tailwind and shadcn/ui. [API routes](src/routes/api/v1/) call the [tracking engine](src/lib/tracking/api/). Cached answers follow the database’s data version.
- Supabase provides [workspace, tracking and cache schemas](supabase/README.md) and invite-only sign-in. Owners invite Admins, Members or Viewers under Settings → Team.
- The [collector](scripts/tracking/collect.ts) rolls snapshots into daily rows, caches covers in private storage, records health and warms the app. [First reads](scripts/tracking/read-tracked.ts) can pick up new links between runs.

## Manual setup

Use these steps instead of `bun run setup`.

### What you need

Use the [quick start prerequisites](#quick-start). The collector needs Python 3.10+. Docker is only for the local demo and database tests.

### 1. Install

```sh
bun install
cp -n .env.example .env
```

Bun loads `.env` automatically. [.env.example](.env.example) documents the settings.

### 2. Create the database

Follow [the database setup](supabase/README.md#applying-it-to-a-new-project) to apply migrations, expose `tracking` and disable public sign-ups. From Project Settings → API, set `SUPABASE_URL` and `VITE_SUPABASE_URL` to the project URL, and `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key. Keep `SUPABASE_SERVICE_ROLE_KEY` server-side only.

### 3. Create the first user and workspace

```sh
bun scripts/bootstrap.ts --email=you@example.com --workspace="My Workspace"
```

Bootstrap creates a confirmed owner and workspace. Reruns are safe. Use `--invite` to send an invitation instead. Use the printed IDs to set `PLATFORM_OPERATOR_USER_IDS` on the host for team invitations and `WORKSPACE_ID` for scripts. Otherwise scripts choose the oldest workspace and warn if several exist.

### 4. Run the app locally

Run `bun run dev`, open http://localhost:8080 and follow the sign-in link sent to your email.

### 5. Add what you want to track

Use **All Accounts → Track Accounts** for handles or profile links and **All Videos → Track Videos** for individual links.

Each workspace can have one bonus program. Create it once in the Supabase SQL editor using your own terms. Each video earns its highest milestone within the chosen window. The monthly CSV includes `reading_method`, unconfirmed day-30 counts and open-window flags.

```sql
insert into tracking.creator_groups (workspace_id, name, currency, bonus_window_days, milestones)
values ('<workspace id>', 'Creator bonus', 'USD', 30,
          '[{"views": 10000, "cents": 1000}, {"views": 100000, "cents": 5000}]');
```

Owners can then add creators and link accounts on the Creators page.

### 6. Install yt-dlp and run the collector

Install the exact `YTDLP_VERSION` in [collect.ts](scripts/tracking/collect.ts). Set `YTDLP_PATH` if it is outside your `PATH`. Without `SCRAPECREATORS_API_KEY` the collector skips Instagram and Facebook. Check [costs and limits](#costs-and-limits) before live reads.

```sh
python3 -m pip install "yt-dlp[default,curl-cffi]==2026.10.26"
bun scripts/tracking/collect.ts --dry-run  # preview reads and credits without writing
bun scripts/tracking/collect.ts            # read due items
```

Use `--mode=full` for the first fill or `--platforms=tiktok` to limit platforms. `bun scripts/tracking/rollup-daily.ts` rebuilds daily rows and `bun scripts/tracking/cache-thumbnails.ts` fills missing covers. Run `bun scripts/tracking/read-tracked.ts` under a supervisor or with `--once` on the collector machine. Its local lock prevents overlapping paid reads only on that host.

### 7. Schedule the collector

Choose one scheduler. The collector checks what is due every three hours from 02:20 through 23:20 New York time. The local lock prevents overlap on a single machine.

**Cron** on an always-on machine can also run the optional first-read job.

```
CRON_TZ=America/New_York
20 2-23/3 * * * cd /path/to/viewtally && bun scripts/tracking/collect.ts >> collect.log 2>&1
* * * * * cd /path/to/viewtally && bun scripts/tracking/read-tracked.ts --once >> read-tracked.log 2>&1
```

Convert the hours if your cron ignores `CRON_TZ`.

**[GitHub Actions](.github/workflows/collect.yml)** skips scheduled collection until `COLLECT_ENABLED=true` and the `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` secrets are configured. Set `SC_*` credit limits as repository variables. Store `SCRAPECREATORS_API_KEY`, `WORKSPACE_ID`, `APP_URL` and `TRACKING_WARM_SECRET` as secrets where needed. Use Actions for a manual `--dry-run`. Scheduled starts may run a few minutes late.

### 8. Deploy the web app

Use a strong `CRON_SECRET`. Set `APP_URL` to the deployed origin and use the same `TRACKING_WARM_SECRET` on the host and collector so each run warms the app.

On **Vercel**, import the repo, build with `bun run build` and set the Web app values from `.env.example`. The default skips cron. To enable the minute-by-minute warm route on a supporting plan, set `TRACKING_WARM_CRON=1` and `CRON_SECRET`, then redeploy. Without cron the collector still warms after each run. The first visit after deployment or UTC rollover may be slower, and a changed page may briefly show cached data.

On **Node**, build with `NITRO_PRESET=node-server bun run build` and start with `node .output/server/index.mjs` (`PORT` defaults to 3000). Hosted Supabase disables the shared cache outside Vercel. For self-hosted Supabase outside `supabase.co`, set a unique `API_CACHE_BUILD` per build and schedule this each minute.

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" "$APP_URL/api/cron/tracking-warm"
```

## Development

Run the [four CI checks](CONTRIBUTING.md#the-checks) before a PR. See [database tests](CONTRIBUTING.md#database-tests) for Docker, integration opt-in and type regeneration. [.env.example](.env.example) lists test-only variables. Report security problems through [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
