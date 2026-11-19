-- One data version mark per collector run. The collector's writes
-- carry its run id (x-tracking-run, service role) and defer their mark until
-- end_run_marks; every other writer marks at once.
begin;
select plan(19);

select is((select count(*) from tracking.data_changes where xact = pg_current_xact_id()), 0::bigint,
  'no mark before a write');

create temp table w as
with ws as (
  insert into public.workspaces (name, created_by) values ('run-marks', gen_random_uuid()) returning id
)
select id as ws, 'aaaaaaaa-0000-4000-8000-000000000073'::uuid as run from ws;
grant select on w to service_role, authenticated;

-- PostgREST sets request.headers for each request.
select set_config('request.headers', json_build_object('x-tracking-run', (select run from w))::text, true);

select is(tracking.deferring_run(), null, 'a direct session is never deferred');
set local role service_role;
select is(tracking.deferring_run(), (select run from w), 'the service role with a run header is deferred');
reset role;
set local role authenticated;
select is(tracking.deferring_run(), null, 'a member with the header is not');
reset role;

set local role service_role;
insert into tracking.creator_accounts (workspace_id, platform, handle)
values ((select ws from w), 'tiktok', 'run_marks');
reset role;
select is((select count(*) from tracking.data_changes where xact = pg_current_xact_id()), 0::bigint,
  'a collector write leaves the data version where it was');
select is((select run_id from tracking_cache.deferred_marks where xact = pg_current_xact_id()), (select run from w),
  'and records a deferred mark for its run');

-- While the run's marks are pending the version names data that has moved:
-- nothing is stored, and the API keeps no read past its request.
set local role service_role;
select ok(tracking.run_marks_pending(), 'a pending run is visible to the API');
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'mid-run', '{}');
reset role;
select ok(not exists (select 1 from tracking_cache.responses where key = 'mid-run'),
  'a body computed mid-run is not stored as the version''s');
select tracking.shared_read_store((select ws from w), tracking.data_version(), '~mid-run', '{}');
select is((select count(*) from tracking_cache.responses where key in ('mid-run', '~mid-run')), 0::bigint,
  'nor a shared read');

create temp table ended (v bigint);
grant insert on ended to service_role;
set local role service_role;
insert into ended select tracking.end_run_marks((select run from w));
reset role;
select is((select v from ended), tracking.data_version(), 'the run''s end answers the version after its mark');
select is((select count(*) from tracking.data_changes where xact = pg_current_xact_id()), 1::bigint,
  'the run''s end turns its marks into one data change');
select is((select count(*) from tracking_cache.deferred_marks where run_id = (select run from w)), 0::bigint,
  'and leaves none of the run''s marks');
set local role service_role;
select ok(not tracking.run_marks_pending(), 'after the end nothing is pending');
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'after-run', '{}'),
  'and bodies are stored again');
reset role;

-- A malformed run id is not a run: the write marks at once.
select set_config('request.headers', '{"x-tracking-run": "not-a-uuid"}', true);
set local role service_role;
select is(tracking.deferring_run(), null, 'a header that is not a uuid is ignored');
reset role;

-- A run that never ended: its marks are swept at 45 minutes.
insert into tracking_cache.deferred_marks (xact, run_id, first_at) values
  ('7301'::xid8, 'bbbbbbbb-0000-4000-8000-000000000073', now() - interval '50 minutes'),
  ('7302'::xid8, 'bbbbbbbb-0000-4000-8000-000000000073', now() - interval '1 minute'),
  ('7303'::xid8, 'cccccccc-0000-4000-8000-000000000073', now() - interval '10 minutes');
select is(tracking.sweep_deferred_marks(), 2::bigint, 'a run whose first mark is 45 minutes old is swept whole');
select is((select array_agg(xact::text) from tracking_cache.deferred_marks where xact in ('7301', '7302', '7303')),
  array['7303'], 'a younger run waits for its end');

set local role service_role;
select throws_ok($$ select * from tracking_cache.deferred_marks $$, '42501', null,
  'the service role never reads the marks directly');
reset role;
select ok(
  has_function_privilege('service_role', 'tracking.end_run_marks(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'tracking.end_run_marks(uuid)', 'execute')
  and not has_function_privilege('service_role', 'tracking.sweep_deferred_marks()', 'execute'),
  'only the service role ends a run; only cron sweeps');

select * from finish();
rollback;
