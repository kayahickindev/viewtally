begin;
\ir ../fixtures/seed.psql
select plan(24);

-- One workspace. Video "tt" (TikTok) uploaded 2026-10-01 with snapshots on
-- Oct 3 (two that day), Oct 6 and Oct 8; the rollup runs to Oct 10.
-- Video "ig" (Instagram) has one imported snapshot with 0 saves
-- and 0 shares, which are unknowns, not zeros.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('daily', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'daily' from ws returning workspace_id, id
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select acc.workspace_id, acc.id, p::tracking.platform, n, 'https://example.com/' || n, timestamptz '2026-10-01T15:00Z'
  from acc, (values ('tt', 'tiktok'), ('ig', 'instagram'), ('none', 'tiktok')) as x(n, p)
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;
grant select on v to authenticated;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, likes, comments, shares, saves)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.likes, s.comments, s.shares, s.saves
from v join (values
  ('tt', timestamptz '2026-10-03T08:00Z', 'public',  50::bigint,  5::bigint, 1::bigint, null::bigint, 0::bigint),
  ('tt', timestamptz '2026-10-03T20:00Z', 'public', 100, 10, 1, null, 0),
  ('tt', timestamptz '2026-10-06T12:00Z', 'public', 200, 13, 2, null, 0),
  ('tt', timestamptz '2026-10-08T12:00Z', 'public', 211, 14, 2, null, 1),
  ('tt', timestamptz '2026-10-11T12:00Z', 'public', 999, 99, 9, null, 9),
  ('ig', timestamptz '2026-10-05T00:00Z', 'imported', 700, 70, 7, 0, 0)
) as s(name, at, src, views, likes, comments, shares, saves) on s.name = v.name;

select is(
  tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-10-10'),
  10,
  'tt: one row per day from the upload day to the rollup day'
);

select results_eq(
  $$ select day, method, views, likes, comments, shares, saves
     from tracking.video_daily where video_id = (select id from v where name = 'tt') order by day $$,
  $$ values
     ('2026-10-01'::date, 'backfill',     100::bigint, 10::bigint, 1::bigint, null::bigint, 0::bigint),
     ('2026-10-02'::date, 'backfill',     100, 10, 1, null, 0),
     ('2026-10-03'::date, 'snapshot',     100, 10, 1, null, 0),
     ('2026-10-04'::date, 'interpolated', 133, 11, 1, null, 0),
     ('2026-10-05'::date, 'interpolated', 166, 12, 1, null, 0),
     ('2026-10-06'::date, 'snapshot',     200, 13, 2, null, 0),
     ('2026-10-07'::date, 'interpolated', 205, 13, 2, null, 0),
     ('2026-10-08'::date, 'snapshot',     211, 14, 2, null, 1),
     ('2026-10-09'::date, 'carried',      211, 14, 2, null, 1),
     ('2026-10-10'::date, 'carried',      211, 14, 2, null, 1) $$,
  'backfill to the upload day, linear rounded down between snapshots, carried after the last; null stays null; a snapshot after the rollup day is ignored'
);

select is(
  (select captured_at from tracking.video_daily where video_id = (select id from v where name = 'tt') and day = '2026-10-03'),
  timestamptz '2026-10-03T20:00Z',
  'a day with two snapshots keeps the last one'
);

select results_eq(
  $$ select snapshot_id is null, captured_at from tracking.video_daily
     where video_id = (select id from v where name = 'tt') and day in ('2026-10-01', '2026-10-05', '2026-10-09') order by day $$,
  $$ values (false, timestamptz '2026-10-03T20:00Z'), (true, null::timestamptz), (false, timestamptz '2026-10-08T12:00Z') $$,
  'backfilled and carried rows name the snapshot they copy; interpolated rows name none'
);

select results_eq(
  $$ select views_gained, likes_gained from tracking.video_daily
     where video_id = (select id from v where name = 'tt') and day in ('2026-10-01', '2026-10-02', '2026-10-04') order by day $$,
  $$ values (100::bigint, 10::bigint), (0, 0), (33, 1) $$,
  'gains: the upload day gains its whole count, later days the difference'
);

select is(
  tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-10-10'),
  0,
  'a re-run with nothing new changes no row'
);

-- A new snapshot inside a carried stretch turns carried days into snapshot and interpolated ones.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, likes, comments, saves)
select ws, id, '2026-10-10T06:00Z', 'public', 251, 18, 2, 1 from v where name = 'tt';
select is(
  tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-10-10'),
  2,
  'a new snapshot rewrites only the days it changes'
);
select results_eq(
  $$ select day, method, views from tracking.video_daily
     where video_id = (select id from v where name = 'tt') and day >= '2026-10-09' order by day $$,
  $$ values ('2026-10-09'::date, 'interpolated', 231::bigint), ('2026-10-10'::date, 'snapshot', 251) $$,
  'carried days become interpolated and snapshot rows'
);

-- Next day: the rollup extends the series and keeps every earlier row.
select is(
  tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-10-11'),
  1,
  'the next day adds one row (the Oct 11 snapshot)'
);
select is(
  (select count(*) from tracking.video_daily where video_id = (select id from v where name = 'tt')),
  11::bigint,
  'history kept: 11 rows'
);

-- Instagram rows from the import: saves and shares are unknown.
select is(tracking.rollup_workspace_daily((select ws from v limit 1), '2026-10-06'), 6 + 0 + 0,
  'workspace rollup: ig gets 6 rows, tt has nothing new before Oct 6, the video without snapshots gets none');
