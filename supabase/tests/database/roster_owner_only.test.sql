-- Who gets paid is the owner's call. Only an owner adds or edits a creator
-- (name, pay terms, notes) or links an account to a creator, through
-- PostgREST as well as the API. Members, viewers and outsiders cannot, nobody
-- signed in deletes a creator or an account, the program and payout tables
-- are the server's, and a video's identity and upload day (which payout it
-- counts in, and its bonus window) are set by the server only.
begin;
\ir ../fixtures/seed.psql
select plan(41);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000091'::uuid as owner_id,
  'bbbbbbbb-0000-0000-0000-000000000091'::uuid as member_id,
  'cccccccc-0000-0000-0000-000000000091'::uuid as viewer_id,
  'dddddddd-0000-0000-0000-000000000091'::uuid as outsider_id,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000091', 'r91') as ws,
  test_fixtures.seed_workspace('dddddddd-0000-0000-0000-000000000091', 'o91') as other_ws;
grant select on ids to authenticated, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, member_id, 'member'::public.workspace_role from ids
  union all select ws, viewer_id, 'viewer'::public.workspace_role from ids;

-- The seeded creator owns the seeded account; "Rival" is another creator in
-- the same workspace that a member would like the account's pay to go to.
create temp table t as
with rival as (
  insert into tracking.creators (workspace_id, name, pay_terms, notes)
  select ws, 'Rival', '{"cpm": 1}', 'rival notes' from ids returning id
)
select
  (select id from tracking.creators where workspace_id = (select ws from ids) and name = 'creator r91') as creator,
  (select id from rival) as rival,
  (select id from tracking.creator_accounts where workspace_id = (select ws from ids)) as acc,
  (select id from tracking.videos where workspace_id = (select ws from ids)) as video,
  (select id from tracking.payout_periods where workspace_id = (select ws from ids)) as period,
  (select id from tracking.creator_groups where workspace_id = (select ws from ids)) as grp;
grant select on t to authenticated, service_role;

-- A member ------------------------------------------------------------------
select test_fixtures.login((select member_id from ids));
select isnt_empty(
  $$ select 1 from tracking.creator_accounts where id = (select acc from t) $$,
  'a member reads the account');
select is_empty(
  $$ update tracking.creator_accounts set creator_id = (select rival from t)
     where id = (select acc from t) returning 1 $$,
  'a member cannot link an account to another creator');
select is_empty(
  $$ update tracking.creator_accounts set creator_id = null where id = (select acc from t) returning 1 $$,
  'a member cannot unlink an account from its creator');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws, 'Ghost' from ids $$,
  '42501', null, 'a member cannot add a creator');
select is_empty(
  $$ update tracking.creators set name = 'Renamed' where id = (select creator from t) returning 1 $$,
  'a member cannot rename a creator');
select is_empty(
  $$ update tracking.creators set pay_terms = '{"cpm": 99}' where id = (select creator from t) returning 1 $$,
  'a member cannot change pay terms');
select is_empty(
  $$ update tracking.creators set notes = 'pay me' where id = (select creator from t) returning 1 $$,
  'a member cannot change a creator''s notes');
select throws_ok(
  $$ delete from tracking.creators where id = (select rival from t) $$,
  '42501', null, 'a member cannot delete a creator');
select throws_ok(
  $$ delete from tracking.creator_accounts where id = (select acc from t) $$,
  '42501', null, 'a member cannot delete an account');
select throws_ok(
  $$ update tracking.creator_groups set milestones = '[]'::jsonb where id = (select grp from t) $$,
  '42501', null, 'a member cannot change a program''s tiers');
select throws_ok(
  $$ update tracking.payout_lines set amount_cents = 1 where workspace_id = (select ws from ids) $$,
  '42501', null, 'a member cannot change a payout line');
select throws_ok(
  $$ update tracking.videos set uploaded_at = '2026-10-15T00:00Z' where id = (select video from t) $$,
  '42501', null, 'a member cannot move a video''s upload day (its bonus window)');
select throws_ok(
  $$ update tracking.videos set vendor_upload_day = '2026-10-15' where id = (select video from t) $$,
  '42501', null, 'a member cannot set the vendor''s upload day');
select throws_ok(
  $$ update tracking.videos set tracking_mode = 'single' where id = (select video from t) $$,
  '42501', null, 'a member cannot move a video between an account and the singles');
select throws_ok(
  $$ update tracking.videos set external_id = 'someone_elses_hit', url = 'https://example.com/hit'
     where id = (select video from t) $$,
  '42501', null, 'a member cannot point a video at another post');
select throws_ok(
  $$ update tracking.videos set is_hidden = true where id = (select video from t) $$,
  '42501', null, 'a member cannot change any other column of a video either');
reset role;

select results_eq(
  $$ select a.creator_id, c.name, c.pay_terms, c.notes
     from tracking.creator_accounts a join tracking.creators c on c.id = a.creator_id
     where a.id = (select acc from t) $$,
  $$ select (select creator from t), 'creator r91'::text, '{}'::jsonb, null::text $$,
  'after the member''s writes the account still pays its creator, on the same terms');
