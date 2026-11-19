-- A killed collector run never leaves the response cache refusing
-- bodies. The 10-30 sequence: a run dies with its marks pending, the next run
-- writes and ends its own, and nothing could be stored until the sweep.
begin;
select plan(38);

create temp table w as
with ws as (
  insert into public.workspaces (name, created_by) values ('dead-run', gen_random_uuid()) returning id
)
select id as ws,
       'dddddddd-0000-4000-8000-000000000079'::uuid as dead,
       'eeeeeeee-0000-4000-8000-000000000079'::uuid as run
from ws;
grant select on w to service_role;
create temp table out (k text primary key, v bigint, b boolean, t text);
grant all on out to service_role;

-- The run killed at 11:23 (a collector that never registered its run), 105 marks.
insert into tracking_cache.deferred_marks (xact, run_id, first_at)
select (79000 + g)::text::xid8, (select dead from w), now() - interval '10 minutes' + g * interval '1 second'
from generate_series(1, 105) g;

-- 10-30 before the fix: the sweep (45 minutes) leaves a 10-minute-old dead run alone.
select is(tracking.sweep_deferred_marks(), 0::bigint, 'the sweep waits 45 minutes for an unregistered run');

-- The next run takes the lock and starts.
insert into out (k, v) select 'before', tracking.data_version();
set local role service_role;
insert into out (k, v) select 'begun', tracking.begin_run((select run from w));
reset role;
select is((select v from out where k = 'begun'), 105::bigint, 'the next run''s start ends the dead run''s 105 marks');
select is((select count(*) from tracking_cache.deferred_marks where run_id = (select dead from w)), 0::bigint,
  'and none of them is left');
select is((select count(*) from tracking.data_changes where xact = pg_current_xact_id()), 1::bigint,
  'as one data change');
select ok(tracking.data_version() > (select v from out where k = 'before'), 'so the version moves');
set local role service_role;
select ok(not tracking.run_marks_pending(), 'nothing is pending when the run starts');
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'start-warm', '{}'),
  'the start''s warm is stored as the version''s');
reset role;

-- The run writes under its id.
select set_config('request.headers', json_build_object('x-tracking-run', (select run from w))::text, true);
set local role service_role;
insert into tracking.creator_accounts (workspace_id, platform, handle) values ((select ws from w), 'tiktok', 'dead_run');
reset role;
select is((select run_id from tracking_cache.deferred_marks where xact = pg_current_xact_id()), (select run from w),
  'the run''s write defers its mark');

-- Mid-run, bodies are kept for the minute, never as the version's.
set local role service_role;
insert into out (k, b) select 'mid-put', tracking.api_cache_put((select ws from w), tracking.data_version(), 'mid', '{"m":1}');
insert into out (k, t) select 'mid-get', body from tracking.api_cache_get((select ws from w), 'mid');
reset role;
select ok((select b from out where k = 'mid-put'), 'a mid-run body is stored for its minute');
select is((select t from out where k = 'mid-get'), '{"m":1}', 'and served within it');
select is((select count(*) from tracking_cache.responses where workspace_id = (select ws from w) and key = 'mid'), 0::bigint,
  'never under the version''s own key');
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and key = tracking.run_cache_prefix(now()) || 'mid'), 1::bigint,
  'but under this minute''s');
select is((select body from tracking.api_cache_get((select ws from w), 'start-warm')), '{}',
  'a body stored before the run still serves mid-run');
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version(), tracking.run_cache_prefix(now()) || 'start-warm', 'newer');
select is((select body from tracking.api_cache_get((select ws from w), 'start-warm')), '{}',
  'ahead of a minute''s body');

-- A page group's claim from before the run is not this minute's holder.
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version(), 'b|d|~page|g', 'old-claim'),
       ((select ws from w), tracking.data_version(), tracking.run_cache_prefix(now()) || 'b|d|~page|g', 'minute-claim');
select is((select body from tracking.api_cache_get((select ws from w), 'b|d|~page|g')), 'minute-claim',
  'mid-run, a claim is this minute''s, not one from before the run');
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version(), 'b|d|~page|g|done', 'done');
select is((select body from tracking.api_cache_get((select ws from w), 'b|d|~page|g|done')), null,
  'nor a done marker from before the run');

-- A body two minutes old is not served, and a put frees it.
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version(), tracking.run_cache_prefix(now() - interval '2 minutes') || 'old', 'old'),
       ((select ws from w), tracking.data_version(), tracking.run_cache_prefix(now() - interval '1 minute') || 'last', 'last');
select is((select body from tracking.api_cache_get((select ws from w), 'old')), null, 'a body two minutes old is not served');
select is((select body from tracking.api_cache_get((select ws from w), 'last')), 'last', 'the last minute''s is');
set local role service_role;
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'mid2', '{}'), 'another mid-run put');
reset role;
select is((select array_agg(body order by body) from tracking_cache.responses
           where workspace_id = (select ws from w) and key like '~run%' and body in ('old', 'last')),
  array['last'], 'frees the minutes before the last');

-- A registered run killed (the lock named it dead at the start)
-- had a write in flight that committed after the start.
insert into tracking_cache.collector_runs (run_id, beat_at, finished_at)
values ('fefefefe-0000-4000-8000-000000000079', now() - interval '20 seconds', now());
insert into tracking_cache.deferred_marks (xact, run_id) values ('79401'::xid8, 'fefefefe-0000-4000-8000-000000000079');
-- The run finishes: its marks end, and everything is stored as the version's again.
set local role service_role;
insert into out (k, v) select 'finished', tracking.finish_run((select run from w));
reset role;
select is((select v from out where k = 'finished'), tracking.data_version(), 'the finish answers the version after its mark');
select is((select count(*) from tracking_cache.deferred_marks where xact = '79401'), 0::bigint,
  'and ends the dead run''s late write with it');
