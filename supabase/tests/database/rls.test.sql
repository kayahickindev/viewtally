begin;
\ir ../fixtures/seed.psql
select plan(15);

-- Two workspaces, each with one row in every tracking table.
create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as user_a,
  'bbbbbbbb-0000-0000-0000-000000000002'::uuid as user_b,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000001', 'a') as ws_a,
  test_fixtures.seed_workspace('bbbbbbbb-0000-0000-0000-000000000002', 'b') as ws_b;
grant select on ids to authenticated, anon, service_role;

-- Every RLS-protected relation in tracking, views included.
create temp table rels as
select n.nspname || '.' || c.relname as rel
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'tracking' and c.relkind in ('r', 'v')
  -- The API cache's data version marks: no workspace, no grants.
  and n.nspname || '.' || c.relname <> 'tracking.data_changes';
grant select on rels to authenticated, anon;

select is((select count(*) from rels), 16::bigint, '15 tables and 1 view in tracking');

select is(
  (select array_agg(n.nspname || '.' || c.relname order by 1)
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'tracking', 'tracking_cache') and c.relkind = 'r' and not c.relrowsecurity),
  null,
  'row-level security is on for every table'
);
select is(
  (select array_agg(c.relname order by 1)
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'tracking' and c.relkind = 'v'
     and not coalesce('security_invoker=true' = any(c.reloptions), false)),
  null,
  'every view runs with the caller''s rights, so RLS applies through them'
);

-- Counts every relation as the current role: rows visible in ws, rows visible elsewhere.
create or replace function pg_temp.visible(p_ws uuid)
returns table (rel text, mine bigint, others bigint)
language plpgsql as $$
declare r text;
begin
  for r in select rels.rel from rels order by 1 loop
    rel := r;
    execute format('select count(*) filter (where workspace_id = $1), count(*) filter (where workspace_id <> $1) from %s', r)
      into mine, others using p_ws;
    return next;
  end loop;
end $$;
-- New functions run for no one but their owner until granted.
grant execute on function pg_temp.visible(uuid) to authenticated, anon;

-- As user A.
select test_fixtures.login((select user_a from ids));
select is(
  (select array_agg(rel order by rel) from pg_temp.visible((select ws_a from ids)) where mine = 0),
  null, 'user A sees its own row in every table and view');
select is(
  (select array_agg(rel order by rel) from pg_temp.visible((select ws_a from ids)) where others > 0),
  null, 'user A sees nothing from workspace B in any table or view');

select throws_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws_b, 'intruder' from ids $$,
  '42501', null, 'user A cannot insert into workspace B');
select is_empty(
  $$ update tracking.creators set name = 'renamed' where workspace_id = (select ws_b from ids) returning id $$,
  'user A cannot update workspace B rows');
select throws_ok(
  $$ update tracking.creators set workspace_id = (select ws_b from ids) where workspace_id = (select ws_a from ids) $$,
  '42501', null, 'user A cannot move a row into workspace B');
select throws_ok(
  $$ delete from tracking.collections where workspace_id = (select ws_b from ids) $$,
  '42501', null, 'members delete no collection (history is kept; delete_collection soft-deletes)');

-- A row in A's workspace cannot point at B's rows (composite workspace FKs).
select test_fixtures.login((select user_b from ids));
create temp table b_video as select id from tracking.videos;
grant select on b_video to authenticated;
select test_fixtures.login((select user_a from ids));
select throws_ok(
  $$ insert into tracking.collection_items (workspace_id, collection_id, video_id)
     select ws_a, (select id from tracking.collections limit 1), (select id from b_video) from ids $$,
  '23503', null, 'user A cannot add workspace B''s video to its collection');

-- Members edit config, but history and job tables are written by the server only.
select lives_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws_a, 'new creator' from ids $$,
  'user A can add a creator to its workspace');
select throws_ok(
  $$ insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
     select ws_a, (select id from tracking.videos limit 1), now(), 'public', 1 from ids $$,
  '42501', null, 'members cannot write snapshots');
-- As user B: the mirror image.
select test_fixtures.login((select user_b from ids));
select is(
  (select array_agg(rel order by rel) from pg_temp.visible((select ws_b from ids)) where mine = 0 or others > 0),
  null, 'user B sees exactly its own rows in every table and view');

-- Anonymous: nothing at all.
reset role;
set local role anon;
select throws_ok($$ select count(*) from tracking.videos $$, '42501', null, 'anon has no access to tracking');

-- A user with no membership sees nothing.
select test_fixtures.login('cccccccc-0000-0000-0000-000000000003');
select is(
  (select sum(mine + others) from pg_temp.visible((select ws_a from ids))),
  0::numeric, 'a signed-in non-member sees no rows anywhere');

select * from finish();
rollback;
