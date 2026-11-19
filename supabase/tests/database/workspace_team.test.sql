-- Settings > Team. Only an owner adds, re-roles or removes members,
-- through PostgREST as well as the API, and a workspace keeps one owner.
begin;
\ir ../fixtures/seed.psql
select plan(30);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000040'::uuid as owner_id,
  'bbbbbbbb-0000-0000-0000-000000000040'::uuid as member_id,
  'cccccccc-0000-0000-0000-000000000040'::uuid as outsider_id,
  'dddddddd-0000-0000-0000-000000000040'::uuid as second_owner,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000040', 'o40') as ws;
grant select on ids to authenticated, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, member_id, 'member' from ids;

select is((select timezone from public.workspaces where id = (select ws from ids)), 'UTC',
  'a workspace defaults to UTC');

-- A member.
select test_fixtures.login((select member_id from ids));
select is((select count(*) from public.workspace_members where workspace_id = (select ws from ids)),
  2::bigint, 'a member sees the team');
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws, outsider_id, 'member' from ids $$,
  '42501', null, 'a member cannot invite');
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws, outsider_id, 'owner' from ids $$,
  '42501', null, 'a member cannot add an owner');
select is_empty(
  $$ update public.workspace_members set role = 'owner'
     where user_id = (select member_id from ids) returning 1 $$,
  'a member cannot promote themselves (no row matches)');
select is_empty(
  $$ update public.workspace_members set role = 'member'
     where user_id = (select owner_id from ids) returning 1 $$,
  'a member cannot demote the owner');
select is_empty(
  $$ delete from public.workspace_members where user_id = (select owner_id from ids) returning 1 $$,
  'a member cannot remove the owner');
select is_empty(
  $$ delete from public.workspace_members where user_id = (select member_id from ids) returning 1 $$,
  'a member cannot even remove themselves');
select is_empty(
  $$ update public.workspaces set name = 'renamed', timezone = 'America/Chicago'
     where id = (select ws from ids) returning 1 $$,
  'a member cannot change the workspace name or timezone');
reset role;

-- An outsider cannot add themselves to somebody else's workspace.
select test_fixtures.login((select outsider_id from ids));
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws, outsider_id, 'owner' from ids $$,
  '42501', null, 'an outsider cannot join a workspace as owner');
reset role;

-- The owner.
select test_fixtures.login((select owner_id from ids));
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws, second_owner, 'member' from ids $$,
  '42501', null, 'not even the owner inserts members through PostgREST');
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws, second_owner, 'owner' from ids $$,
  '42501', null, 'nor an owner of their own workspace, whatever the role');
select throws_ok(
  $$ update public.workspaces set created_by = (select second_owner from ids)
     where id = (select ws from ids) $$,
  '42501', null, 'an owner cannot change created_by (the operator check reads it)');
reset role;
-- The invite route runs as service_role.
set local role service_role;
select lives_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws, second_owner, 'member' from ids $$,
  'the API (service_role) adds members');
select lives_ok(
  $$ update public.workspaces set created_by = created_by where id = (select ws from ids) $$,
  'service_role is not blocked by the created_by guard');
reset role;
select test_fixtures.login((select owner_id from ids));
select lives_ok(
  $$ update public.workspace_members set role = 'owner' where user_id = (select second_owner from ids) $$,
  'the owner changes a role');
select lives_ok(
  $$ update public.workspaces set name = 'renamed', timezone = 'America/Chicago'
     where id = (select ws from ids) $$,
  'the owner renames the workspace and sets its timezone');
select throws_ok(
  $$ update public.workspaces set timezone = 'Mars/Olympus' where id = (select ws from ids) $$,
  '22023', null, 'an unknown timezone is refused');
select lives_ok(
  $$ delete from public.workspace_members where user_id = (select member_id from ids) $$,
  'the owner removes a member');
select lives_ok(
  $$ delete from public.workspace_members where user_id = (select second_owner from ids) $$,
  'the owner removes another owner');
select throws_ok(
  $$ delete from public.workspace_members where user_id = (select owner_id from ids) $$,
  '23514', null, 'the last owner cannot be removed');
select throws_ok(
  $$ update public.workspace_members set role = 'member' where user_id = (select owner_id from ids) $$,
  '23514', null, 'the last owner cannot be demoted');
reset role;

-- Onboarding: the security-definer RPC still makes the creator the owner.
select test_fixtures.login((select outsider_id from ids));
select lives_ok(
  $$ create temp table made as select public.create_workspace_with_owner('onboarded', false) as id $$,
  'a new user creates a workspace through the onboarding RPC');
select is(
  (select m.role::text from public.workspace_members m
   where m.workspace_id = (select id from made) and m.user_id = (select outsider_id from ids)),
  'owner', 'the creator is its owner');
select is(
  (select w.created_by from public.workspaces w where w.id = (select id from made)),
  (select outsider_id from ids), 'and its created_by');
reset role;

-- The guard locks the workspace row before it counts owners, so two owners
-- demoting each other at once cannot both pass (verified with two sessions).
select matches(pg_get_functiondef('public.workspace_members_guard'::regproc), 'for update',
  'the guard locks the workspace row before counting owners');
select is((select proconfig from pg_proc where oid = 'public.workspace_members_guard'::regproc),
  array['search_path=""'], 'the guard pins an empty search_path');
select is(has_function_privilege('anon', 'public.workspace_members_guard()', 'execute'), false,
  'anon cannot execute the guard');
select is(has_function_privilege('authenticated', 'public.workspace_members_guard()', 'execute'), false,
  'authenticated cannot execute the guard');
select is(has_function_privilege('anon', 'public.workspaces_check_timezone()', 'execute'), false,
  'anon cannot execute the timezone check');

select * from finish();
rollback;