select results_eq(
  $$ select day, method, views, shares, saves from tracking.video_daily
     where video_id = (select id from v where name = 'ig') order by day $$,
  $$ values
     ('2026-10-01'::date, 'backfill', 700::bigint, null::bigint, null::bigint),
     ('2026-10-02'::date, 'backfill', 700, null, null),
     ('2026-10-03'::date, 'backfill', 700, null, null),
     ('2026-10-04'::date, 'backfill', 700, null, null),
     ('2026-10-05'::date, 'snapshot', 700, null, null),
     ('2026-10-06'::date, 'carried',  700, null, null) $$,
  'imported Instagram saves and shares of 0 are stored as null'
);
select is(
  (select count(*) from tracking.video_daily where video_id = (select id from v where name = 'none')),
  0::bigint,
  'a video without snapshots has no daily rows'
);

-- History is never deleted.
set local role service_role;
select throws_ok($$ delete from tracking.video_daily $$, '23001', null, 'video_daily: no delete');
reset role;
select throws_ok($$ truncate tracking.video_daily $$, '23001', null, 'video_daily: no truncate');
select throws_ok(
  $$ insert into tracking.video_daily (workspace_id, video_id, day, method, views)
     select ws, id, '2026-09-01', 'snapshot', 1 from v where name = 'none' $$,
  '23514', null, 'a snapshot row must name its snapshot'
);

-- Reads.
select results_eq(
  $$ select at_day, day, method, views from tracking.video_rows_at(
       (select ws from v limit 1),
       array[(select id from v where name = 'tt'), (select id from v where name = 'tt'), (select id from v where name = 'tt')],
       array['2026-09-30', '2026-10-05', '2026-12-31']::date[]) order by at_day $$,
  $$ values ('2026-10-05'::date, '2026-10-05'::date, 'interpolated', 166::bigint),
            ('2026-12-31'::date, '2026-10-11'::date, 'snapshot', 999) $$,
  'video_rows_at: the row on the day, else the last before it, nothing before the upload day'
);

select results_eq(
  $$ select day, views, likes, shares, saves from tracking.daily_totals(
       (select ws from v limit 1),
       array(select id from v),
       '2026-09-30', '2026-10-07') $$,
  $$ values
     ('2026-09-30'::date,   0::bigint, null::bigint, null::bigint, null::bigint),
     ('2026-10-01'::date, 800, 80, null, 0),
     ('2026-10-02'::date, 800, 80, null, 0),
     ('2026-10-03'::date, 800, 80, null, 0),
     ('2026-10-04'::date, 833, 81, null, 0),
     ('2026-10-05'::date, 866, 82, null, 0),
     ('2026-10-06'::date, 900, 83, null, 0),
     ('2026-10-07'::date, 905, 83, null, 0) $$,
  'daily_totals: sums per day, 0 before any upload, null where no video has the metric'
);

select results_eq(
  $$ select day, views from tracking.daily_totals(
       (select ws from v limit 1), array[(select id from v where name = 'ig')], '2026-10-06', '2026-10-09') $$,
  $$ values ('2026-10-06'::date, 700::bigint), ('2026-10-07'::date, 700), ('2026-10-08'::date, 700), ('2026-10-09'::date, 700) $$,
  'daily_totals: a video whose rows end early counts its last row'
);

select results_eq(
  $$ select name, uploaded_at, last_captured_at, handle from tracking.video_catalog((select ws from v limit 1)) c
     join v on v.id = c.id order by name $$,
  $$ values ('ig', timestamptz '2026-10-01T15:00Z', timestamptz '2026-10-05T00:00Z', 'daily'),
            ('none', timestamptz '2026-10-01T15:00Z', null::timestamptz, 'daily'),
            ('tt', timestamptz '2026-10-01T15:00Z', timestamptz '2026-10-11T12:00Z', 'daily') $$,
  'video_catalog: handle and last capture per video'
);

insert into tracking.account_snapshots (workspace_id, account_id, captured_at, source, followers, following)
select ws, (select account_id from tracking.videos where id = v.id), s.at, 'public', s.f, 10
from v, (values (timestamptz '2026-09-30T12:00Z', 100::bigint), (timestamptz '2026-10-05T12:00Z', 150), (timestamptz '2026-10-09T12:00Z', 180)) s(at, f)
where v.name = 'tt';
select results_eq(
  $$ select followers, following, followers_from, followers_to
     from tracking.account_catalog((select ws from v limit 1), '2026-10-01', '2026-10-05') $$,
  $$ values (180::bigint, 10::bigint, 100::bigint, 150::bigint) $$,
  'account_catalog: latest followers, and followers before the range and at its last day'
);

-- Workspace isolation: another member sees nothing through the read functions,
-- and cannot run the rollup.
create temp table other as select test_fixtures.seed_workspace('cccccccc-0000-0000-0000-000000000003', 'c') as ws;
select test_fixtures.login('cccccccc-0000-0000-0000-000000000003');
select is(
  (select count(*) from tracking.video_rows_at((select ws from v limit 1), array(select id from v), array['2026-10-10', '2026-10-10', '2026-10-10']::date[])),
  0::bigint,
  'video_rows_at: a non-member reads nothing'
);
select is(
  (select count(*) from tracking.video_catalog((select ws from v limit 1))),
  0::bigint,
  'video_catalog: a non-member reads nothing'
);
select throws_ok(
  $$ select tracking.rollup_video_daily((select id from v where name = 'tt')) $$,
  '42501', null, 'members cannot run the rollup'
);

select * from finish();
rollback;
