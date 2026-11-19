begin;
\ir ../fixtures/seed.psql
select plan(14);

create temp table ids as
select test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000001', 'a') as ws;

-- No foreign key in tracking cascades deletes, except collection
-- membership rows going with their collection.
select is(
  (select array_agg(conrelid::regclass::text || ' -> ' || confrelid::regclass::text order by 1)
   from pg_constraint
   where contype = 'f' and confdeltype = 'c'
     and connamespace = 'tracking'::regnamespace),
  array['tracking.collection_items -> tracking.collections'],
  'the only cascading delete is collection_items from collections'
);
select is(
  (select count(*) from pg_constraint
   where contype = 'f' and confdeltype = 'c'
     and confrelid in ('tracking.creators'::regclass, 'tracking.creator_accounts'::regclass,
                       'tracking.videos'::regclass, 'public.workspaces'::regclass)
     and conrelid::regclass::text ~ '^tracking\.'),
  0::bigint,
  'nothing cascades from workspaces, creators, accounts or videos'
);

-- History tables refuse deletes, even for the server role.
set local role service_role;
select throws_ok($$ delete from tracking.video_snapshots $$, '23001', null, 'video_snapshots: no delete');
select throws_ok($$ update tracking.video_snapshots set views = 0 $$, '23001', null, 'video_snapshots: no update');
select throws_ok($$ truncate tracking.video_snapshots $$, '42501', null, 'video_snapshots: service_role has no truncate');
select throws_ok($$ delete from tracking.account_snapshots $$, '23001', null, 'account_snapshots: no delete');
select throws_ok($$ update tracking.account_snapshots set followers = 0 $$, '23001', null, 'account_snapshots: no update');
select throws_ok($$ delete from tracking.creators $$, '23001', null, 'creators: no delete (archive instead)');
select throws_ok($$ delete from tracking.creator_accounts $$, '23001', null, 'creator_accounts: no delete');
select throws_ok($$ delete from tracking.videos $$, '23001', null, 'videos: no delete');
select throws_ok($$ delete from tracking.payout_lines $$, '23001', null, 'payout_lines: no delete');
select throws_ok($$ delete from tracking.sync_runs $$, '23001', null, 'sync_runs: no delete');
reset role;
select throws_ok($$ truncate tracking.payout_lines $$, '23001', null, 'even the owner cannot truncate history (payout_lines, an unreferenced table)');

-- Even the table owner cannot remove a workspace that has history.
select throws_ok(
  $$ delete from public.workspaces where id = (select ws from ids) $$,
  '23503', null, 'a workspace with history cannot be deleted (restrict, no cascade)');

select * from finish();
rollback;
