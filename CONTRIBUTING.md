# Contributing

Thanks for helping. Open an issue before a large change so we can agree on the approach first. Small fixes can go straight to a pull request.

## Set up

You need [Bun](https://bun.sh) 1.3 or newer. Docker and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) are needed only for the local stack.

```sh
bun install --frozen-lockfile
```

## The checks

Run these before you open a pull request. CI (`.github/workflows/ci.yml`) runs the same four on every pull request.

```sh
bun run lint        # ESLint and Prettier, zero warnings
bun run typecheck
bun run test        # unit and route tests, no network or database
bun run build
```

`bun run format` rewrites files to the Prettier style.

## Database tests

The schema lives in `supabase/migrations` and its pgTAP tests in `supabase/tests/database`. They run against a local stack with a fresh database:

```sh
supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
supabase test db
supabase db lint --level warning --fail-on error
```

The `-x` list skips the services the tests do not use, so this stack has no sign-in email or storage; run plain `supabase start` for the app. A few tests expect an empty database and fail on one that holds the demo data or anything the app wrote. Run `supabase db reset` first in that case; it deletes the local data and applies the migrations again. `supabase db lint` prints warnings and fails only on errors. `supabase stop` stops the stack when you are done.

The integration suites in `src` and `scripts` (files ending in `.integration.test.ts`) skip unless `LOCAL_SUPABASE_TESTS=1`. They expect the API on `http://127.0.0.1:54321`; if you changed the ports in `supabase/config.toml`, set `LOCAL_API_URL` too. Run one against the same stack with:

```sh
LOCAL_SUPABASE_TESTS=1 bunx vitest run src/lib/tracking/api/day30.integration.test.ts
```

After a schema change, add a new migration with `supabase migration new <name>`, then run `bun run db:types` to regenerate `src/integrations/supabase/types.ts`. `.github/workflows/db.yml` runs all of this in CI and fails when the generated types differ from the committed ones. `supabase/README.md` describes the schema.

## Screenshots

The images in `docs/screenshots` come from the demo data. Start the local stack with plain `supabase start` (the capture signs in through auth, which the database test stack leaves out), point `.env` at it and seed it as described under "Try it with demo data" in the README, then follow `docs/screenshots/README.md`. Commit the images only when the user interface changed in a way they show.

## Style

- Keep pull requests to one change, with tests for the behavior you touched.
- User-visible copy uses plain sentences. The product name lives only in `src/lib/brand.ts`; a test fails if a string spells it out elsewhere.
- Never commit `.env` or any real key.
