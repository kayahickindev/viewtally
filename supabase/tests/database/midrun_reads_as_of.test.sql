-- Mid-run, payout_views_at reads as of the data version (a pending run's
-- writes are left out until its marks end), and video_catalog_since names the
-- transaction snapshot its reads came from.
begin;
select plan(14);

create temp table w as
with ws as (
  insert into public.workspaces (name, created_by) values ('midrun-reads', gen_random_uuid()) returning id
)
select id as ws from ws;
insert into tracking.creator_accounts (workspace_id, platform, handle)
values ((select ws from w), 'tiktok', 'midrun_a');
insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
select (select ws from w), a.id, 'tiktok', 'mr1', 'https://www.tiktok.com/@midrun_a/video/1', '2026-09-01T12:00:00Z'
from tracking.creator_accounts a where a.handle = 'midrun_a';
create temp table v as select id from tracking.videos where external_id = 'mr1' and workspace_id = (select ws from w);

-- Before the run: read at 100 on its day 30 (2026-10-01), written an hour ago.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, inserted_at)
values ((select ws from w), (select id from v), '2026-10-01T01:00:00Z', 'scrapecreators', 100, now() - interval '1 hour');
-- In the run: read at 157 later that day, in this transaction.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
values ((select ws from w), (select id from v), '2026-10-01T05:00:00Z', 'scrapecreators', 157);
-- An imported reading later still, without views: never one of our own reads.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, inserted_at)
values ((select ws from w), (select id from v), '2026-10-01T09:00:00Z', 'imported', null, now() - interval '1 hour');

create function pg_temp.day30() returns bigint language sql as $$
  select p.views from tracking.payout_views_at(array[(select id from v)], array[date '2026-10-01'], '2026-10-01') p
$$;

-- 1. payout_views_at -------------------------------------------------------------

select is((select xacts from tracking.pending_run_writes()), '{}'::bigint[],
  'no run pending: no transaction is left out');
select is((select first_at from tracking.pending_run_writes()), null,
  'and there is no first mark');
select is(pg_temp.day30(), 157::bigint, 'no run pending: the day''s last read is the day-30 reading');

-- This transaction is a pending run's: its mark is deferred, and it
-- marked no data change (its inserts above did, outside a run: cleared).
delete from tracking.data_changes where xact = pg_current_xact_id();
delete from tracking_cache.deferred_marks where xact = pg_current_xact_id();
insert into tracking_cache.deferred_marks (xact, run_id) values (pg_current_xact_id(), gen_random_uuid());
select is((select xacts from tracking.pending_run_writes()),
  array[pg_current_xact_id()::text::bigint & 4294967295],
  'a pending run''s transaction is listed by its 32-bit xid');
select is(pg_temp.day30(), 100::bigint,
  'mid-run the day-30 reading leaves out the run''s read: the data version''s reading');
select is((select p.method from tracking.payout_views_at(array[(select id from v)], array[date '2026-10-01'], '2026-10-01') p),
  'snapshot', 'and it is still the day''s own snapshot');
select is((select p.captured_at from tracking.payout_views_at(array[(select id from v)], array[date '2026-10-01'], '2026-10-01') p),
  '2026-10-01T01:00:00Z'::timestamptz,
  'a row of the same xid written before the first pending mark (inserted_at) still counts');

-- Another transaction's pending mark leaves this one's writes in.
delete from tracking_cache.deferred_marks where xact = pg_current_xact_id();
insert into tracking_cache.deferred_marks (xact, run_id) values ('3'::xid8, gen_random_uuid());
select is(pg_temp.day30(), 157::bigint, 'another run''s pending mark leaves this transaction''s read in');
delete from tracking_cache.deferred_marks where xact = '3'::xid8;

-- The run ends: its mark is gone and the reading moves with the version.
select is(pg_temp.day30(), 157::bigint, 'once the run''s marks end, its read is the reading');

-- A run transaction that also marked a data change (a new video) is
-- counted by the version: its reads are not held back.
insert into tracking_cache.deferred_marks (xact, run_id) values (pg_current_xact_id(), gen_random_uuid());
insert into tracking.data_changes (xact) values (pg_current_xact_id()) on conflict do nothing;
select is(pg_temp.day30(), 157::bigint, 'a run transaction the version counts keeps its read');
delete from tracking.data_changes where xact = pg_current_xact_id();
delete from tracking_cache.deferred_marks where xact = pg_current_xact_id();

select ok(has_function_privilege('authenticated', 'tracking.pending_run_writes()', 'execute'),
  'a member''s own call of payout_views_at can run it (it answers members no marks)');
select ok(not has_function_privilege('anon', 'tracking.pending_run_writes()', 'execute'),
  'anon cannot');

-- 2. snapshots ---------------------------------------------------------------------

select ok((tracking.video_catalog_since((select ws from w), null, null)->>'snapshot')::pg_snapshot is not null,
  'video_catalog_since names the snapshot its reads came from');
select is(tracking.video_catalog_since((select ws from w), null, null)->>'version', tracking.data_version()::text,
  'and the data version that snapshot sees');

select * from finish();
rollback;