select is(
  (select uploaded_at from tracking.videos where id = (select video from t)),
  '2026-09-01T00:00Z'::timestamptz, 'and the video keeps its upload day');

-- A viewer ------------------------------------------------------------------
select test_fixtures.login((select viewer_id from ids));
select is_empty(
  $$ update tracking.creator_accounts set creator_id = (select rival from t)
     where id = (select acc from t) returning 1 $$,
  'a viewer cannot link an account to another creator');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws, 'Ghost' from ids $$,
  '42501', null, 'a viewer cannot add a creator');
select is_empty(
  $$ update tracking.creators set pay_terms = '{"cpm": 99}' where id = (select creator from t) returning 1 $$,
  'a viewer cannot change pay terms');
reset role;

-- An outsider (an owner of another workspace) ---------------------------------
select test_fixtures.login((select outsider_id from ids));
select is_empty(
  $$ update tracking.creator_accounts set creator_id = (select rival from t)
     where id = (select acc from t) returning 1 $$,
  'an outsider cannot link an account in another workspace');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws, 'Ghost' from ids $$,
  '42501', null, 'an outsider cannot add a creator to another workspace');
select is_empty(
  $$ update tracking.creators set pay_terms = '{"cpm": 99}' where id = (select creator from t) returning 1 $$,
  'an outsider cannot change pay terms in another workspace');
select throws_ok(
  $$ update tracking.creator_accounts set creator_id = (select rival from t)
     where workspace_id = (select other_ws from ids) $$,
  '23503', null, 'an owner cannot link its own account to a creator of another workspace');
reset role;

-- The owner -------------------------------------------------------------------
select test_fixtures.login((select owner_id from ids));
select isnt_empty(
  $$ update tracking.creator_accounts set creator_id = (select rival from t)
     where id = (select acc from t) returning 1 $$,
  'the owner links an account to another creator');
select isnt_empty(
  $$ update tracking.creator_accounts set creator_id = null where id = (select acc from t) returning 1 $$,
  'and unlinks it');
select lives_ok(
  $$ insert into tracking.creators (workspace_id, name, pay_terms) select ws, 'New face', '{"cpm": 2}' from ids $$,
  'the owner adds a creator');
select isnt_empty(
  $$ update tracking.creators set name = 'Renamed', pay_terms = '{"cpm": 3}', notes = 'owner notes'
     where id = (select creator from t) returning 1 $$,
  'the owner renames a creator and changes the pay terms and notes');
select throws_ok(
  $$ update tracking.creator_accounts set status = 'archived' where id = (select acc from t) $$,
  '42501', null, 'the owner still stops tracking through the API only');
select throws_ok(
  $$ update tracking.creators set group_id = null where id = (select creator from t) $$,
  '42501', null, 'the owner still moves a creator out of a program through the API only');
select throws_ok(
  $$ delete from tracking.creators where id = (select rival from t) $$,
  '42501', null, 'the owner cannot delete a creator either (history is kept)');
select throws_ok(
  $$ delete from tracking.creator_accounts where id = (select acc from t) $$,
  '42501', null, 'the owner cannot delete an account either');
select throws_ok(
  $$ insert into tracking.payout_lines (workspace_id, period_id, creator_id, kind, amount_cents)
     select ws, (select period from t), (select rival from t), 'adjustment', 100 from ids $$,
  '42501', null, 'the owner writes payout lines through the API only');
select throws_ok(
  $$ update tracking.payout_periods set status = 'paid' where id = (select period from t) $$,
  '42501', null, 'the owner marks a period paid through the API only');
select throws_ok(
  $$ update tracking.videos set uploaded_at = '2026-10-15T00:00Z' where id = (select video from t) $$,
  '42501', null, 'the owner cannot move a video''s upload day either (the collector reads it)');
reset role;

select results_eq(
  $$ select a.creator_id, c.name, c.pay_terms, c.notes
     from tracking.creator_accounts a, tracking.creators c
     where a.id = (select acc from t) and c.id = (select creator from t) $$,
  $$ select null::uuid, 'Renamed'::text, '{"cpm": 3}'::jsonb, 'owner notes'::text $$,
  'the owner''s changes hold');

-- The server (the API and the collector) --------------------------------------
set local role service_role;
select lives_ok(
  $$ update tracking.creator_accounts set creator_id = (select creator from t) where id = (select acc from t) $$,
  'the API links accounts');
select lives_ok(
  $$ update tracking.creators set name = 'creator r91', pay_terms = '{}' where id = (select creator from t) $$,
  'the API edits creators');
select lives_ok(
  $$ update tracking.videos set uploaded_at = '2026-09-02T00:00Z', vendor_upload_day = '2026-09-02'
     where id = (select video from t) $$,
  'the collector sets the upload day');
reset role;

select ok(
  not exists (select 1 from pg_policies
              where schemaname = 'tracking' and tablename in ('creators', 'creator_accounts')
                and cmd <> 'SELECT'
                and coalesce(qual, '') || coalesce(with_check, '') !~ 'is_workspace_owner\('),
  'every write policy on creators and creator_accounts is the owner''s');

select * from finish();
rollback;
