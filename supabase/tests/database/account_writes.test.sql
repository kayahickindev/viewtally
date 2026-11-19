-- Members add accounts only through
-- /api/v1/accounts (service_role), which caps and checks every line.
-- PostgREST must not let them insert creator_accounts rows directly.
begin;
\ir ../fixtures/seed.psql
select plan(3);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000037'::uuid as user_a,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000037', 'w37') as ws_a;
grant select on ids to authenticated, service_role;

select test_fixtures.login((select user_a from ids));
select isnt_empty(
  $$ select 1 from tracking.creator_accounts where workspace_id = (select ws_a from ids) $$,
  'members still read their accounts');
select throws_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle)
     select ws_a, 'instagram', 'junk' from ids $$,
  '42501', null, 'members cannot insert accounts through PostgREST');
reset role;

set local role service_role;
select lives_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle)
     select ws_a, 'instagram', 'added_by_api' from ids $$,
  'the API (service_role) adds accounts');
reset role;

select * from finish();
rollback;
