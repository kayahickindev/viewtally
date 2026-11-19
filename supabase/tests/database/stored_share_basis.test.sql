begin;
\ir ../fixtures/seed.psql
select plan(5);

-- The stored rollup kept the imported history share and save
-- counts on import days and ours after, so daily_totals stepped down on the
-- switch day. TikTok 7000000000000000102's reads, 10-25 to 10-30.
create temp table v (id uuid, ws uuid);
with ws as (
  insert into public.workspaces (name, created_by) values ('share-basis', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'share_basis' from ws returning workspace_id, id
), vid as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select workspace_id, id, 'tiktok', '7000000000000000102', 'https://example.com/x', timestamptz '2026-09-10T15:00Z' from acc
  returning id, workspace_id
)
insert into v select id, workspace_id from vid;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, shares, saves)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.shares, s.saves
from v, (values
  (timestamptz '2026-10-25 22:21:00+00', 'imported', 936214::bigint, 7236::bigint, 31540::bigint),
  ('2026-10-25 23:59:59.999+00', 'imported', 944903, 20915, 31712),
  ('2026-10-26 23:59:59.999+00', 'imported', 945170, 20915, 31709),
  ('2026-10-27 23:59:59.999+00', 'imported', 945301, 20915, 31707),
  ('2026-10-28 16:41:07.512+00', 'imported', 936642, 7236, 0),
  ('2026-10-28 23:59:59.999+00', 'imported', 945402, 20915, 31707),
  ('2026-10-29 01:37:22.140+00', 'scrapecreators', 936811, 7236, 31536),
  ('2026-10-30 21:18:09.377+00', 'scrapecreators', 937140, 7236, 31538)
) as s(at, src, views, shares, saves);

select tracking.rollup_video_daily(id, '2026-10-30') from v;

select is(
  (select shares from tracking.video_daily where video_id = (select id from v) and day = '2026-10-28'),
  7236::bigint,
  'a history day''s shares are on the platform''s basis: 20,915 less the 13,679 offset'
);
select is(
  (select saves from tracking.video_daily where video_id = (select id from v) and day = '2026-10-27'),
  31535::bigint,
  'and its saves: 31,707 less the 172 offset'
);
select is(
  (select array_agg(shares_gained order by day) from tracking.video_daily
   where video_id = (select id from v) and day between '2026-10-27' and '2026-10-30'),
  array[0, 0, 0, 0]::bigint[],
  'no step down where our own reads take over'
);
select is(
  (select row(r.shares, r.saves)::text from tracking.lens_rebased((select ws from v), array[(select id from v)], array[date '2026-10-28']) r),
  '(7236,31535)',
  'the lens reads the same counts: the offset is not taken off twice'
);
select is(
  (select views from tracking.video_daily where video_id = (select id from v) and day = '2026-10-28'),
  945402::bigint,
  'views stay as stored (the lens rebases them; payouts read their own reading)'
);

select * from finish();
rollback;
