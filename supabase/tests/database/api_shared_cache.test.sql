-- The /api/v1 response cache every instance shares, and the
-- catalog in one call.
begin;
\ir ../fixtures/seed.psql
select plan(23);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000066'::uuid as user_a,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000066', 'c66') as ws_a,
  'bbbbbbbb-0000-0000-0000-000000000066'::uuid as ws_other;
grant select on ids to authenticated, service_role;

select is(
  (select n.nspname from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relname = 'responses'),
  'tracking_cache',
  'the cache lives outside tracking, so a cache write never moves the data version');

create temp table v as select tracking.data_version() as now_v;
grant select on v to service_role;

set local role service_role;
select is((select body from tracking.api_cache_get((select ws_a from ids), 'k')), null, 'a miss has no body');
select is((select version from tracking.api_cache_get((select ws_a from ids), 'k')), (select now_v from v),
  'a miss still reads the current version');
select ok(tracking.api_cache_put((select ws_a from ids), (select now_v from v), 'k', '{"a":1}'),
  'a body at the current version is stored');
select is((select body from tracking.api_cache_get((select ws_a from ids), 'k')), '{"a":1}',
  'and read back byte for byte');
select is(tracking.data_version(), (select now_v from v), 'storing does not move the version');
select is((select body from tracking.api_cache_get((select ws_other from ids), 'k')), null,
  'another workspace never reads it');
select ok(not tracking.api_cache_put((select ws_a from ids), (select now_v from v) - 1, 'old', '{}'),
  'a body computed at a version that has moved on is never stored');
select throws_ok($$ select * from tracking_cache.responses $$, '42501', null,
  'the API reads the cache only through its functions');
reset role;

-- Another transaction's committed write moves the version (this test is one
-- transaction, which marks once): the stored body is no longer answered.
insert into tracking.data_changes (xact) values ('66'::xid8);
set local role service_role;
select is((select body from tracking.api_cache_get((select ws_a from ids), 'k')), null,
  'after a data write the old body is not answered');
select ok(tracking.api_cache_put((select ws_a from ids), tracking.data_version(), 'k2', '{}'),
  'a new version stores');
reset role;
-- The previous version's bodies stay, for stale-while-revalidate.
select is((select count(*) from tracking_cache.responses where version < tracking.data_version() - 1), 0::bigint,
  'storing at a new version frees the workspace''s versions before the previous one');

select test_fixtures.login((select user_a from ids));
select throws_ok($$ select * from tracking.api_cache_get((select ws_a from ids), 'k2') $$, '42501', null,
  'a member cannot read the cache directly');
reset role;

select is(
  (select array_agg(e::text order by e->>'id') from json_array_elements(tracking.video_catalog_json((select ws_a from ids))) e),
  (select array_agg(row_to_json(p)::text order by p.id) from tracking.video_catalog_page((select ws_a from ids), null, 100000) p),
  'video_catalog_json is every keyset row, as JSON');

-- The shared catalog and totals: computed once per version,
-- the same JSON as the reads they share.
create temp table vids as
  select array_agg(id order by id) as a from tracking.videos where workspace_id = (select ws_a from ids);
grant select on vids to service_role;
set local role service_role;
select is(tracking.video_catalog_shared((select ws_a from ids))::text,
  tracking.video_catalog_json((select ws_a from ids))::text, 'the shared catalog is video_catalog_json');
select is(tracking.video_catalog_shared((select ws_a from ids))::text,
  tracking.video_catalog_json((select ws_a from ids))::text, 'a second caller reads the stored one');
select is(
  tracking.daily_totals_shared((select ws_a from ids), (select a from vids), current_date - 7, current_date)::text,
  (select coalesce(json_agg(t order by t.day), '[]'::json)::text
   from tracking.daily_totals((select ws_a from ids), (select a from vids), current_date - 7, current_date) t),
  'shared totals are daily_totals'' rows');
select is(
  tracking.video_rows_at_shared((select ws_a from ids), (select a from vids),
    array_fill(current_date, array[array_length((select a from vids), 1)]))::text,
  (select coalesce(json_agg(t), '[]'::json)::text from tracking.video_rows_at((select ws_a from ids), (select a from vids),
    array_fill(current_date, array[array_length((select a from vids), 1)])) t),
  'shared rows are video_rows_at''s');
reset role;
select is((select count(*) from tracking_cache.responses where key = '~catalog'), 1::bigint,
  'the catalog is stored once for this version');
select is(
  (select body from tracking_cache.responses
   where key = tracking.rows_at_key((select a from vids),
     array_fill(current_date, array[array_length((select a from vids), 1)]))),
  (select coalesce(json_agg(t), '[]'::json)::text from tracking.video_rows_at((select ws_a from ids), (select a from vids),
    array_fill(current_date, array[array_length((select a from vids), 1)])) t),
  'shared rows are stored under rows_at_key');
select is(
  (select array_agg(p.oid::regprocedure::text order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'tracking'
     and p.proname in ('api_cache_get', 'api_cache_put', 'prune_api_cache', 'shared_read_store', 'rows_at_key',
                       'video_catalog_json', 'video_catalog_shared', 'daily_totals_shared', 'video_rows_at_shared')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  null,
  'no member or anonymous caller can run any cache function');
insert into tracking.data_changes (xact) values ('67'::xid8);
select is((select count(*) from tracking_cache.responses where key = '~catalog' and version = tracking.data_version()), 0::bigint,
  'a new version has no stored catalog until one is computed');
select test_fixtures.login((select user_a from ids));
select throws_ok($$ select tracking.video_catalog_shared((select ws_a from ids)) $$, '42501', null,
  'a member cannot call the shared reads');
reset role;

select * from finish();
rollback;
