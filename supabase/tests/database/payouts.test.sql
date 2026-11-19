begin;
\ir ../fixtures/seed.psql
select plan(37);

-- Video "tt" (TikTok, uploaded 2026-10-01) with snapshots on Oct 3 (two),
-- Oct 6 and Oct 8, and one after the reading day. Video "ig" (Instagram) has
-- The imported combined count on Oct 5 and Oct 9 and an Instagram-only read
-- from the public collector on Oct 7, which must never decide pay.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('payouts', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'payouts' from ws returning workspace_id, id
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select acc.workspace_id, acc.id, p::tracking.platform, n, 'https://example.com/' || n, timestamptz '2026-10-01T15:00Z'
  from acc, (values ('tt', 'tiktok'), ('ig', 'instagram'), ('none', 'tiktok')) as x(n, p)
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.ig_only
from v join (values
  ('tt', timestamptz '2026-10-03T08:00Z', 'public',             50::bigint, null::bigint),
  ('tt', timestamptz '2026-10-03T20:00Z', 'public',            100, null),
  ('tt', timestamptz '2026-10-06T12:00Z', 'public',            200, null),
  ('tt', timestamptz '2026-10-08T12:00Z', 'public',            211, null),
  ('tt', timestamptz '2026-10-11T12:00Z', 'public',            999, null),
  ('ig', timestamptz '2026-10-05T00:00Z', 'imported', 700, null),
  ('ig', timestamptz '2026-10-07T23:00Z', 'scrapecreators',     40, 40),
  ('ig', timestamptz '2026-10-09T23:59:59.999Z', 'imported', 900, null)
) as s(name, at, src, views, ig_only) on s.name = v.name;

select tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-10-10');

select results_eq(
  $$ select r.day, r.views, r.method
     from tracking.payout_views_at(
       (select array_agg(id) from v, generate_series(date '2026-10-01', date '2026-10-10', interval '1 day') where name = 'tt'),
       (select array_agg(g::date) from v, generate_series(date '2026-10-01', date '2026-10-10', interval '1 day') g where name = 'tt'),
       '2026-10-10') r
     order by r.day $$,
  $$ select day, views, method from tracking.video_daily
     where video_id = (select id from v where name = 'tt') order by day $$,
  'on TikTok the payout reading equals video_daily on every day: backfill, snapshot, interpolated, carried'
);

select is(
  (select views from tracking.payout_views_at(array[(select id from v where name = 'tt')], array[date '2026-10-12'], '2026-10-10')),
  211::bigint,
  'a snapshot captured after p_today is ignored'
);

select results_eq(
  $$ select r.day, r.views, r.method, r.source::text
     from tracking.payout_views_at(
       array_fill((select id from v where name = 'ig'), array[4]),
       array[date '2026-10-04', date '2026-10-07', date '2026-10-09', date '2026-10-12'],
       '2026-10-12') r
     order by r.day $$,
  $$ values
     ('2026-10-04'::date, 700::bigint, 'backfill', 'imported'),
     ('2026-10-07'::date, 800::bigint, 'interpolated', null),
     ('2026-10-09'::date, 900::bigint, 'snapshot', 'imported'),
     ('2026-10-12'::date, 900::bigint, 'carried', 'imported') $$,
  'Instagram reads only the combined count: the Instagram-only read on Oct 7 is skipped'
);

select results_eq(
  $$ select r.views, r.method from tracking.payout_views_at(array[(select id from v where name = 'none')], array[date '2026-10-31']) r $$,
  $$ values (null::bigint, 'missing') $$,
  'a video with no snapshot reads missing, never 0'
);

-- Which reading a payout takes on a day (with views basis): a
-- An imported reading wins on its day; otherwise exactly the reads the rollup
-- accepts count. "tt2" is TikTok; "ig_ok" sits on an Instagram account
-- verified as not cross-posting; "ig_unv" on an unverified one.
with acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle, views_basis)
  select ws, 'instagram', h, b from v, (values ('verified_ig', 'instagram_only'), ('unverified_ig', 'unverified')) x(h, b)
  where name = 'tt'
  returning workspace_id, id, handle
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select a.workspace_id, a.id, 'instagram', n, 'https://example.com/' || n, timestamptz '2026-10-01T00:00Z'
  from acc a join (values ('verified_ig', 'ig_ok'), ('unverified_ig', 'ig_unv')) x(h, n) on x.h = a.handle
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;
insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
select ws, (select account_id from tracking.videos where id = v.id), 'tiktok', 'tt2', 'https://example.com/tt2', timestamptz '2026-10-01T00:00Z'
from v where name = 'tt';
insert into v select 'tt2', id, workspace_id from tracking.videos where external_id = 'tt2';

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.ig_only
from v join (values
  ('tt2',    timestamptz '2026-10-05T10:00Z', 'imported', 500::bigint, null::bigint),
  ('tt2',    timestamptz '2026-10-05T20:00Z', 'public',            530, null),
  ('ig_ok',  timestamptz '2026-10-05T00:00Z', 'imported', 700, null),
  ('ig_ok',  timestamptz '2026-10-07T12:00Z', 'scrapecreators',    760, 760),
  ('ig_ok',  timestamptz '2026-10-09T12:00Z', 'imported', 900, null),
  ('ig_ok',  timestamptz '2026-10-09T20:00Z', 'scrapecreators',    905, 905),
  ('ig_unv', timestamptz '2026-10-05T00:00Z', 'imported', 700, null),
  ('ig_unv', timestamptz '2026-10-07T12:00Z', 'scrapecreators',     40, 40),
  ('ig_unv', timestamptz '2026-10-09T12:00Z', 'imported', 900, null)
) as s(name, at, src, views, ig_only) on s.name = v.name;

