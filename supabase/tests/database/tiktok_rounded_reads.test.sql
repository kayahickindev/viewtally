begin;
\ir ../fixtures/seed.psql
select plan(14);

-- TikTok's public page shows counts of 1M and more in 0.1M steps.
-- Such a read never sets a day once the video has an exact read (ScrapeCreators
-- or an imported reading) up to the rollup day. With no exact read it still counts.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('rounded-reads', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, p::tracking.platform, 'rounded_' || p from ws, (values ('tiktok'), ('facebook')) as x(p)
  returning workspace_id, id, platform
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select acc.workspace_id, acc.id, acc.platform, x.ext, 'https://example.com/' || x.ext, timestamptz '2026-10-20T15:00Z'
  from acc join (values
    ('tiktok', 'same_day'), ('tiktok', 'day_before'), ('tiktok', 'no_exact'), ('tiktok', 'below_1m'),
    ('tiktok', 'excluded_exact'), ('tiktok', 'exact_later'), ('tiktok', 'fill_null_views'),
    ('tiktok', 'fill_rounded'), ('facebook', 'facebook')
  ) as x(p, ext) on x.p = acc.platform::text
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, likes)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.likes
from v join (values
  -- 7000000000000000101 on Oct 28: imported 1,034,114, then the public 1,000,000.
  ('same_day', timestamptz '2026-10-25T22:14Z', 'imported', 1031270::bigint, null::bigint),
  ('same_day', timestamptz '2026-10-28T17:20Z', 'imported', 1034114, null),
  ('same_day', timestamptz '2026-10-28T22:40Z', 'public', 1000000, null),
  ('same_day', timestamptz '2026-10-29T02:10Z', 'scrapecreators', 1034465, null),
  -- An exact read days before the rounded one.
  ('day_before', timestamptz '2026-10-25T22:14Z', 'scrapecreators', 1021437, null),
  ('day_before', timestamptz '2026-10-28T22:40Z', 'public', 1000000, null),
  -- Nothing exact: the rounded read is all there is.
  ('no_exact', timestamptz '2026-10-28T22:40Z', 'public', 1300000, null),
  -- Below 1M the public count is exact to 100 and still counts.
  ('below_1m', timestamptz '2026-10-25T22:14Z', 'scrapecreators', 950000, null),
  ('below_1m', timestamptz '2026-10-28T22:40Z', 'public', 960000, null),
  -- The only exact read is excluded, so it supersedes nothing.
  ('excluded_exact', timestamptz '2026-10-25T22:14Z', 'scrapecreators', 1021437, null),
  ('excluded_exact', timestamptz '2026-10-28T22:40Z', 'public', 1000000, null),
  -- The exact read comes the day after; rolled up to Oct 28 it does not count yet.
  ('exact_later', timestamptz '2026-10-28T22:40Z', 'public', 1000000, null),
  ('exact_later', timestamptz '2026-10-29T02:10Z', 'scrapecreators', 1034465, null),
  -- A views-only import fills likes from a later public row that has likes but no views.
  ('fill_null_views', timestamptz '2026-10-28T10:00Z', 'imported', 1034114, null),
  ('fill_null_views', timestamptz '2026-10-28T12:00Z', 'public', null, 500),
  -- A views-only import fills likes from the exact read, not the later rounded row.
  ('fill_rounded', timestamptz '2026-10-28T08:00Z', 'scrapecreators', 1033000, 600),
  ('fill_rounded', timestamptz '2026-10-28T10:00Z', 'imported', 1034114, null),
  ('fill_rounded', timestamptz '2026-10-28T12:00Z', 'public', 1000000, 700),
  -- Other platforms are untouched: Facebook's public read stays the day's latest.
  ('facebook', timestamptz '2026-10-25T22:14Z', 'scrapecreators', 1021437, null),
  ('facebook', timestamptz '2026-10-28T22:40Z', 'public', 1000000, null)
) as s(name, at, src, views, likes) on s.name = v.name;

insert into tracking.snapshot_exclusions (workspace_id, snapshot_id, reason)
select s.workspace_id, s.id, 'test'
from tracking.video_snapshots s join v on v.id = s.video_id
where v.name = 'excluded_exact' and s.source = 'scrapecreators';

select tracking.rollup_video_daily(id, '2026-10-29') from v where name <> 'exact_later';
select tracking.rollup_video_daily(id, '2026-10-28') from v where name = 'exact_later';

create temp view d as
select v.name, d.day, d.views, d.likes, d.method
from tracking.video_daily d join v on v.id = d.video_id;

select is(
  (select views from d where name = 'same_day' and day = '2026-10-28'),
  1034114::bigint,
  'the day takes the exact read, not a later rounded public read'
);
select is(
  (select views from d where name = 'same_day' and day = '2026-10-27'),
  1033166::bigint,
  'days before interpolate between exact reads, not toward the rounded one'
);
select is(
  (select views from d where name = 'day_before' and day = '2026-10-28'),
  1021437::bigint,
  'an earlier exact read carries over a rounded public read'
);
select is(
  (select count(*) from tracking.video_daily d
   join tracking.video_snapshots s on s.id = d.snapshot_id
   where d.video_id in (select id from v where name in ('same_day', 'day_before'))
     and s.source = 'public'),
  0::bigint,
  'no day of a video with an exact read points at a rounded public read'
);
select is(
  (select views from d where name = 'no_exact' and day = '2026-10-28'),
  1300000::bigint,
  'with no exact read the rounded read still counts'
);
select is(
  (select views from d where name = 'below_1m' and day = '2026-10-28'),
  960000::bigint,
  'a public read below 1M counts as before'
);
select is(
  (select views from d where name = 'excluded_exact' and day = '2026-10-28'),
  1000000::bigint,
  'an excluded exact read does not supersede the rounded read'
);
select is(
  (select views from d where name = 'exact_later' and day = '2026-10-28'),
  1000000::bigint,
  'an exact read after p_today does not supersede: rolled up to Oct 28 the day keeps the rounded read'
);
select is(
  (select views from d where name = 'facebook' and day = '2026-10-28'),
  1000000::bigint,
  'a non-TikTok public read of 1M or more is untouched'
);
select is(
  (select likes from d where name = 'fill_null_views' and day = '2026-10-28'),
  500::bigint,
  'the likes fill keeps a public TikTok row that has likes but no views'
);
select is(
  (select likes from d where name = 'fill_rounded' and day = '2026-10-28'),
  600::bigint,
  'the likes fill skips a superseded rounded row'
);
select is(
  tracking.rounded_read_superseded((select id from v where name = 'same_day'), 'tiktok', 'public', null, now()),
  false,
  'a read without views is never superseded (false, not null)'
);
select ok(
  has_function_privilege('service_role',
    'tracking.rounded_read_superseded(uuid, tracking.platform, tracking.data_source, bigint, timestamptz)', 'execute'),
  'service_role can execute rounded_read_superseded'
);
select ok(
  not has_function_privilege('authenticated',
    'tracking.rounded_read_superseded(uuid, tracking.platform, tracking.data_source, bigint, timestamptz)', 'execute')
  and not has_function_privilege('anon',
    'tracking.rounded_read_superseded(uuid, tracking.platform, tracking.data_source, bigint, timestamptz)', 'execute'),
  'authenticated and anon cannot execute rounded_read_superseded'
);

select * from finish();
rollback;
