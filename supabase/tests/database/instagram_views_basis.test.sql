begin;
\ir ../fixtures/seed.psql
select plan(15);

-- sierra: a reel imported at 761,482 (Instagram plus Facebook), then our
-- collector read Instagram alone, 12,418, before the views basis existed. The
-- account is unverified (a cross-poster whose Facebook copy we cannot find),
-- so the rollup must carry 761,482, never drop.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('basis', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle, views_basis)
  select id, 'instagram', h, b from ws,
    (values ('sierra', 'unverified'), ('tango', 'instagram_only'), ('oscar', 'combined')) as x(h, b)
  returning workspace_id, id, handle
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at,
                               crosspost_external_id, crosspost_checked_at)
  select acc.workspace_id, acc.id, 'instagram', x.n, 'https://example.com/' || x.n,
         timestamptz '2026-08-09T15:00Z', x.fb, x.checked
  from acc join (values
    ('sierra', 'sierra', null, null::timestamptz),
    ('tango', 'tango', null, null),
    ('oscar', 'oscar_paired', 'fb1', timestamptz '2026-10-28T23:00Z'),
    ('oscar', 'oscar_unsettled', null, null)
  ) as x(h, n, fb, checked) on x.h = acc.handle
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.ig
from v join (values
  ('sierra', timestamptz '2026-10-28T20:10Z', 'imported', 761482::bigint, null::bigint),
  ('sierra', timestamptz '2026-10-28T23:55Z', 'scrapecreators', 12418, 12418),
  ('sierra', timestamptz '2026-10-29T12:00Z', 'scrapecreators', null, 12486),
  ('tango', timestamptz '2026-10-28T20:00Z', 'imported', 500, null),
  ('tango', timestamptz '2026-10-29T12:00Z', 'scrapecreators', 520, 520),
  ('oscar_paired', timestamptz '2026-10-28T12:00Z', 'imported', 214377, null),
  ('oscar_paired', timestamptz '2026-10-29T00:30Z', 'scrapecreators', 63908, 63908),
  ('oscar_paired', timestamptz '2026-10-30T00:30Z', 'scrapecreators', 215141, 63990),
  ('oscar_unsettled', timestamptz '2026-10-28T12:00Z', 'imported', 900, null),
  ('oscar_unsettled', timestamptz '2026-10-29T12:00Z', 'scrapecreators', 400, 400)
) as s(name, at, src, views, ig) on s.name = v.name;

select tracking.rollup_video_daily(id, '2026-10-31') from v;

select results_eq(
  $$ select day, method, views from tracking.video_daily
     where video_id = (select id from v where name = 'sierra') and day >= '2026-10-28' order by day $$,
  $$ values ('2026-10-28'::date, 'snapshot', 761482::bigint),
            ('2026-10-29'::date, 'carried', 761482::bigint),
            ('2026-10-30'::date, 'carried', 761482::bigint),
            ('2026-10-31'::date, 'carried', 761482::bigint) $$,
  'unverified account: Instagram-only reads are ignored and the imported figure carries'
);

select is(
  (select count(*) from tracking.video_daily d join v on v.id = d.video_id where d.views_gained < 0),
  0::bigint,
  'no video loses views from one day to the next'
);

select is(
  (select views from tracking.video_daily where video_id = (select id from v where name = 'tango') and day = '2026-10-29'),
  520::bigint,
  'instagram_only account: our Instagram read counts'
);

select results_eq(
  $$ select day, views from tracking.video_daily
     where video_id = (select id from v where name = 'oscar_paired') and day >= '2026-10-28' order by day $$,
  $$ values ('2026-10-28'::date, 214377::bigint),
            ('2026-10-29'::date, 214759::bigint),
            ('2026-10-30'::date, 215141::bigint),
            ('2026-10-31'::date, 215141::bigint) $$,
  'combined account, paired reel: a read without the Facebook part is ignored, the combined one counts'
);

select is(
  (select views from tracking.video_daily where video_id = (select id from v where name = 'oscar_unsettled') and day = '2026-10-29'),
  900::bigint,
  'combined account, reel not yet settled: our Instagram read is ignored'
);

