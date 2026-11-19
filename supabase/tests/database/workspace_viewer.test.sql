-- A viewer reads what a member reads and
-- writes nothing; a member keeps every write it had.
begin;
\ir ../fixtures/seed.psql
select plan(23);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000082'::uuid as owner_id,
  'bbbbbbbb-0000-0000-0000-000000000082'::uuid as member_id,
  'cccccccc-0000-0000-0000-000000000082'::uuid as viewer_id,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000082', 'v82') as ws;
grant select on ids to authenticated, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, member_id, 'member'::public.workspace_role from ids
  union all select ws, viewer_id, 'viewer'::public.workspace_role from ids;

create temp table t as
with acc as (
  select id from tracking.creator_accounts where workspace_id = (select ws from ids) limit 1
), v as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
  select (select ws from ids), acc.id, 'tiktok', 'v82', 'https://e.com/v82' from acc
  returning id
), c as (
  insert into tracking.collections (workspace_id, name) select ws, 'Seeded' from ids returning id
), cr as (
  insert into tracking.creators (workspace_id, name) select ws, 'Kai' from ids returning id
)
select (select id from acc) as acc, (select id from v) as video, (select id from c) as coll,
  (select id from cr) as creator;
grant select on t to authenticated, service_role;

create temp table seen as
select
  (select count(*) from tracking.videos where workspace_id = (select ws from ids)) as videos,
  (select count(*) from tracking.collections where workspace_id = (select ws from ids)) as colls,
  (select count(*) from tracking.creators where workspace_id = (select ws from ids)) as creators;
grant select on seen to authenticated;

-- The viewer reads -----------------------------------------------------------
select test_fixtures.login((select viewer_id from ids));
select ok(public.is_workspace_member((select ws from ids)), 'a viewer is a member for reads');
select ok(not public.is_workspace_writer((select ws from ids)), 'a viewer is not a writer');
select is((select count(*) from tracking.videos where workspace_id = (select ws from ids)),
  (select videos from seen), 'a viewer sees the videos');
select is((select count(*) from tracking.collections where workspace_id = (select ws from ids)),
  (select colls from seen), 'a viewer sees the collections');
select is((select count(*) from tracking.creators where workspace_id = (select ws from ids)),
  (select creators from seen), 'a viewer sees the roster');
select is((select count(*) from public.workspace_members where workspace_id = (select ws from ids)),
  3::bigint, 'a viewer sees the team');

-- ... and writes nothing ----------------------------------------------------
select throws_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws, 'ViewerMade' from ids $$,
  '42501', null, 'a viewer cannot create a collection');
select is_empty(
  $$ update tracking.collections set name = 'Renamed' where id = (select coll from t) returning 1 $$,
  'a viewer cannot rename a collection');
select throws_ok(
  $$ select tracking.delete_collection((select coll from t)) $$,
  null, null, 'a viewer cannot delete a collection');
select throws_ok(
  $$ insert into tracking.collection_items (workspace_id, collection_id, video_id)
     select (select ws from ids), coll, video from t $$,
  '42501', null, 'a viewer cannot add a video to a collection');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
     select ws, 'tiktok', 'viewer', 'https://e.com/viewer', 'single' from ids $$,
  '42501', null, 'a viewer cannot track a video');
select throws_ok(
  $$ update tracking.videos set is_hidden = true where id = (select video from t) $$,
  '42501', null, 'a viewer cannot change a video');
select is_empty(
  $$ update tracking.creator_accounts set status = 'archived' where id = (select acc from t) returning 1 $$,
  'a viewer cannot stop tracking an account');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws, 'Sneaky' from ids $$,
  '42501', null, 'a viewer cannot add a creator to the roster');
select is_empty(
  $$ update tracking.creators set pay_terms = '{"x":1}' where id = (select creator from t) returning 1 $$,
  'a viewer cannot change pay terms');
select is_empty(
  $$ update public.workspace_members set role = 'owner'
     where user_id = (select viewer_id from ids) returning 1 $$,
  'a viewer cannot promote themselves');
reset role;

-- A member keeps its writes ---------------------------------------------------
select test_fixtures.login((select member_id from ids));
select ok(public.is_workspace_writer((select ws from ids)), 'a member is a writer');
select lives_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws, 'MemberMade' from ids $$,
  'a member still creates a collection');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
     select ws, 'tiktok', 'member', 'https://e.com/member', 'single' from ids $$,
  '42501', null, 'a member tracks a video through the API, never by writing videos');
reset role;

-- The owner makes and unmakes viewers -----------------------------------------
select test_fixtures.login((select owner_id from ids));
select isnt_empty(
  $$ update public.workspace_members set role = 'viewer'
     where user_id = (select member_id from ids) returning 1 $$,
  'an owner can make a member a viewer');
select isnt_empty(
  $$ update public.workspace_members set role = 'member'
     where user_id = (select member_id from ids) returning 1 $$,
  'and a viewer a member again');
reset role;

-- No write path admits a viewer: every non-SELECT policy that names the member
-- check has moved to the writer check (the owner-only team table aside), so a
-- later migration that adds one fails here.
select is_empty(
  $$ select schemaname, tablename, policyname from pg_policies
     where schemaname in ('public', 'tracking', 'storage')
       and cmd <> 'SELECT'
       and (coalesce(qual, '') || coalesce(with_check, '')) ~ '(is_workspace_member\(|workspace_members)'
       and not (schemaname = 'public' and tablename = 'workspace_members') $$,
  'every write policy checks is_workspace_writer');
select is_empty(
  $$ select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.prosecdef and n.nspname in ('public', 'tracking')
       and has_function_privilege('authenticated', p.oid, 'execute')
       and p.prosrc ~* '(insert|update|delete)\s'
       and p.prosrc ~ 'is_workspace_member\(' $$,
  'no security-definer write function admits a viewer');

select * from finish();
rollback;
