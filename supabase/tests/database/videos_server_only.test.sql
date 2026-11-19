-- Videos are written by the server only. What a video is, its upload day, its
-- tracking mode and whether it was removed decide which payout it counts in
-- and whether the collector keeps reading it, and the collector's upsert
-- never rewrites vendor_upload_day, tracking_mode or is_removed. So no
-- signed-in session inserts or updates a video, whatever its role: Track
-- Videos, the collectors and the API all write with the service role.
begin;
\ir ../fixtures/seed.psql
select plan(18);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000093'::uuid as owner_id,
  'bbbbbbbb-0000-0000-0000-000000000093'::uuid as member_id,
  'cccccccc-0000-0000-0000-000000000093'::uuid as viewer_id,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000093', 'v93') as ws;
grant select on ids to authenticated, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, member_id, 'member'::public.workspace_role from ids
  union all select ws, viewer_id, 'viewer'::public.workspace_role from ids;

create temp table t as
with acc as (
  select id from tracking.creator_accounts where workspace_id = (select ws from ids) limit 1
), v as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select (select ws from ids), acc.id, 'tiktok', '7700000000000000093', 'https://e.com/v93',
    '2026-09-01T12:00Z' from acc
  returning id
)
select (select id from acc) as acc, (select id from v) as video;
grant select on t to authenticated, service_role;

-- A member ------------------------------------------------------------------
select test_fixtures.login((select member_id from ids));
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode,
       uploaded_at, vendor_upload_day)
     select ws, 'tiktok', '7700000000000000094', 'https://www.tiktok.com/@x/video/7700000000000000094',
       'account', '2026-09-01T00:00Z', '2026-10-15' from ids $$,
  '42501', null, 'a member cannot plant a video with an upload day of their choosing');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
     select ws, 'tiktok', '7700000000000000095', 'https://www.tiktok.com/@x/video/7700000000000000095',
       'single' from ids $$,
  '42501', null, 'a member cannot insert a video at all (Track Videos goes through the API)');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url)
     select ws, 'tiktok', '7700000000000000093', 'https://e.com/v93' from ids
     on conflict (workspace_id, platform, external_id)
     do update set vendor_upload_day = '2026-10-15', tracking_mode = 'account' $$,
  '42501', null, 'a member cannot upsert over a tracked video');
select throws_ok(
  $$ update tracking.videos set is_removed = true where id = (select video from t) $$,
  '42501', null, 'a member cannot mark a video removed (it would stop its reads)');
select throws_ok(
  $$ update tracking.videos set is_hidden = true where id = (select video from t) $$,
  '42501', null, 'a member cannot hide a video');
select throws_ok(
  $$ update tracking.videos set is_private = true where id = (select video from t) $$,
  '42501', null, 'a member cannot mark a video private');
select throws_ok(
  $$ update tracking.videos set caption = 'mine' where id = (select video from t) $$,
  '42501', null, 'a member cannot edit a video''s caption');
reset role;

-- The owner and a viewer ----------------------------------------------------
select test_fixtures.login((select owner_id from ids));
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode, vendor_upload_day)
     select ws, 'tiktok', '7700000000000000096', 'https://e.com/96', 'account', '2026-10-15' from ids $$,
  '42501', null, 'an owner cannot insert a video directly either');
select throws_ok(
  $$ update tracking.videos set is_removed = true where id = (select video from t) $$,
  '42501', null, 'an owner cannot mark a video removed directly');
reset role;
select test_fixtures.login((select viewer_id from ids));
select throws_ok(
  $$ update tracking.videos set is_removed = true where id = (select video from t) $$,
  '42501', null, 'a viewer cannot mark a video removed');
reset role;

-- Nothing changed -----------------------------------------------------------
select is(
  (select count(*) from tracking.videos
   where workspace_id = (select ws from ids) and external_id like '77000000000000000_%'
     and id <> (select video from t)),
  0::bigint, 'no session-made video exists');
select results_eq(
  $$ select is_removed, is_hidden, is_private, tracking_mode, vendor_upload_day, caption
     from tracking.videos where id = (select video from t) $$,
  $$ values (false, false, false, 'account'::text, null::date, null::text) $$,
  'the tracked video is still read, counted and dated as the collector left it');

-- The server ----------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, tracking_mode)
     select ws, 'tiktok', '7700000000000000097', 'https://e.com/97', 'single' from ids $$,
  'the service role tracks a video (Track Videos)');
select lives_ok(
  $$ update tracking.videos set is_removed = true where external_id = '7700000000000000097' $$,
  'the service role marks a video removed (the collector''s two misses)');
reset role;

-- A grant added later still does not open videos ------------------------------
grant insert, update on tracking.videos to authenticated;
create policy "test sessions insert videos" on tracking.videos
  for insert to authenticated with check (true);
create policy "test sessions update videos" on tracking.videos
  for update to authenticated using (true) with check (true);
select test_fixtures.login((select owner_id from ids));
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, vendor_upload_day)
     select ws, 'tiktok', '7700000000000000098', 'https://e.com/98', '2026-10-15' from ids $$,
  '42501', null, 'the trigger refuses a session insert even with a grant and a policy');
select throws_ok(
  $$ update tracking.videos set is_removed = true where id = (select video from t) $$,
  '42501', null, 'the trigger refuses a session update of is_removed even with a grant and a policy');
select throws_ok(
  $$ update tracking.videos set is_hidden = true where id = (select video from t) $$,
  '42501', null, 'and of any other column');
reset role;

select is(
  (select is_removed from tracking.videos where id = (select video from t)), false,
  'the tracked video was never marked removed');

select * from finish();
rollback;
