-- tracking.save_creator: the roster write behind POST /api/v1/creators. It
-- checks every account before it writes anything, never moves an account
-- that pays another creator unless asked, and either does all of its writes
-- or none.
begin;
\ir ../fixtures/seed.psql
select plan(17);

create temp table t as
select test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000078', 'sc78') as ws,
       test_fixtures.seed_workspace('dddddddd-0000-0000-0000-000000000078', 'sc78o') as other_ws;
alter table t add column grp uuid, add column alice uuid, add column a_acc uuid,
  add column free_acc uuid, add column foreign_acc uuid, add column bob uuid;
update t set grp = (select id from tracking.creator_groups g where g.workspace_id = t.ws),
             alice = (select id from tracking.creators c where c.workspace_id = t.ws),
             a_acc = (select id from tracking.creator_accounts a where a.workspace_id = t.ws),
             foreign_acc = (select id from tracking.creator_accounts a where a.workspace_id = t.other_ws);
with a as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select ws, 'instagram', 'free_sc78' from t returning id
)
update t set free_acc = (select id from a);

create function pg_temp.creators() returns bigint language sql as
  $$ select count(*) from tracking.creators where workspace_id = (select ws from pg_temp.t) $$;

-- Unknown and foreign accounts: refused before any write.
select throws_ok(
  $$ select tracking.save_creator((select ws from t), null, 'Bob', (select grp from t),
       array[(select free_acc from t), 'eeeeeeee-0000-0000-0000-000000000078'::uuid], null) $$,
  'PT400', null,
  'an account id that is not in the workspace is refused'
);
select throws_ok(
  $$ select tracking.save_creator((select ws from t), null, 'Bob', (select grp from t),
       array[(select foreign_acc from t)], null) $$,
  'PT400', null,
  'another workspace''s account is refused'
);
select is(pg_temp.creators(), 1::bigint, 'a refused save inserts no creator');
select is(
  (select creator_id from tracking.creator_accounts where id = (select free_acc from t)),
  null,
  'a refused save links nothing'
);
select throws_ok(
  $$ select tracking.save_creator((select ws from t), 'eeeeeeee-0000-0000-0000-000000000079', 'Bob',
       (select grp from t), '{}', null) $$,
  'PT404', null,
  'a creator that is not in the workspace is not found'
);

-- Another creator's account: refused unless the move is asked for.
select throws_ok(
  $$ select tracking.save_creator((select ws from t), null, 'Bob', (select grp from t),
       array[(select a_acc from t)], null) $$,
  'PT409', '@handle_sc78 (tiktok) is linked to creator sc78',
  'linking another creator''s account is refused with who holds it'
);
select is(pg_temp.creators(), 1::bigint, 'the refused save inserts no creator');
select is(
  (select creator_id from tracking.creator_accounts where id = (select a_acc from t)),
  (select alice from t),
  'the account stays with its creator'
);

-- A new creator with a free account: one call, everything written.
update t set bob = tracking.save_creator(ws, null, 'Bob', grp, array[free_acc], true);
select is(
  (select array[name, (group_id = (select grp from t))::text, (offboarded_at is not null)::text]
   from tracking.creators where id = (select bob from t)),
  array['Bob', 'true', 'true'],
  'a new creator gets its name, program and off-boarding'
);
select is(
  (select creator_id from tracking.creator_accounts where id = (select free_acc from t)),
  (select bob from t),
  'and its account'
);

-- An explicit move.
select lives_ok(
  $$ select tracking.save_creator((select ws from t), (select bob from t), 'Bob', (select grp from t),
       array[(select free_acc from t), (select a_acc from t)], null, true) $$,
  'with the move asked for, another creator''s account moves'
);
select is(
  (select array_agg(creator_id = (select bob from t) order by handle) from tracking.creator_accounts
   where id in ((select free_acc from t), (select a_acc from t))),
  array[true, true],
  'both accounts are Bob''s'
);
select is(
  (select offboarded_at is not null from tracking.creators where id = (select bob from t)),
  true,
  'a null off-board leaves off-boarding as it was'
);

-- Saving with fewer accounts unlinks the rest; re-boarding clears offboarded_at.
select lives_ok(
  $$ select tracking.save_creator((select ws from t), (select bob from t), 'Robert', (select grp from t),
       array[(select free_acc from t)], false) $$,
  'an edit with one account fewer'
);
select is(
  (select array[(select creator_id from tracking.creator_accounts where id = (select a_acc from t)) is null,
                (select offboarded_at is null from tracking.creators where id = (select bob from t))]),
  array[true, true],
  'the dropped account is unlinked and the creator re-boarded'
);

select ok(
  not has_function_privilege('authenticated', 'tracking.save_creator(uuid, uuid, text, uuid, uuid[], boolean, boolean)', 'execute')
  and has_function_privilege('service_role', 'tracking.save_creator(uuid, uuid, text, uuid, uuid[], boolean, boolean)', 'execute'),
  'only the server saves a creator this way: the API checks the owner first'
);
select ok(
  not has_function_privilege('anon', 'tracking.save_creator(uuid, uuid, text, uuid, uuid[], boolean, boolean)', 'execute'),
  'anon cannot run it'
);

select * from finish();
rollback;