update tracking.creator_accounts set views_basis = 'combined' where handle = 'sierra';
update tracking.videos set crosspost_checked_at = '2026-10-29T00:00Z' where external_id = 'sierra';
select tracking.rollup_video_daily((select id from v where name = 'sierra'), '2026-10-31');
select is(
  (select views from tracking.video_daily where video_id = (select id from v where name = 'sierra') and day = '2026-10-29'),
  12418::bigint,
  'the basis is data: flipping it changes the rollup with no code change'
);

-- A video whose every own snapshot is excluded and that has no
-- imported reading keeps no views from earlier rollups.
with acc as (select workspace_id, id from tracking.creator_accounts where handle = 'sierra'),
nv as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select workspace_id, id, 'instagram', 'november_new', 'https://example.com/november_new', timestamptz '2026-10-28T20:10Z'
  from acc returning id, workspace_id
)
insert into v select 'november_new', id, workspace_id from nv;
update tracking.creator_accounts set views_basis = 'instagram_only' where handle = 'sierra';
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select ws, id, '2026-10-28T23:55Z', 'scrapecreators', 159, 159 from v where name = 'november_new';
select tracking.rollup_video_daily((select id from v where name = 'november_new'), '2026-10-29');
update tracking.creator_accounts set views_basis = 'unverified' where handle = 'sierra';
select tracking.rollup_video_daily((select id from v where name = 'november_new'), '2026-10-29');
select is(
  (select count(*) from tracking.video_daily
   where video_id = (select id from v where name = 'november_new') and views is not null),
  0::bigint,
  'with no qualifying snapshot left, earlier daily rows lose their views (rows stay)'
);
select is(
  (select count(*) from tracking.video_daily where video_id = (select id from v where name = 'november_new')),
  2::bigint,
  'and no daily row is deleted'
);

with acc as (select workspace_id, id from tracking.creator_accounts where handle = 'tango'),
nv as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select workspace_id, id, 'instagram', 'never_read', 'https://example.com/never_read', timestamptz '2026-06-20T02:12Z'
  from acc returning id, workspace_id
)
insert into v select 'never_read', id, workspace_id from nv;
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select ws, id, x.at, x.src::tracking.data_source, x.views, null from v,
  (values (timestamptz '2026-10-28T20:00Z', 'imported', 208543::bigint),
          (timestamptz '2026-10-29T01:30Z', 'public', null::bigint)) as x(at, src, views)
where name = 'never_read';
select is(
  (select array_agg(x.video_id) from tracking.videos_without_own_read((select ws from v limit 1), 'instagram') x),
  array[(select id from v where name = 'never_read')],
  'videos_without_own_read: an import and a read without views do not count as our read'
);

-- Members cannot change the views basis, the pairing or the public-miss marks.
create temp table member as select gen_random_uuid() as u, (select ws from v limit 1) as ws;
grant select on member to authenticated;
insert into public.workspace_members (workspace_id, user_id, role)
select ws, u, 'owner' from member on conflict do nothing;
select test_fixtures.login((select u from member));
select throws_ok(
  $$ update tracking.creator_accounts set views_basis = 'combined' where handle = 'sierra' $$,
  '42501', null, 'members cannot change views_basis');
select throws_ok(
  $$ update tracking.creator_accounts set crosspost_profile_id = 'x' where handle = 'sierra' $$,
  '42501', null, 'members cannot set a crosspost profile');
select throws_ok(
  $$ update tracking.videos set crosspost_external_id = 'x' where external_id = 'sierra' $$,
  '42501', null, 'members cannot pair a reel');
select throws_ok(
  $$ update tracking.videos set public_miss_at = now() where external_id = 'sierra' $$,
  '42501', null, 'members cannot mark a public miss');
select lives_ok(
  $$ update tracking.creator_accounts set creator_id = null where handle = 'sierra' $$,
  'an owner still links the account to its creator');
reset role;
set local role service_role;
select lives_ok(
  $$ update tracking.creator_accounts set views_basis = 'combined' where handle = 'sierra' $$,
  'the server sets views_basis');
reset role;

select * from finish();
rollback;
