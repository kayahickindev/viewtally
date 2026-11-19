-- The server-only columns are guarded on INSERT as well as UPDATE,
-- members cannot move an account's platform, handle, workspace
-- or status, and the active Instagram and Facebook cap holds in the database.
begin;
\ir ../fixtures/seed.psql
select plan(23);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000044'::uuid as member,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000044', 'w44') as ws;
grant select on ids to authenticated, service_role;

insert into tracking.creator_accounts (workspace_id, platform, handle, views_basis)
select ws, 'instagram', x.h, x.b from ids,
  (values ('bravo', 'instagram_only'), ('golf', 'combined')) as x(h, b);

-- Members have no INSERT on creator_accounts; give it back inside this
-- transaction so the trigger itself is what is tested.
grant insert on tracking.creator_accounts to authenticated;
create policy "test members insert creator_accounts" on tracking.creator_accounts
  for insert to authenticated with check (true);

select test_fixtures.login((select member from ids));

-- 2. INSERT: a member's row gets the server defaults, whatever it asked for.
insert into tracking.creator_accounts (workspace_id, platform, handle, status, views_basis,
  views_basis_note, crosspost_profile_id, crosspost_profile_url, crosspost_checked_at, external_id)
select ws, 'tiktok', 'member_added', 'paused', 'combined', 'trust me', 'p1', 'https://facebook.com/x', now(), '999'
from ids;
select results_eq(
  $$ select views_basis, views_basis_note, crosspost_profile_id, crosspost_profile_url, crosspost_checked_at
     from tracking.creator_accounts where handle = 'member_added' $$,
  $$ values ('unverified'::text, null::text, null::text, null::text, null::timestamptz) $$,
  'a member inserting an account gets views_basis unverified and no crosspost_*');
-- The Facebook collector reads the profile from external_id.
select is(
  (select external_id from tracking.creator_accounts where handle = 'member_added'), null,
  'a member inserting an account gets no external_id');

select throws_ok(
  $$ insert into tracking.videos (workspace_id, account_id, platform, external_id, url,
       crosspost_external_id, crosspost_checked_at, public_miss_reason, public_miss_at)
     select ws, (select id from tracking.creator_accounts where handle = 'bravo'), 'instagram', 'member_reel',
       'https://example.com/member_reel', 'fb1', now(), 'made up', now()
     from ids $$,
  '42501', null, 'a member cannot insert a video with an account, pairing or public-miss mark');

-- 2. UPDATE: moving a reel to another account changes its basis.
select throws_ok(
  $$ update tracking.videos set account_id = (select id from tracking.creator_accounts where handle = 'golf')
     where external_id = 'vid_w44' $$,
  '42501', null, 'members cannot move a video to another account');

-- 6. Members cannot change platform, handle, workspace or status.
select throws_ok(
  $$ update tracking.creator_accounts set platform = 'instagram' where handle = 'handle_w44' $$,
  '42501', null, 'members cannot change platform');
select throws_ok(
  $$ update tracking.creator_accounts set handle = 'other' where handle = 'handle_w44' $$,
  '42501', null, 'members cannot change handle');
select throws_ok(
  $$ update tracking.creator_accounts set status = 'paused' where handle = 'handle_w44' $$,
  '42501', null, 'members cannot change status (archiving goes through the API)');
select throws_ok(
  $$ update tracking.creator_accounts set workspace_id = gen_random_uuid() where handle = 'handle_w44' $$,
  '42501', null, 'members cannot move an account to another workspace');
select throws_ok(
  $$ update tracking.creator_accounts set platform = 'instagram', status = 'active' where handle = 'member_added' $$,
  '42501', null, 'the insert route: a TikTok row cannot be turned into an active Instagram one');
select throws_ok(
  $$ update tracking.creator_accounts set external_id = '999' where handle = 'handle_w44' $$,
  '42501', null, 'members cannot point an account at another profile (external_id)');
select lives_ok(
  $$ update tracking.creator_accounts set creator_id = null where handle = 'handle_w44' $$,
  'an owner still links and unlinks the account''s creator');

-- 6. A member inserting an active Instagram account is still capped.
reset role;
set local role service_role;
insert into tracking.creator_accounts (workspace_id, platform, handle)
select ws, 'instagram', 'ig_' || g from ids, generate_series(1, 48) g;
reset role;
select is(
  (select count(*) from tracking.creator_accounts a join ids on a.workspace_id = ids.ws
   where platform = 'instagram' and status = 'active'),
  50::bigint, 'the workspace is at 50 active Instagram accounts');
select test_fixtures.login((select member from ids));
select throws_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle) select ws, 'instagram', 'member_51' from ids $$,
  '23514', null, 'a member cannot add a 51st active Instagram account');
reset role;

-- 6. The cap applies to the server too: the API's own count can race.
set local role service_role;
select throws_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle) select ws, 'instagram', 'ig_51' from ids $$,
  '23514', null, 'the 51st active Instagram account is refused');
-- The API tells the cap from any other check violation by its hint.
create function pg_temp.cap_hint() returns text language plpgsql as $f$
declare h text;
begin
  insert into tracking.creator_accounts (workspace_id, platform, handle) select ws, 'instagram', 'ig_hint' from ids;
  return null;
exception when check_violation then
  get stacked diagnostics h = pg_exception_hint;
  return h;
end $f$;
select is(pg_temp.cap_hint(), 'active_account_cap', 'the cap error carries the hint active_account_cap');
select lives_ok(
  $$ update tracking.creator_accounts set external_id = '10000000000001' where handle = 'bravo' $$,
  'the server sets external_id');
select lives_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle, status)
     select ws, 'instagram', 'ig_paused', 'paused' from ids $$,
  'a paused Instagram account does not count');
select throws_ok(
  $$ update tracking.creator_accounts set status = 'active' where handle = 'ig_paused' $$,
  '23514', null, 'waking an account past the cap is refused');
select throws_ok(
  $$ update tracking.creator_accounts set platform = 'instagram' where handle = 'handle_w44' $$,
  '23514', null, 'turning an active TikTok account into a 51st Instagram one is refused');
select lives_ok(
  $$ update tracking.creator_accounts set status = 'archived' where handle = 'ig_1' $$,
  'archiving frees a place');
select lives_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle) select ws, 'instagram', 'ig_51' from ids $$,
  'and the next account fits');
select lives_ok(
  $$ insert into tracking.creator_accounts (workspace_id, platform, handle)
     select ws, 'tiktok', 'tt_' || g from ids, generate_series(1, 60) g $$,
  'TikTok has no cap');
select lives_ok(
  $$ update tracking.creator_accounts set views_basis = 'combined' where handle = 'ig_2' $$,
  'an active account at the cap still takes other server updates');
reset role;

select * from finish();
rollback;
