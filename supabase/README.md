# Database

The tracker runs on one Supabase project. Its whole schema is a single migration, `migrations/20260101000000_baseline.sql`, and its tests are pgTAP files in `tests/database`.

## What the schema holds

- `public`: `workspaces` and `workspace_members`. A member has one of three roles: `owner`, `member` or `viewer`. Owners manage the team, the workspace's name and timezone, and the creator roster: only an owner adds or edits a creator (its name, pay terms and notes) or changes which creator an account pays. Members edit tracking data: they track videos and accounts and stop accounts through the API and manage collections. A member's Stop Tracking also ends the day-30 reads of that account's videos, so their payout readings stay at the last read: the account leaves All Accounts, the Creators page marks each affected line "day 30 not confirmed" with its last read date, and nothing records who stopped it. Viewers only read. `create_workspace_with_owner` creates a workspace with the caller as its owner, and `is_workspace_member`, `is_workspace_writer` and `is_workspace_owner` are the checks every row-level security policy uses.
- `tracking`: the tracker's data.
  - `creators`, `creator_groups` (a group is a payout program; its terms are data on the row) and `creator_accounts` (one per platform handle, with its views basis and paused reason). The API saves a creator and its linked accounts with `save_creator`, which checks every account before it writes and refuses an account linked to another creator unless the caller asks to move it.
  - `videos`, with their thumbnails, sounds, restriction marks and not-found counts. Two 404s in a row mark a video removed; `removed_videos_probe_due` has the collectors read it again at most once every 20 hours while its bonus window is open, and a read with views clears the mark.
  - `video_snapshots` and `account_snapshots`: every reading the collector takes. Both are append-only.
  - `video_daily`: one row per video per day, built by `rollup_video_daily` and `rollup_workspace_daily`. `org_daily` sums it per workspace, day and platform.
  - `collections`, `collection_items` (single videos) and `collection_accounts` (every video of an account).
  - `payout_periods` and `payout_lines`, read through `payout_views_at`, which picks the reading that pays on a given day.
  - `sync_runs`: one row per collector run. `snapshot_exclusions` keeps bad readings out of every count without deleting them.
  - The read functions the API calls: `video_catalog*`, `video_rows_at*`, `daily_totals*`, `lens_*`, `account_catalog`, `video_own_reads` and the `api_cache_*` functions.
- `tracking_cache`: state the database derives for fast reads. It holds the API response cache, the lens store, run marks, catalog marks and the dead-run registry. Everything here can be rebuilt, and only the database's own functions touch it.
- `storage`: the private `video-thumbnails` bucket. The collector copies each video's cover there, and the API hands out short-lived signed links using the service role.
- `cron`: four jobs, all plain SQL. `tracking-compact-data-changes` runs hourly and folds old data-version marks together. `tracking-prune-api-cache` runs hourly and drops cached answers for old versions. `tracking-lens-refresh` runs every 5 minutes and refreshes the lens store. `tracking-sweep-run-marks` runs every 5 minutes and ends the marks of runs that died.

The data source enum keeps the values `ig_graph` and `imported` because the read functions and the app name them. `imported` marks a reading imported from another tracker, and `ig_graph` marks a reading from Instagram's own API. The baseline never writes either one.

## Rules the schema enforces

- Row-level security is on for every table. A signed-in user sees only the workspaces they belong to, and only their members. Snapshots, rollups, runs, programs and payouts are written by the server with the `service_role` key.
- Table privileges match the policies. `anon` holds no privilege on any table. A signed-in user holds `SELECT` on what it reads, and `INSERT`, `UPDATE` or `DELETE` only where a policy allows that write; never `TRUNCATE`, `TRIGGER`, `REFERENCES` or `MAINTAIN`. The tracker's own API checks the caller's role and then writes with the `service_role` key, so a member's account and video writes, and an owner's creator and payout writes, go through it. No signed-in user, owners included, inserts or updates a video.
- The security-definer functions a signed-in user can call answer only about the caller or the caller's workspaces. `pending_run_writes` (the collector's in-flight run marks, which carry no workspace) answers the server alone.
- Child rows share their parent's workspace. Composite foreign keys on `(workspace_id, id)` make that a constraint.
- History is never deleted. No foreign key cascades into history, and delete and truncate triggers guard creators, accounts, videos, snapshots, daily rows, payouts and runs. Archive with `status` instead. Snapshots also refuse updates.
- Columns only the collector may set, such as views basis, cross-post pairing, thumbnails, paused reason and restriction marks, refuse writes from signed-in users, owners included. So do an account's platform, handle, status, data source and tracking start, and a creator's program, off-boarding and status. A video refuses every write from a signed-in user, even if a grant or policy is added later.
- A row keeps what it is for life: a signed-in user cannot change a workspace's id, the id or workspace of a collection, creator or account, or the workspace, collection, video or account of a collection entry.
- Every function in `public` and `tracking` sets its `search_path`, except `lens_refresh_due` (a procedure that commits) and `payout_read_context` and `payout_reads` (inlined into `payout_views_at`), and none runs for `anon` or `PUBLIC`. A function a later migration adds runs for no one but its owner until it is granted.
- Any change to a tracking table bumps the data version (`tracking.data_version()`), and the API's caches key on it. A DDL change in `tracking` bumps it too, through two event triggers.

## Applying it to a new project

You need the Supabase CLI and a new Supabase project on Postgres 17, the default for new projects. From the repository root, `bun run setup` does everything below: it links the project, pushes the migration, exposes the `tracking` schema, turns off public sign-ups and sets the sign-in URLs (see the quick start in the main README).

To do it by hand instead:

```sh
supabase link --project-ref <your-project-ref>
supabase db push
```

Then, in the project's dashboard:

1. Under Data API settings, add `tracking` to the exposed schemas. The app reads it with `supabase.schema("tracking")`.
2. Under Authentication, turn off new sign-ups. Accounts are invited only: an owner adds people from Settings > Team, and they sign in with the emailed link.
3. Under Authentication > URL Configuration, set the Site URL to the app's address and add `https://<your app>/auth` and `http://localhost:8080/auth` to the redirect URLs.

The migration enables `pg_cron` and schedules its four jobs, so nothing else needs setting up.

## Running the tests

You need Docker. From the repository root:

```sh
supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
supabase test db
supabase db lint --level warning --fail-on error
supabase stop
```

`supabase start` applies the baseline to a fresh local database, whose container is `supabase_db_viewtally`. `supabase db reset` applies it again from scratch. Each test file runs in its own transaction and rolls back. Shared fixtures, made of synthetic workspaces, creators and videos, are in `tests/fixtures/seed.psql`. The lint run reports one extra-level warning, which is expected: `create_workspace_with_owner` keeps an unused `p_load_demo_data` parameter so existing callers do not break.

## Changing the schema

Add a new migration with `supabase migration new <name>` and keep the baseline as it is. A table or sequence a new migration creates in `public` starts with no privileges for `anon` or `authenticated` (the baseline turns off Supabase's default grants there), and one in `tracking` never had them: grant exactly what the new policies use. `table_privileges.test.sql` pins every table privilege, and `definer_scope.test.sql` pins the security-definer functions signed-in users can call, so update them with the change. A migration that changes how a tracking read answers moves the data version through the event triggers. If the project cannot create event triggers, insert a row into `tracking.data_changes` at the end of that migration instead.
