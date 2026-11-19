-- A signed-in session never rewrites what a row is: its id, its workspace,
-- or the rows it links. Collections, their members, creators, accounts and
-- workspaces keep those columns for life; the server (service role) is the
-- only writer that can move one. The user here owns workspace A and is a
-- member of workspace B, so row security alone would let a move from A to
-- B through.
begin;
\ir ../fixtures/seed.psql
select plan(29);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000094'::uuid as user_id,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000094', 'k94a') as ws_a,
  test_fixtures.seed_workspace('bbbbbbbb-0000-0000-0000-000000000094', 'k94b') as ws_b;
grant select on ids to authenticated, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws_b, user_id, 'member'::public.workspace_role from ids;

create temp table t as
with a_coll as (
  select id from tracking.collections where workspace_id = (select ws_a from ids)
), a_vid as (
  select id, account_id from tracking.videos where workspace_id = (select ws_a from ids)
), empty_coll as (
  insert into tracking.collections (workspace_id, name) select ws_a, 'Empty' from ids returning id
), other_coll as (
  insert into tracking.collections (workspace_id, name) select ws_a, 'Other' from ids returning id
), other_acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select ws_a, 'tiktok', 'other_k94' from ids returning id
), other_vid as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
  select (select ws_a from ids), (select id from other_acc), 'tiktok', 'other_k94', 'https://e.com/ok94'
  returning id
)
select
  (select id from a_coll) as coll,
  (select id from a_vid) as video,
  (select account_id from a_vid) as acc,
  (select id from empty_coll) as empty_coll,
  (select id from other_coll) as other_coll,
  (select id from other_acc) as other_acc,
  (select id from other_vid) as other_vid,
  (select id from tracking.creators where workspace_id = (select ws_a from ids)) as creator;
grant select on t to authenticated, service_role;

select test_fixtures.login((select user_id from ids));

-- collections ---------------------------------------------------------------
select throws_ok(
  $$ update tracking.collections set workspace_id = (select ws_b from ids) where id = (select empty_coll from t) $$,
  '42501', null, 'a collection cannot move to another workspace');
select throws_ok(
  $$ update tracking.collections set id = gen_random_uuid() where id = (select empty_coll from t) $$,
  '42501', null, 'a collection keeps its id');
select lives_ok(
  $$ update tracking.collections set name = 'Renamed' where id = (select empty_coll from t) $$,
  'a collection can still be renamed');

-- collection_items ----------------------------------------------------------
select throws_ok(
  $$ update tracking.collection_items set collection_id = (select other_coll from t)
     where collection_id = (select coll from t) $$,
  '42501', null, 'a collection''s video cannot move to another collection');
select throws_ok(
  $$ update tracking.collection_items set video_id = (select other_vid from t)
     where collection_id = (select coll from t) $$,
  '42501', null, 'a collection entry cannot be pointed at another video');
select throws_ok(
  $$ update tracking.collection_items set workspace_id = (select ws_b from ids)
     where collection_id = (select coll from t) $$,
  '42501', null, 'a collection entry cannot move to another workspace');
select lives_ok(
  $$ update tracking.collection_items set removed_at = now() where collection_id = (select coll from t) $$,
  'a video can still be removed from a collection');
select lives_ok(
  $$ insert into tracking.collection_items (workspace_id, collection_id, video_id, removed_at)
     select (select ws_a from ids), coll, video, null from t
     on conflict (collection_id, video_id) do update set removed_at = excluded.removed_at,
       workspace_id = excluded.workspace_id $$,
  'and added back with the app''s upsert');

-- collection_accounts -------------------------------------------------------
select throws_ok(
  $$ update tracking.collection_accounts set collection_id = (select other_coll from t)
     where collection_id = (select coll from t) $$,
  '42501', null, 'a collection''s account cannot move to another collection');
select throws_ok(
  $$ update tracking.collection_accounts set account_id = (select other_acc from t)
     where collection_id = (select coll from t) $$,
  '42501', null, 'a collection entry cannot be pointed at another account');