select results_eq(
  $$ select r.views, r.source::text from tracking.payout_views_at(
       array[(select id from v where name = 'tt2')], array[date '2026-10-05'], '2026-10-12') r $$,
  $$ values (500::bigint, 'imported') $$,
  'an imported reading wins on its day, over a later collector read the same day'
);
select results_eq(
  $$ select r.day, r.views, r.method, r.source::text from tracking.payout_views_at(
       array_fill((select id from v where name = 'ig_ok'), array[2]), array[date '2026-10-07', date '2026-10-09'], '2026-10-12') r
     order by r.day $$,
  $$ values ('2026-10-07'::date, 760::bigint, 'snapshot', 'scrapecreators'),
            ('2026-10-09'::date, 900::bigint, 'snapshot', 'imported') $$,
  'a verified account''s collector read fills a day with no import; the import still wins on its own day'
);
select results_eq(
  $$ select r.views, r.method from tracking.payout_views_at(
       array[(select id from v where name = 'ig_unv')], array[date '2026-10-07'], '2026-10-12') r $$,
  $$ values (800::bigint, 'interpolated') $$,
  'an unverified account''s Instagram-only read never counts'
);

-- The program: one fixed set of terms, written by the server only.
create temp table g as
with grp as (
  insert into tracking.creator_groups (workspace_id, name, posted_on_or_after, milestones)
  select ws, 'Example Creators', '2026-08-01',
    '[{"views":10000,"cents":1000},{"views":50000,"cents":2000}]'::jsonb
  from v where name = 'tt'
  returning id, workspace_id
), cr as (
  insert into tracking.creators (workspace_id, name, group_id)
  select workspace_id, 'Golf', id from grp returning id, workspace_id, group_id
)
select (select id from grp) as group_id, (select id from cr) as creator_id, (select workspace_id from grp) as ws;

select is(
  (select bonus_window_days || ',' || currency from tracking.creator_groups where id = (select group_id from g)),
  '30,USD',
  'a program defaults to the 30-day window in USD'
);

-- Payments are computed, not recorded: no payment workflow objects exist.
select hasnt_table('tracking', 'payout_statuses', 'no payment statuses');
select hasnt_function('tracking', 'record_payout_status', 'no payment recording');
select hasnt_function('tracking', 'forbid_late_payout_line', 'no line freeze');
select hasnt_function('tracking', 'forbid_period_move', 'no period guard for recorded payments');
select hasnt_column('tracking', 'creator_groups', 'period_rule', 'calendar months only');
select hasnt_column('tracking', 'creator_groups', 'base_cents_per_video', 'no base pay');
select hasnt_column('tracking', 'creator_groups', 'cpm_cents', 'no CPM');
select hasnt_column('tracking', 'creator_groups', 'posting_target', 'no posting target');
select hasnt_column('tracking', 'creator_groups', 'pay_only_increase', 'never stacked, always');
select hasnt_column('tracking', 'creators', 'email', 'no email invites');
select hasnt_column('tracking', 'payout_periods', 'group_id', 'payout periods as they were');

