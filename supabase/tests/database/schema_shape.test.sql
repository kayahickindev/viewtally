-- The baseline's shape: the schemas, public tables, maintenance jobs, storage
-- bucket and reference rows the tracker needs, and nothing else of ours.
begin;
select plan(14);

select is(
  (select array_agg(nspname::text order by nspname) from pg_namespace
    where nspname in ('public', 'tracking', 'tracking_cache')),
  array['public', 'tracking', 'tracking_cache'],
  'the three schemas exist');

select tables_are('public', array['workspaces', 'workspace_members'],
  'public holds only workspaces and their members');

select columns_are('public', 'workspaces',
  array['id', 'name', 'created_by', 'created_at', 'onboarding_completed_at', 'logo_url', 'timezone'],
  'workspaces keeps only the columns the app reads');

select enum_has_labels('public', 'workspace_role', array['owner', 'member', 'viewer'],
  'workspace roles: owner, member, viewer');

select policies_are('public', 'workspaces', array[
  'authenticated can create workspace', 'members can view workspace',
  'owners can delete workspace', 'owners can update workspace'
], 'workspaces has its four policies');
select policies_are('public', 'workspace_members', array[
  'members can view their members', 'owners can delete members', 'owners can update members'
], 'workspace_members has its three policies');

select triggers_are('public', 'workspaces', array[
  'workspaces_add_owner_member', 'workspaces_check_timezone', 'workspaces_guard_provider_update',
  'workspaces_set_created_by'
], 'workspaces has its triggers');

select is_empty(
  $$ select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'tracking', 'tracking_cache') and c.relkind in ('r', 'p')
       and not c.relrowsecurity $$,
  'every table has row-level security');

select results_eq(
  $$ select jobname::text, schedule::text, command::text from cron.job order by jobname $$,
  $$ values
       ('tracking-compact-data-changes', '17 * * * *', 'select tracking.compact_data_changes()'),
       ('tracking-lens-refresh', '*/5 * * * *', 'call tracking.lens_refresh_due()'),
       ('tracking-prune-api-cache', '23 * * * *', 'select tracking.prune_api_cache()'),
       ('tracking-sweep-run-marks', '*/5 * * * *', 'select tracking.sweep_deferred_marks()') $$,
  'exactly the four in-database maintenance jobs, all SQL');

select results_eq(
  $$ select id::text, public from storage.buckets where id = 'video-thumbnails' $$,
  $$ values ('video-thumbnails', false) $$,
  'the private video-thumbnails bucket exists');

select is_empty(
  $$ select n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'tracking', 'tracking_cache')
       and p.prosrc ~* '(vault\.|net\.http|/functions/v1)' $$,
  'no function reaches Vault, pg_net or an edge function');

select is(
  (select array_agg(evtname::text order by evtname) from pg_event_trigger where evtname like 'tracking%'),
  array['tracking_note_schema_change', 'tracking_note_schema_drop'],
  'schema changes in tracking bump the data version');

select is((select count(*) from tracking_cache.lens_generation), 1::bigint,
  'the lens generation counter has its one row');

-- Only the server may change who created a workspace.
create temp table w as
select gen_random_uuid() as owner_id;
grant select on w to authenticated;
insert into public.workspaces (name, created_by) select 'shape test', owner_id from w;
select set_config('request.jwt.claims', json_build_object('sub', owner_id, 'role', 'authenticated')::text, true) from w;
set local role authenticated;
select throws_ok(
  $$ update public.workspaces set created_by = gen_random_uuid() where name = 'shape test' $$,
  '42501', null, 'an owner cannot change created_by');
reset role;

select * from finish();
rollback;
