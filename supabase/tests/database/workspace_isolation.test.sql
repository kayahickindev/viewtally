-- A workspace and its team are visible only to its own members. An owner,
-- a member and a viewer of one workspace read its row and its members, and
-- never another workspace's; a signed-in user with no membership reads none.
begin;
\ir ../fixtures/seed.psql
select plan(22);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000094'::uuid as a_owner,
  'bbbbbbbb-0000-0000-0000-000000000094'::uuid as a_member,
  'cccccccc-0000-0000-0000-000000000094'::uuid as a_viewer,
  'dddddddd-0000-0000-0000-000000000094'::uuid as b_owner,
  'eeeeeeee-0000-0000-0000-000000000094'::uuid as b_member,
  'ffffffff-0000-0000-0000-000000000094'::uuid as both_member,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000094', 'a94') as ws_a,
  test_fixtures.seed_workspace('dddddddd-0000-0000-0000-000000000094', 'b94') as ws_b;
grant select on ids to authenticated, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws_a, a_member, 'member'::public.workspace_role from ids
  union all select ws_a, a_viewer, 'viewer'::public.workspace_role from ids
  union all select ws_b, b_member, 'member'::public.workspace_role from ids
  union all select ws_a, both_member, 'member'::public.workspace_role from ids
  union all select ws_b, both_member, 'viewer'::public.workspace_role from ids;

-- What the current user sees: (workspaces seen, of them B, members seen, of them B's).
create function pg_temp.seen() returns table (workspaces bigint, b_rows bigint, members bigint, b_members bigint)
language sql as $$
  select (select count(*) from public.workspaces),
         (select count(*) from public.workspaces where id = (select ws_b from ids)),
         (select count(*) from public.workspace_members),
         (select count(*) from public.workspace_members where workspace_id = (select ws_b from ids))
$$;
-- New functions run for no one but their owner until granted.
grant execute on function pg_temp.seen() to authenticated;

-- Workspace A's owner, member and viewer ------------------------------------------
select test_fixtures.login((select a_owner from ids));
select results_eq($$ select * from pg_temp.seen() $$, $$ values (1::bigint, 0::bigint, 4::bigint, 0::bigint) $$,
  'A''s owner reads A and its 4 members, nothing of B');
select is((select id from public.workspaces), (select ws_a from ids), 'and the one workspace it reads is A');
select is_empty(
  $$ update public.workspaces set name = 'taken' where id = (select ws_b from ids) returning 1 $$,
  'A''s owner cannot rename B');
select is_empty(
  $$ delete from public.workspace_members where workspace_id = (select ws_b from ids) returning 1 $$,
  'A''s owner cannot remove B''s members');
reset role;

select test_fixtures.login((select a_member from ids));
select results_eq($$ select * from pg_temp.seen() $$, $$ values (1::bigint, 0::bigint, 4::bigint, 0::bigint) $$,
  'A''s member reads A and its members, nothing of B');
select is_empty(
  $$ select 1 from public.workspaces where id = (select ws_b from ids) $$,
  'A''s member cannot read B''s row by its id');
select is_empty(
  $$ select 1 from public.workspace_members where user_id = (select b_owner from ids) $$,
  'A''s member cannot read B''s owner');
select is_empty(
  $$ select m.role, w.name from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
     where w.id = (select ws_b from ids) $$,
  'nor B through a join');
reset role;

select test_fixtures.login((select a_viewer from ids));
select results_eq($$ select * from pg_temp.seen() $$, $$ values (1::bigint, 0::bigint, 4::bigint, 0::bigint) $$,
  'A''s viewer reads A and its members, nothing of B');
reset role;

-- Workspace B's member: the mirror image --------------------------------------------
select test_fixtures.login((select b_member from ids));
select results_eq(
  $$ select (select count(*) from public.workspaces),
            (select count(*) from public.workspaces where id = (select ws_a from ids)),
            (select count(*) from public.workspace_members),
            (select count(*) from public.workspace_members where workspace_id = (select ws_a from ids)) $$,
  $$ values (1::bigint, 0::bigint, 3::bigint, 0::bigint) $$,
  'B''s member reads B and its 3 members, nothing of A');
select is_empty(
  $$ select 1 from public.workspace_members where user_id = (select a_viewer from ids) $$,
  'B''s member cannot read A''s viewer');
reset role;

-- A user in both reads both -------------------------------------------------------------
select test_fixtures.login((select both_member from ids));
select is((select count(*) from public.workspaces), 2::bigint, 'a user in both workspaces reads both');
select is((select count(*) from public.workspace_members), 7::bigint, 'and both teams');
reset role;

-- A signed-in user in no workspace ---------------------------------------------------------
select test_fixtures.login('99999999-0000-0000-0000-000000000094');
select is((select count(*) from public.workspaces), 0::bigint, 'a user in no workspace reads no workspace');
select is((select count(*) from public.workspace_members), 0::bigint, 'and no member');
select ok(not public.is_workspace_member((select ws_a from ids)), 'and is no member of A');
select is_empty(
  $$ update public.workspaces set name = 'taken' where id = (select ws_a from ids) returning 1 $$,
  'and cannot rename it');
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     select ws_a, '99999999-0000-0000-0000-000000000094', 'viewer' from ids $$,
  '42501', null, 'and cannot join it');
reset role;

-- The owner's own writes still work -----------------------------------------------------------
select test_fixtures.login((select a_owner from ids));
select isnt_empty(
  $$ update public.workspaces set name = 'Renamed A' where id = (select ws_a from ids) returning 1 $$,
  'A''s owner renames A');
select isnt_empty(
  $$ update public.workspace_members set role = 'viewer' where workspace_id = (select ws_a from ids)
       and user_id = (select a_member from ids) returning 1 $$,
  'and changes a member''s role');
reset role;

select is((select name from public.workspaces where id = (select ws_b from ids)), 'ws b94', 'B is untouched');
select is((select count(*) from public.workspace_members where workspace_id = (select ws_b from ids)), 3::bigint,
  'and so is its team');

select * from finish();
rollback;
