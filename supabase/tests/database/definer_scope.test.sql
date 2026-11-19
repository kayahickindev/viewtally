-- Security-definer functions a signed-in user can call answer only about
-- workspaces the caller belongs to. Run marks carry no workspace, so
-- pending_run_writes answers the server alone: a signed-in owner, member,
-- viewer or outsider learns nothing about any collector run, and anon cannot
-- call it. The list of definer functions open to signed-in users is pinned,
-- so a new one is reviewed before it ships.
begin;
\ir ../fixtures/seed.psql
select plan(17);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000093'::uuid as owner_id,
  'bbbbbbbb-0000-0000-0000-000000000093'::uuid as member_id,
  'cccccccc-0000-0000-0000-000000000093'::uuid as viewer_id,
  'dddddddd-0000-0000-0000-000000000093'::uuid as outsider_id,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000093', 'd93') as ws,
  test_fixtures.seed_workspace('dddddddd-0000-0000-0000-000000000093', 'x93') as other_ws;
grant select on ids to authenticated, anon, service_role;
insert into public.workspace_members (workspace_id, user_id, role)
  select ws, member_id, 'member'::public.workspace_role from ids
  union all select ws, viewer_id, 'viewer'::public.workspace_role from ids;

-- A collector run is writing (for the other workspace): its mark is pending.
insert into tracking_cache.deferred_marks (xact, run_id, first_at)
values ('12345'::xid8, gen_random_uuid(), '2026-11-18T09:00Z');

create temp table vid as
select id from tracking.videos where workspace_id = (select ws from ids);
grant select on vid to authenticated;
-- A committed reading of the workspace's video (the seeded one is excluded).
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select (select ws from ids), id, '2026-10-01T05:00Z', 'public', 1500 from vid;

-- The server reads the marks ------------------------------------------------------
select results_eq(
  $$ select first_at, xacts from tracking.pending_run_writes() $$,
  $$ values ('2026-11-18T09:00Z'::timestamptz, array[12345]::bigint[]) $$,
  'the database owner reads the pending run marks');
set local role service_role;
select results_eq(
  $$ select first_at, xacts from tracking.pending_run_writes() $$,
  $$ values ('2026-11-18T09:00Z'::timestamptz, array[12345]::bigint[]) $$,
  'the API (service_role) reads them');
reset role;

-- Signed-in users read none ---------------------------------------------------------
select test_fixtures.login((select owner_id from ids));
select results_eq(
  $$ select first_at, xacts from tracking.pending_run_writes() $$,
  $$ values (null::timestamptz, '{}'::bigint[]) $$,
  'an owner reads no run marks');
select is(
  (select views from tracking.payout_views_at(array[(select id from vid)], array[date '2026-10-01'], '2026-10-01')),
  1500::bigint, 'and its own payout_views_at still answers from its committed readings');
reset role;

select test_fixtures.login((select member_id from ids));
select results_eq(
  $$ select first_at, xacts from tracking.pending_run_writes() $$,
  $$ values (null::timestamptz, '{}'::bigint[]) $$,
  'a member reads no run marks');
reset role;

select test_fixtures.login((select viewer_id from ids));
select results_eq(
  $$ select first_at, xacts from tracking.pending_run_writes() $$,
  $$ values (null::timestamptz, '{}'::bigint[]) $$,
  'a viewer reads no run marks');
reset role;

select test_fixtures.login('eeeeeeee-0000-0000-0000-000000000093');
select results_eq(
  $$ select first_at, xacts from tracking.pending_run_writes() $$,
  $$ values (null::timestamptz, '{}'::bigint[]) $$,
  'a signed-in user with no workspace reads no run marks');
reset role;

set local role anon;
select throws_ok($$ select * from tracking.pending_run_writes() $$, '42501', null,
  'anon cannot call it');
reset role;

-- The other definer functions open to signed-in users stay within the caller's workspaces.
select test_fixtures.login((select outsider_id from ids));
select ok(not public.is_workspace_member((select ws from ids)),
  'the membership checks answer only about the caller');
select is_empty(
  $$ select * from tracking.lens_fresh((select ws from ids), array(select id from vid)) $$,
  'lens_fresh answers nothing for a workspace the caller is not in');
select is_empty(
  $$ select * from tracking.lens_rebased_stored((select ws from ids), array(select id from vid), array[date '2026-10-01']) $$,
  'lens_rebased_stored answers nothing for a workspace the caller is not in');
select is_empty(
  $$ select * from tracking.lens_stored_totals((select ws from ids), array(select id from vid), '2026-10-01', '2026-10-02') $$,
  'lens_stored_totals answers nothing for a workspace the caller is not in');
reset role;

-- And their positive side: the owner gets the lens store of its own workspace.
create temp table refreshed as select tracking.lens_refresh((select ws from ids), array(select id from vid)) as n;
select test_fixtures.login((select owner_id from ids));
select isnt_empty(
  $$ select * from tracking.lens_fresh((select ws from ids), array(select id from vid)) $$,
  'lens_fresh answers the caller''s own workspace');
reset role;
select test_fixtures.login((select outsider_id from ids));
select lives_ok(
  $$ select public.create_workspace_with_owner('Outsider''s own', false) $$,
  'create_workspace_with_owner makes a workspace for the caller only');
reset role;
select is(
  (select array_agg(m.user_id) from public.workspace_members m
   join public.workspaces w on w.id = m.workspace_id where w.name = 'Outsider''s own'),
  array[(select outsider_id from ids)], 'with the caller as its one member');

select results_eq(
  $$ select format('%s.%s(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) collate "default"
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.prosecdef and n.nspname in ('public', 'tracking', 'tracking_cache')
       and (has_function_privilege('authenticated', p.oid, 'execute')
            or has_function_privilege('anon', p.oid, 'execute'))
     order by 1 $$,
  $$ values
       ('public.create_workspace_with_owner(text, boolean)'),
       ('public.is_workspace_member(uuid)'),
       ('public.is_workspace_owner(uuid)'),
       ('public.is_workspace_writer(uuid)'),
       ('tracking.lens_fresh(uuid, uuid[])'),
       ('tracking.lens_rebased_stored(uuid, uuid[], date[])'),
       ('tracking.lens_stored_totals(uuid, uuid[], date, date)'),
       ('tracking.pending_run_writes()') $$,
  'exactly these security-definer functions are open to signed-in users, none to anon');
select ok(
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where p.prosecdef and n.nspname in ('public', 'tracking', 'tracking_cache')
                and has_function_privilege('anon', p.oid, 'execute')),
  'anon runs no security-definer function of ours');

select * from finish();
rollback;