select throws_ok(
  $$ update tracking.collection_accounts set workspace_id = (select ws_b from ids)
     where collection_id = (select coll from t) $$,
  '42501', null, 'a collection''s account cannot move to another workspace');
select lives_ok(
  $$ update tracking.collection_accounts set removed_at = now() where collection_id = (select coll from t) $$,
  'an account can still be removed from a collection');
select lives_ok(
  $$ insert into tracking.collection_accounts (workspace_id, collection_id, account_id, removed_at)
     select (select ws_a from ids), coll, acc, null from t
     on conflict (collection_id, account_id) do update set removed_at = excluded.removed_at,
       workspace_id = excluded.workspace_id $$,
  'and added back with the app''s upsert');

-- creators (owner) ----------------------------------------------------------
select throws_ok(
  $$ update tracking.creators set workspace_id = (select ws_b from ids) where id = (select creator from t) $$,
  '42501', null, 'a creator cannot move to another workspace');
select throws_ok(
  $$ update tracking.creators set id = gen_random_uuid() where id = (select creator from t) $$,
  '42501', null, 'a creator keeps its id');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name, status) select ws_a, 'Gone', 'offboarded' from ids $$,
  '42501', null, 'a creator cannot be added already off-boarded');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name, offboarded_at) select ws_a, 'Gone', now() from ids $$,
  '42501', null, 'a creator cannot be added with an off-boarding date');
select lives_ok(
  $$ update tracking.creators set name = 'Renamed', pay_terms = '{"cpm": 2}', notes = 'n'
     where id = (select creator from t) $$,
  'an owner still edits a creator''s name, pay terms and notes');

-- creator_accounts (owner) --------------------------------------------------
select throws_ok(
  $$ update tracking.creator_accounts set id = gen_random_uuid() where id = (select other_acc from t) $$,
  '42501', null, 'an account keeps its id');
select throws_ok(
  $$ update tracking.creator_accounts set source = 'imported' where id = (select acc from t) $$,
  '42501', null, 'an account''s data source is set by the server only');
select throws_ok(
  $$ update tracking.creator_accounts set tracking_started_at = '2020-01-01' where id = (select acc from t) $$,
  '42501', null, 'when tracking started is set by the server only');
select lives_ok(
  $$ update tracking.creator_accounts set creator_id = null where id = (select acc from t) $$,
  'an owner still links and unlinks an account''s creator');

-- workspaces (owner) --------------------------------------------------------
select throws_ok(
  $$ update public.workspaces set id = gen_random_uuid() where id = (select ws_a from ids) $$,
  '42501', null, 'a workspace keeps its id');
select lives_ok(
  $$ update public.workspaces set name = 'Renamed', timezone = 'America/New_York',
       onboarding_completed_at = now() where id = (select ws_a from ids) $$,
  'an owner still renames the workspace, sets its timezone and finishes onboarding');
reset role;

-- Nothing moved -------------------------------------------------------------
select results_eq(
  $$ select workspace_id, collection_id, video_id from tracking.collection_items
     where workspace_id = (select ws_a from ids) $$,
  $$ select (select ws_a from ids), coll, video from t $$,
  'the collection still holds the same video in the same workspace');
select results_eq(
  $$ select workspace_id, collection_id, account_id from tracking.collection_accounts
     where workspace_id = (select ws_a from ids) $$,
  $$ select (select ws_a from ids), coll, acc from t $$,
  'and the same account');
select is(
  (select workspace_id from tracking.collections where id = (select empty_coll from t)),
  (select ws_a from ids), 'the empty collection is still in workspace A');

-- The server ----------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$ update tracking.creator_accounts set source = 'imported', tracking_started_at = '2026-09-01'
     where id = (select other_acc from t) $$,
  'the service role sets an account''s source and start');
select lives_ok(
  $$ update tracking.collection_items set removed_at = null where collection_id = (select coll from t) $$,
  'the service role writes collection entries');
reset role;

select * from finish();
rollback;
