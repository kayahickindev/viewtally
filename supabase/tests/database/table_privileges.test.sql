-- Table privileges for anon and signed-in users are exactly what the
-- policies and the app use. anon holds nothing on any table; a signed-in
-- user holds a write privilege only where some policy allows that write, and
-- never TRUNCATE, TRIGGER, REFERENCES or MAINTAIN. Videos are read-only to
-- every signed-in user. A table or function a later migration adds to public
-- starts closed as well.
begin;
\ir ../fixtures/seed.psql
select plan(21);

select results_eq(
  $$ select format('%s.%s', n.nspname, c.relname) collate "default",
            case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
            string_agg(a.privilege_type, ',' order by a.privilege_type)
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     cross join lateral aclexplode(c.relacl) a
     where n.nspname in ('public', 'tracking', 'tracking_cache')
       and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
       and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole)
     group by 1, 2
     order by 1, 2 $$,
  $$ values
       ('public.workspace_members', 'authenticated', 'DELETE,SELECT,UPDATE'),
       ('public.workspaces', 'authenticated', 'DELETE,INSERT,SELECT,UPDATE'),
       ('tracking.account_snapshots', 'authenticated', 'SELECT'),
       ('tracking.collection_accounts', 'authenticated', 'INSERT,SELECT,UPDATE'),
       ('tracking.collection_items', 'authenticated', 'INSERT,SELECT,UPDATE'),
       ('tracking.collections', 'authenticated', 'INSERT,SELECT,UPDATE'),
       ('tracking.creator_accounts', 'authenticated', 'SELECT,UPDATE'),
       ('tracking.creator_groups', 'authenticated', 'SELECT'),
       ('tracking.creators', 'authenticated', 'INSERT,SELECT,UPDATE'),
       ('tracking.org_daily', 'authenticated', 'SELECT'),
       ('tracking.org_views_series', 'authenticated', 'SELECT'),
       ('tracking.payout_lines', 'authenticated', 'SELECT'),
       ('tracking.payout_periods', 'authenticated', 'SELECT'),
       ('tracking.snapshot_exclusions', 'authenticated', 'SELECT'),
       ('tracking.sync_runs', 'authenticated', 'SELECT'),
       ('tracking.video_daily', 'authenticated', 'SELECT'),
       ('tracking.video_snapshots', 'authenticated', 'SELECT'),
       ('tracking.videos', 'authenticated', 'SELECT') $$,
  'anon holds no table privilege; a signed-in user holds exactly these');

select is_empty(
  $$ select c.oid::regclass, a.attname
     from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'tracking', 'tracking_cache') and a.attacl is not null $$,
  'no column privileges widen the table privileges');

select is_empty(
  $$ select n.nspname || '.' || c.relname, a.privilege_type
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     cross join lateral aclexplode(c.relacl) a
     where n.nspname in ('public', 'tracking') and c.relkind in ('r', 'p')
       and a.grantee = 'authenticated'::regrole
       and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE')
       and not exists (
         select 1 from pg_policies p
         where p.schemaname = n.nspname and p.tablename = c.relname
           and p.cmd in (a.privilege_type, 'ALL')
           and ('authenticated' = any(p.roles) or 'public' = any(p.roles))) $$,
  'every write privilege a signed-in user holds has a policy that can allow it');

select is_empty(
  $$ select d.defaclobjtype, a.privilege_type, a.grantee::regrole
     from pg_default_acl d
     join pg_namespace n on n.oid = d.defaclnamespace
     cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole and n.nspname in ('public', 'tracking', 'tracking_cache')
       and d.defaclobjtype in ('r', 'S', 'f')
       and a.grantee in ('anon'::regrole, 'authenticated'::regrole) $$,
  'a table, sequence or function a later migration adds is not granted to anon or signed-in users by default');

-- What a later migration would get: a new public table starts closed.
create table public.later_table (id int);
select ok(
  not has_table_privilege('anon', 'public.later_table', 'select')
  and not has_table_privilege('authenticated', 'public.later_table', 'select,insert,update,delete,truncate'),
  'a new public table grants nothing to anon or signed-in users');
drop table public.later_table;

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000092'::uuid as owner_id,
  'bbbbbbbb-0000-0000-0000-000000000092'::uuid as member_id,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000092', 'p92') as ws;
grant select on ids to authenticated, anon, service_role;
insert into public.workspace_members (workspace_id, user_id, role)
  select ws, member_id, 'member'::public.workspace_role from ids;

-- anon: nothing ---------------------------------------------------------------
set local role anon;
select throws_ok($$ select count(*) from public.workspaces $$, '42501', null,
  'anon cannot read workspaces');
select throws_ok($$ select count(*) from public.workspace_members $$, '42501', null,
  'anon cannot read workspace members');
select throws_ok($$ update public.workspaces set name = 'x' $$, '42501', null,
  'anon cannot update workspaces');
select throws_ok($$ delete from public.workspace_members $$, '42501', null,
  'anon cannot delete workspace members');
reset role;

-- A member: reads, and the app's own writes ---------------------------------------
select test_fixtures.login((select member_id from ids));
select is((select count(*) from public.workspace_members where workspace_id = (select ws from ids)), 2::bigint,
  'a member reads the team');
select lives_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws, 'Grants' from ids $$,
  'a member still creates a collection');
select throws_ok($$ delete from tracking.videos where workspace_id = (select ws from ids) $$, '42501', null,
  'a member holds no DELETE on videos');
select throws_ok($$ update tracking.videos set is_removed = true where workspace_id = (select ws from ids) $$,
  '42501', null, 'a member holds no UPDATE on videos');
select throws_ok($$ insert into tracking.videos (workspace_id, platform, external_id, url) select ws, 'tiktok', 'g92', 'https://e.com/g92' from ids $$,
  '42501', null, 'a member holds no INSERT on videos');
select throws_ok($$ update tracking.sync_runs set status = 'failed' $$, '42501', null,
  'a member holds no UPDATE on sync_runs');
select throws_ok($$ insert into tracking.video_daily (workspace_id, video_id, day, method) select ws, gen_random_uuid(), current_date, 'interpolated' from ids $$,
  '42501', null, 'a member holds no INSERT on video_daily');
select throws_ok($$ truncate public.workspace_members $$, '42501', null,
  'a member cannot truncate workspace_members');
select throws_ok($$ truncate public.workspaces $$, '42501', null,
  'a member cannot truncate workspaces');
reset role;

-- The owner: the writes its policies allow ----------------------------------------
select test_fixtures.login((select owner_id from ids));
select isnt_empty(
  $$ update public.workspaces set name = 'Granted', timezone = 'America/Chicago'
     where id = (select ws from ids) returning 1 $$,
  'the owner renames the workspace and sets its timezone');
select throws_ok($$ truncate public.workspace_members $$, '42501', null,
  'the owner cannot truncate workspace_members either');
reset role;

select is((select count(*) from public.workspace_members where workspace_id = (select ws from ids)), 2::bigint,
  'the team is intact');

select * from finish();
rollback;
