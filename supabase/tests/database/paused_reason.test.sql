-- creator_accounts.paused_reason is server-only. A member cannot set
-- it on insert or update, so Track Accounts only wakes accounts the import
-- paused at the cap.
begin;
\ir ../fixtures/seed.psql
select plan(4);

create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000045'::uuid as member,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000045', 'w45') as ws;
grant select on ids to authenticated, service_role;

insert into tracking.creator_accounts (workspace_id, platform, handle, status)
select ws, 'instagram', 'paused_by_person', 'paused' from ids;
insert into tracking.creator_accounts (workspace_id, platform, handle, status, paused_reason)
select ws, 'instagram', 'paused_by_cap', 'paused', 'cap' from ids;

grant insert on tracking.creator_accounts to authenticated;
create policy "test members insert creator_accounts" on tracking.creator_accounts
  for insert to authenticated with check (true);

select test_fixtures.login((select member from ids));

insert into tracking.creator_accounts (workspace_id, platform, handle, status, paused_reason)
select ws, 'tiktok', 'member_added_45', 'paused', 'cap' from ids;
select is(
  (select paused_reason from tracking.creator_accounts where handle = 'member_added_45'), null,
  'a member inserting an account gets no paused_reason');

select throws_ok(
  $$ update tracking.creator_accounts set paused_reason = 'cap' where handle = 'paused_by_person' $$,
  '42501', null, 'a member cannot set paused_reason');
select throws_ok(
  $$ update tracking.creator_accounts set paused_reason = null where handle = 'paused_by_cap' $$,
  '42501', null, 'a member cannot clear paused_reason');

reset role;
update tracking.creator_accounts set paused_reason = 'cap' where handle = 'paused_by_person';
select is(
  (select paused_reason from tracking.creator_accounts where handle = 'paused_by_person'), 'cap',
  'the server can set paused_reason');

select * from finish();
rollback;
