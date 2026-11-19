-- Thumbnail columns are written by the collectors (service role) only. A
-- member who could set thumbnail_source_url would point the collector's cache
-- step at any URL; one who could set thumbnail_path would get another
-- workspace's stored cover signed.
begin;
\ir ../fixtures/seed.psql
select plan(7);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as user_a,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000001', 'a') as ws_a;
grant select on ids to authenticated, service_role;
create temp table vid as
select v.id from tracking.videos v where v.workspace_id = (select ws_a from ids) limit 1;
grant select on vid to authenticated, service_role;

select test_fixtures.login((select user_a from ids));

select throws_ok(
  $$ update tracking.videos set thumbnail_source_url = 'file:///etc/hosts' where id = (select id from vid) $$,
  '42501', null, 'a member cannot set thumbnail_source_url');
select throws_ok(
  $$ update tracking.videos set thumbnail_path = 'other-ws/v.jpg' where id = (select id from vid) $$,
  '42501', null, 'a member cannot set thumbnail_path');
select throws_ok(
  $$ update tracking.videos set thumbnail_cached_at = now() where id = (select id from vid) $$,
  '42501', null, 'a member cannot set thumbnail_cached_at');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode, thumbnail_source_url)
     values ((select ws_a from ids), 'tiktok', '7700000000000000001', 'https://www.tiktok.com/video/7700000000000000001', 'single', 'http://192.168.1.1/x.png') $$,
  '42501', null, 'a member cannot insert a video with a thumbnail link');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
     values ((select ws_a from ids), 'tiktok', '7700000000000000002', 'https://www.tiktok.com/video/7700000000000000002', 'single') $$,
  '42501', null, 'a member cannot insert a video without one either (Track Videos uses the service role)');
select throws_ok(
  $$ update tracking.videos set caption = caption where id = (select id from vid) $$,
  '42501', null, 'nor update one while leaving the thumbnail columns alone');

reset role;
set local role service_role;
select lives_ok(
  $$ update tracking.videos set thumbnail_source_url = 'https://p16.tiktokcdn.com/x', thumbnail_path = 'p', thumbnail_cached_at = now() where id = (select id from vid) $$,
  'the service role (collectors) writes the thumbnail columns');

select * from finish();
rollback;
