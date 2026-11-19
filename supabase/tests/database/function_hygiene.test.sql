-- Every function in the app's schemas runs with a fixed search_path, so a
-- caller's own path can never swap a table or operator under it, apart from
-- three named exceptions, and none is callable without signing in. Functions start closed: a new one in public
-- or tracking can be run only by its owner until a GRANT names who else may.
begin;
select plan(8);

create temp table app_functions as
select p.oid, p.prokind, p.proconfig, p.proacl,
  format('%s.%s(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) collate "default" as sig
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'tracking', 'tracking_cache')
  and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');

-- Three exceptions, each named here. tracking.lens_refresh_due commits
-- between batches, and a procedure with a SET clause cannot COMMIT; only its
-- owner (pg_cron) runs it. payout_read_context and payout_reads are SQL
-- functions that payout_views_at must be able to inline, which a SET clause
-- prevents. All three name every table with their schema.
select is_empty(
  $$ select sig from app_functions
     where not exists (select 1 from unnest(coalesce(proconfig, '{}')) c where c like 'search_path=%')
       and sig not in ('tracking.lens_refresh_due(integer)',
                       'tracking.payout_read_context(uuid)',
                       'tracking.payout_reads(uuid, boolean, text, text, timestamp with time zone, boolean, timestamp with time zone, bigint[])') $$,
  'every other function in public and tracking sets its search_path');
select is(
  (select proacl from app_functions where sig = 'tracking.lens_refresh_due(integer)')::text,
  '{postgres=X/postgres}', 'the procedure without one is run by its owner only');
select is_empty(
  $$ select sig from app_functions p join pg_proc f on f.oid = p.oid
     where f.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') $$,
  'every security definer function sets its search_path');
-- A caller's search_path can only reach a function through objects someone
-- created in a schema on it; none of the API's roles can create any.
select is_empty(
  $$ select r, n.nspname from unnest(array['anon', 'authenticated', 'service_role', 'authenticator']) r,
       pg_namespace n
     where has_schema_privilege(r, n.oid, 'CREATE')
       and n.nspname !~ '^pg_(toast_)?temp_' $$,
  'anon, authenticated, service_role and authenticator cannot create objects in any schema but their own temporary one');

select is_empty(
  $$ select sig from app_functions where has_function_privilege('anon', oid, 'EXECUTE') $$,
  'no function in public or tracking is executable by anon');
select is_empty(
  $$ select sig from app_functions
     where proacl is null or exists (select 1 from aclexplode(proacl) a where a.grantee = 0) $$,
  'no function in public or tracking is executable by PUBLIC (trigger functions included)');

select set_eq(
  $$ select sig from app_functions where has_function_privilege('authenticated', oid, 'EXECUTE') $$,
  $$ values
       ('public.create_workspace_with_owner(text, boolean)'),
       ('public.is_workspace_member(uuid)'),
       ('public.is_workspace_owner(uuid)'),
       ('public.is_workspace_writer(uuid)'),
       ('tracking.account_catalog(uuid, date, date)'),
       ('tracking.daily_totals(uuid, uuid[], date, date)'),
       ('tracking.deferring_run()'),
       ('tracking.delete_collection(uuid)'),
       ('tracking.lens_daily_totals(uuid, uuid[], date, date)'),
       ('tracking.lens_fresh(uuid, uuid[])'),
       ('tracking.lens_offsets(uuid, uuid[])'),
       ('tracking.lens_rebased(uuid, uuid[], date[])'),
       ('tracking.lens_rebased_any(uuid, uuid[], date[])'),
       ('tracking.lens_rebased_stored(uuid, uuid[], date[])'),
       ('tracking.lens_rows_at(uuid, uuid[], date[])'),
       ('tracking.lens_stored_totals(uuid, uuid[], date, date)'),
       ('tracking.payout_read_context(uuid)'),
       ('tracking.payout_reads(uuid, boolean, text, text, timestamp with time zone, boolean, timestamp with time zone, bigint[])'),
       ('tracking.payout_views_at(uuid[], date[], date)'),
       ('tracking.pending_run_writes()'),
       ('tracking.tiktok_read_rounded(tracking.platform, tracking.data_source, bigint)'),
       ('tracking.video_catalog(uuid)'),
       ('tracking.video_catalog_page(uuid, uuid, integer)'),
       ('tracking.video_collection_ids(uuid)'),
       ('tracking.video_own_reads(uuid)'),
       ('tracking.video_rows_at(uuid, uuid[], date[])') $$,
  'signed-in users run exactly the workspace readers, the role checks and the two workspace actions');

-- A function added later starts closed in both schemas.
create function public.fresh_public_fn() returns int language sql set search_path = '' as $$ select 1 $$;
create function tracking.fresh_tracking_fn() returns int language sql set search_path = '' as $$ select 1 $$;
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p
     where p.proname in ('fresh_public_fn', 'fresh_tracking_fn')
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
         or has_function_privilege('authenticated', p.oid, 'EXECUTE')
         or p.proacl is null
         or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)) $$,
  'a new function in public or tracking is not executable by anon, authenticated or PUBLIC');

select * from finish();
rollback;
