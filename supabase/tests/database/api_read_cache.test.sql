-- The API's shared read cache keys on tracking.data_version(), which
-- must rise on any committed write to any tracking table, and the keyset
-- catalog must read the same rows as video_catalog.
begin;
\ir ../fixtures/seed.psql
select plan(13);

select is(
  (select array_agg(c.relname::text order by c.relname)
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'tracking' and c.relkind in ('r', 'p') and c.relname <> 'data_changes'
     and not exists (
       select 1 from pg_trigger t
       where t.tgrelid = c.oid and t.tgname = 'note_data_change' and t.tgenabled = 'A')),
  null,
  'every tracking table marks a data change, also under replica role (add the trigger to a new table)');

select is((select count(*) from tracking.data_changes where xact = pg_current_xact_id()), 0::bigint,
  'no mark before a write');

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000058'::uuid as user_a,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000058', 'c58') as ws_a;
grant select on ids to authenticated, service_role;

select is((select count(*) from tracking.data_changes where xact = pg_current_xact_id()), 1::bigint,
  'a writing transaction marks once, however many statements it runs');
select ok((select p.prosecdef from pg_proc p where p.oid = 'tracking.note_data_change()'::regprocedure),
  'the mark runs as definer, so a member''s own edit marks too');

set local role service_role;
select throws_ok($$ delete from tracking.data_changes $$, '42501', null, 'the API cannot delete marks');
reset role;
select throws_ok($$ truncate tracking.data_changes $$, null, null, 'marks are never truncated');

-- Compaction folds old marks into one row of the same weight: the version never moves.
insert into tracking.data_changes (xact, changed_at)
  values ('1'::xid8, now() - interval '2 hours'), ('2'::xid8, now() - interval '3 hours'),
         ('3'::xid8, now() - interval '4 hours');
create temp table v as select tracking.data_version() as before;
select tracking.compact_data_changes();
select is(tracking.data_version(), (select before from v), 'compaction keeps the version');
select is((select count(*) from tracking.data_changes where xact in ('1', '2', '3')), 0::bigint,
  'compaction folds the old marks away');
select tracking.compact_data_changes();
select is(tracking.data_version(), (select before from v), 'compacting a single old row keeps it');

select is((select count(*) from pg_event_trigger
           where evtname in ('tracking_note_schema_change', 'tracking_note_schema_drop') and evtenabled <> 'D'), 2::bigint,
  'DDL on the tracking schema marks a change (a redefined read function changes answers)');

select test_fixtures.login((select user_a from ids));
select throws_ok($$ select tracking.data_version() $$, '42501', null,
  'a member cannot read the version directly');
reset role;

create or replace function pg_temp.paged(p_ws uuid, p_size integer)
returns uuid[]
language plpgsql as $$
declare
  v_out uuid[] := '{}';
  v_after uuid;
  v_page uuid[];
begin
  loop
    select array_agg(p.id order by p.id) into v_page
    from tracking.video_catalog_page(p_ws, v_after, p_size) p;
    exit when v_page is null;
    v_out := v_out || v_page;
    v_after := v_page[array_length(v_page, 1)];
  end loop;
  return v_out;
end $$;

select is(
  pg_temp.paged((select ws_a from ids), 2),
  (select array_agg(v.id order by v.id) from tracking.video_catalog((select ws_a from ids)) v),
  'keyset pages of 2 read the same videos as video_catalog');

select is(
  (select array_agg(row(p.*)::text order by p.id) from tracking.video_catalog_page((select ws_a from ids), null, 100000) p),
  (select array_agg(row(v.*)::text order by v.id) from tracking.video_catalog((select ws_a from ids)) v),
  'one page reads every column as video_catalog does');

select * from finish();
rollback;
