begin;
\ir ../fixtures/seed.psql
select plan(19);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as user_a,
  'bbbbbbbb-0000-0000-0000-000000000002'::uuid as user_b,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000001', 'a') as ws_a,
  test_fixtures.seed_workspace('bbbbbbbb-0000-0000-0000-000000000002', 'b') as ws_b;
grant select on ids to authenticated, service_role;

-- Workspace A: an account with two videos, and a single video.
create temp table t as
with acc as (
  select id from tracking.creator_accounts where workspace_id = (select ws_a from ids)
), v1 as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
  select (select ws_a from ids), acc.id, 'tiktok', 'c1', 'https://e.com/c1' from acc
  returning id
), v2 as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
  select (select ws_a from ids), acc.id, 'tiktok', 'c2', 'https://e.com/c2' from acc
  returning id
), v3 as (
  insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
  values ((select ws_a from ids), 'tiktok', 'c3', 'https://e.com/c3', 'single')
  returning id
), v4 as (
  -- Tracked by link before its account was tracked (Kai, 2026-10-22), so it
  -- carries the account's id with tracking_mode 'single'.
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, tracking_mode)
  select (select ws_a from ids), acc.id, 'tiktok', 'c4', 'https://e.com/c4', 'single' from acc
  returning id
)
select (select id from acc) as acc, (select id from v1) as v1, (select id from v2) as v2,
  (select id from v3) as v3, (select id from v4) as v4;
grant select on t to authenticated, service_role;

select test_fixtures.login((select user_a from ids));

-- Names -----------------------------------------------------------------------
select throws_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws_a, 'Bad!Name' from ids $$,
  '23514', null, 'names allow letters, numbers, spaces, hyphens and underscores only');
select throws_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws_a, 'Golf/Sub' from ids $$,
  '23514', null, 'no sub-collections');
select lives_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws_a, 'Golf' from ids $$,
  'a member creates a collection');
select throws_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws_a, 'golf' from ids $$,
  '23505', null, 'names are unique per workspace, ignoring case');
select throws_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws_b, 'Intruder' from ids $$,
  '42501', null, 'user A cannot create in workspace B');
select lives_ok(
  $$ update tracking.collections set name = 'Golf W' where name = 'Golf' $$,
  'Rename');

-- Membership and the catalog ---------------------------------------------------
insert into tracking.collection_accounts (workspace_id, collection_id, account_id)
select ws_a, (select id from tracking.collections where name = 'Golf W'), (select acc from t) from ids;
insert into tracking.collection_items (workspace_id, collection_id, video_id)
select ws_a, (select id from tracking.collections where name = 'Golf W'), (select v3 from t) from ids;

create temp view golf as
select c.id from tracking.video_catalog((select ws_a from ids)) c
where (select id from tracking.collections where name = 'Golf W') = any (c.collection_ids);
grant select on golf to authenticated;

select ok(
  (select v1 from t) in (select id from golf)
  and (select v2 from t) in (select id from golf)
  and (select v3 from t) in (select id from golf),
  'an account brings every one of its videos; a single video joins on its own');
select is(
  (select count(*) from golf),
  (select count(*) + 1 from tracking.videos where account_id = (select acc from t)),
  'and nothing else: the account''s videos plus the single one');
select ok(
  (select v4 from t) in (select id from golf),
  'an account brings every video with its account_id, whatever its tracking_mode');

update tracking.collection_accounts set removed_at = now()
where collection_id = (select id from tracking.collections where name = 'Golf W');
select is(
  (select array_agg(id) from golf), (select array_agg(v3) from t),
  'removing the account removes its videos from the collection');
select is(
  (select count(*) from tracking.collection_accounts
   where collection_id = (select id from tracking.collections where name = 'Golf W')),
  1::bigint, 'the membership row is kept with removed_at');
update tracking.collection_accounts set removed_at = null
where collection_id = (select id from tracking.collections where name = 'Golf W');
select ok((select v1 from t) in (select id from golf), 'adding it back restores its videos');

-- Delete ----------------------------------------------------------------------
select throws_ok(
  $$ delete from tracking.collection_items where workspace_id = (select ws_a from ids) $$,
  '42501', null, 'members cannot delete membership rows');
select lives_ok(
  $$ select tracking.delete_collection((select id from tracking.collections where name = 'Golf W')) $$,
  'Delete Collection');
select is(
  (select count(*) from tracking.collections
   where workspace_id = (select ws_a from ids) and name = 'Golf W' and deleted_at is not null),
  1::bigint, 'the collection is soft-deleted, its row kept');
select is((select count(*) from golf), 0::bigint, 'a deleted collection holds no videos in the catalog');
select is(
  (select count(*) from tracking.videos where id in (select v1 from t union select v2 from t union select v3 from t)),
  3::bigint, 'its videos are untouched');
select lives_ok(
  $$ insert into tracking.collections (workspace_id, name) select ws_a, 'Golf W' from ids $$,
  'a deleted collection frees its name');

select ok(
  exists (
    select 1 from pg_index i
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
    where i.indrelid = 'tracking.collection_items'::regclass and a.attname = 'video_id'
  ),
  'collection_items is indexed by video_id');

select * from finish();
rollback;