set local role service_role;
select ok(not tracking.run_marks_pending(), 'after the finish nothing is pending (10-30: still pending until 16:10Z)');
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'after', '{"a":1}'),
  'and bodies are stored');
reset role;
select is((select count(*) from tracking_cache.responses where workspace_id = (select ws from w) and key = 'after'), 1::bigint,
  'as the version''s');
-- (Their rows go with their version at the next put; in this one test
-- transaction the version cannot move twice.)
select is((select body from tracking.api_cache_get((select ws from w), 'mid')), null,
  'and a mid-run body is never served once nothing is pending');

-- A write that commits after the finish is swept at the next tick (the run is dead).
insert into tracking_cache.deferred_marks (xact, run_id) values ('79501'::xid8, (select run from w));
select is(tracking.sweep_deferred_marks(), 1::bigint, 'a finished run''s late mark is swept at once');

-- Liveness: a run that beats is never ended early; one that stopped is.
insert into tracking_cache.collector_runs (run_id, beat_at) values
  ('aaaaaaaa-1111-4000-8000-000000000079', now() - interval '30 seconds'),
  ('bbbbbbbb-1111-4000-8000-000000000079', now() - interval '4 minutes'),
  ('cccccccc-1111-4000-8000-000000000079', now() - interval '30 seconds');
insert into tracking_cache.deferred_marks (xact, run_id, first_at) values
  ('79601'::xid8, 'aaaaaaaa-1111-4000-8000-000000000079', now() - interval '40 minutes'),
  ('79602'::xid8, 'bbbbbbbb-1111-4000-8000-000000000079', now() - interval '5 minutes'),
  ('79603'::xid8, 'cccccccc-1111-4000-8000-000000000079', now() - interval '4 hours'),
  ('79604'::xid8, 'ffffffff-1111-4000-8000-000000000079', now() - interval '20 minutes');
select is(tracking.sweep_deferred_marks(), 2::bigint, 'the sweep ends a silent run and one stuck for 3 hours');
select is((select array_agg(xact::text order by xact) from tracking_cache.deferred_marks where xact::text like '796%'),
  array['79601', '79604'], 'and leaves a live run (another host''s) and a young unregistered one');
set local role service_role;
insert into out (k, v) select 'second', tracking.begin_run('99999999-1111-4000-8000-000000000079');
reset role;
select is((select v from out where k = 'second'), 1::bigint, 'a run''s start ends the unregistered run, inside the host''s lock');
select is((select array_agg(xact::text) from tracking_cache.deferred_marks where xact::text like '796%'),
  array['79601'], 'and never a live one');

-- A run killed a minute ago still looks alive by its beat; the next run on
-- its host knows from the lock that its process is gone.
insert into tracking_cache.collector_runs (run_id, beat_at) values ('abababab-1111-4000-8000-000000000079', now() - interval '20 seconds');
insert into tracking_cache.deferred_marks (xact, run_id) values ('79701'::xid8, 'abababab-1111-4000-8000-000000000079');
set local role service_role;
insert into out (k, v) select 'restart', tracking.begin_run('98989898-1111-4000-8000-000000000079', null);
insert into out (k, v) select 'restart-lock', tracking.begin_run('98989898-1111-4000-8000-000000000079', 'abababab-1111-4000-8000-000000000079');
reset role;
select is((select v from out where k = 'restart'), 0::bigint, 'by its beat alone, a run killed a minute ago is alive');
select is((select v from out where k = 'restart-lock'), 1::bigint, 'the dead lock''s run is ended at the next start');

-- A live read-tracked run is
-- never ended when the collector starts beside it.
insert into tracking_cache.deferred_marks (xact, run_id) values ('79801'::xid8, 'cdcdcdcd-1111-4000-8000-000000000084');
set local role service_role;
insert into out (k, v) select 'beside-read-tracked', tracking.begin_run('97979797-1111-4000-8000-000000000079', null, false);
reset role;
select is((select v from out where k = 'beside-read-tracked'), 0::bigint, 'a live read-tracked run''s marks stay');
select is((select count(*) from tracking_cache.deferred_marks where xact = '79801'), 1::bigint, 'until its own end');
delete from tracking_cache.deferred_marks where xact = '79801';

-- A beat keeps a run alive; a finished run stops beating.
update tracking_cache.collector_runs set beat_at = now() - interval '10 minutes'
where run_id = 'aaaaaaaa-1111-4000-8000-000000000079';
set local role service_role;
select tracking.beat_run('aaaaaaaa-1111-4000-8000-000000000079');
reset role;
select is(tracking.sweep_deferred_marks(), 0::bigint, 'a run that beats again is alive');

select ok(
  has_function_privilege('service_role', 'tracking.begin_run(uuid, uuid, boolean)', 'execute')
  and has_function_privilege('service_role', 'tracking.beat_run(uuid)', 'execute')
  and has_function_privilege('service_role', 'tracking.finish_run(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'tracking.begin_run(uuid, uuid, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'tracking.finish_run(uuid)', 'execute')
  and not has_function_privilege('service_role', 'tracking.end_dead_run_marks(uuid, boolean)', 'execute')
  and has_function_privilege('service_role', 'tracking.tracked_workspaces()', 'execute')
  and not has_function_privilege('authenticated', 'tracking.tracked_workspaces()', 'execute'),
  'only the service role runs a collector; only cron sweeps');
set local role service_role;
select throws_ok($$ select * from tracking_cache.collector_runs $$, '42501', null,
  'the service role never reads the runs directly');
reset role;

select * from finish();
rollback;