select throws_ok(
  $$ insert into tracking.creator_groups (workspace_id, name, milestones)
     select ws, 'ten tiers', (select jsonb_agg(jsonb_build_object('views', n * 1000, 'cents', n)) from generate_series(1, 10) n)
     from g $$,
  '23514', null, 'at most 9 milestone tiers'
);
select throws_ok(
  $$ delete from tracking.creator_groups where id = (select group_id from g) $$,
  '23503', null, 'a program with creators cannot be deleted'
);

insert into tracking.payout_periods (workspace_id, starts_on, ends_on)
select ws, '2026-08-01', '2026-08-31' from g;
select throws_ok(
  $$ insert into tracking.payout_periods (workspace_id, starts_on, ends_on) select ws, '2026-08-01', '2026-08-31' from g $$,
  '23505', null, 'one payout period per workspace and span, as before'
);

-- Members, owners included, read the program and payouts; only the server writes them.
insert into tracking.creator_groups (workspace_id, name) select ws, 'Empty group' from g;
insert into public.workspace_members (workspace_id, user_id, role)
select ws, 'cccccccc-0000-0000-0000-000000000003', 'owner' from g;
insert into public.workspace_members (workspace_id, user_id, role)
select ws, 'dddddddd-0000-0000-0000-000000000004', 'member' from g;
grant select on g to authenticated;

select test_fixtures.login('cccccccc-0000-0000-0000-000000000003');
select is((select count(*) from tracking.creator_groups where workspace_id = (select ws from g)), 2::bigint,
  'the owner reads the program');
select throws_ok(
  $$ insert into tracking.creator_groups (workspace_id, name) select ws, 'owner group' from g $$,
  '42501', null, 'the owner cannot create a program through PostgREST');
select throws_ok(
  $$ update tracking.creator_groups set milestones = '[]'::jsonb where id = (select group_id from g) $$,
  '42501', null, 'the owner cannot change the tiers through PostgREST');
select throws_ok(
  $$ delete from tracking.creator_groups where name = 'Empty group' $$,
  '42501', null, 'the owner cannot delete a program through PostgREST');
select throws_ok(
  $$ update tracking.creators set group_id = null where id = (select creator_id from g) $$,
  '42501', null, 'the owner cannot move a creator out of the program through PostgREST');
select throws_ok(
  $$ update tracking.creators set offboarded_at = now() where id = (select creator_id from g) $$,
  '42501', null, 'the owner cannot off-board through PostgREST');
reset role;

select test_fixtures.login('dddddddd-0000-0000-0000-000000000004');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name, group_id) select ws, 'sneaky', group_id from g $$,
  '42501', null, 'a member cannot add a creator to the program');
select throws_ok(
  $$ insert into tracking.creators (workspace_id, name) select ws, 'new face' from g $$,
  '42501', null, 'a member cannot add a creator outside the program either (the roster is the owner''s)');
select is_empty(
  $$ update tracking.creators set notes = 'met at VidCon' where id = (select creator_id from g) returning 1 $$,
  'a member cannot edit a creator''s other fields');
select is_empty(
  $$ update tracking.creators set status = 'archived' where id = (select creator_id from g) returning 1 $$,
  'a member cannot archive a creator (and so drop them from the ledger)');
select throws_ok(
  $$ insert into tracking.payout_periods (workspace_id, starts_on, ends_on) select ws, '2026-09-01', '2026-09-30' from g $$,
  '42501', null, 'a member cannot write a payout period');
select throws_ok(
  $$ insert into tracking.payout_lines (workspace_id, period_id, creator_id, kind, amount_cents)
     select ws, (select id from tracking.payout_periods where workspace_id = g.ws), creator_id, 'adjustment', 50000 from g $$,
  '42501', null, 'a member cannot add a payout line');
reset role;

select is(
  (select jsonb_array_length(milestones) from tracking.creator_groups where id = (select group_id from g)), 2,
  'the owner''s update of the milestones changed nothing');
select is(
  (select count(*) from tracking.creator_groups where name = 'Empty group'), 1::bigint,
  'the owner''s delete of a program removed nothing');
select lives_ok(
  $$ update tracking.creators set offboarded_at = now() where id = (select creator_id from g) $$,
  'the server off-boards a creator');

select * from finish();
rollback;
