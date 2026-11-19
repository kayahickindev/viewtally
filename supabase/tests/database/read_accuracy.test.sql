begin;
\ir ../fixtures/seed.psql
select plan(32);

-- Read and rollup accuracy rules.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('read-accuracy', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle, views_basis, crosspost_profile_id, crosspost_profile_url)
  select ws.id, x.p::tracking.platform, x.handle, x.basis, x.profile, x.profile_url
  from ws, (values
    ('instagram', 'ra_combined', 'combined', '100', 'https://www.facebook.com/100'),
    ('instagram', 'ra_graph', 'combined', null, null),
    ('instagram', 'ra_ig_only', 'instagram_only', null, null),
    ('instagram', 'ra_unverified', 'unverified', null, null),
    ('tiktok', 'ra_tiktok', 'unverified', null, null)
  ) as x(p, handle, basis, profile, profile_url)
  returning workspace_id, id, handle
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at,
    crosspost_external_id, crosspost_checked_at)
  select acc.workspace_id, acc.id, x.p::tracking.platform, x.ext, 'https://example.com/' || x.ext,
    timestamptz '2026-09-30T15:00Z', x.xid, x.xchecked
  from acc join (values
    ('ra_combined', 'instagram', 'unchecked', null, null::timestamptz),
    ('ra_combined', 'instagram', 'unchecked_real', null, null),
    ('ra_combined', 'instagram', 'paired', '555', timestamptz '2026-10-01T00:00Z'),
    ('ra_graph', 'instagram', 'graph_unchecked', null, null),
    ('ra_ig_only', 'instagram', 'ig_only', null, null),
    ('ra_unverified', 'instagram', 'unverified_reel', null, null),
    ('ra_tiktok', 'tiktok', 'rounded_day30', null, null),
    ('ra_tiktok', 'tiktok', 'rounded_alone', null, null),
    ('ra_tiktok', 'tiktok', 'zeroed', null, null),
    ('ra_tiktok', 'tiktok', 'zero_first', null, null),
    ('ra_tiktok', 'tiktok', 'gone', null, null),
    ('ra_tiktok', 'tiktok', 'flaky', null, null)
  ) as x(handle, p, ext, xid, xchecked) on x.handle = acc.handle
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only, likes, likes_ig_only, comments)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.ig, s.likes, s.likes_ig, s.comments
from v join (values
  -- a combined account's reel, cross-post not checked yet.
  ('unchecked', timestamptz '2026-10-30T21:26Z', 'scrapecreators', 1000::bigint, 1000::bigint, null::bigint, null::bigint, null::bigint),
  -- As the collector stores it: views left null until the check.
  ('unchecked_real', timestamptz '2026-10-29T21:10Z', 'scrapecreators', null, 1642, null, 37, null),
  ('unchecked_real', timestamptz '2026-10-30T12:05Z', 'scrapecreators', null, 3418, null, 74, null),
  -- A paired reel: combined 57,931 against 26,817 on Instagram.
  ('paired', timestamptz '2026-10-30T21:00Z', 'scrapecreators', 57931, 26817, 900, 500, 20),
  -- A Graph-verified account (combined, no Facebook profile): its own unchecked
  -- reads stay out; the Graph reads carry the count.
  ('graph_unchecked', timestamptz '2026-10-30T09:00Z', 'ig_graph', 5000, 4000, null, null, null),
  ('graph_unchecked', timestamptz '2026-10-30T21:00Z', 'scrapecreators', null, 4100, null, null, null),
  -- an instagram_only reel, also on an imported reading.
  ('ig_only', timestamptz '2026-10-29T21:00Z', 'imported', 7000, null, null, null, null),
  ('ig_only', timestamptz '2026-10-30T21:00Z', 'scrapecreators', 7500, 7500, null, null, null),
  -- An unverified account shows the imported reading; its own read
  -- that day still gives Instagram's count.
  ('unverified_reel', timestamptz '2026-10-30T09:00Z', 'imported', 9000, null, null, null, null),
  ('unverified_reel', timestamptz '2026-10-30T12:00Z', 'scrapecreators', null, 7000, null, null, null),
  -- day 30 (Oct 30) has an exact read and a later rounded public read.
  ('rounded_day30', timestamptz '2026-10-30T12:00Z', 'scrapecreators', 40523, null, null, null, null),
  ('rounded_day30', timestamptz '2026-10-30T21:00Z', 'public', 40500, null, null, null, null),
  ('rounded_alone', timestamptz '2026-10-30T21:00Z', 'public', 40500, null, null, null, null),
  -- 5,000, then a zeroed public read with 12 comments.
  ('zeroed', timestamptz '2026-10-30T09:00Z', 'public', 5000, null, 300, null, 10),
  ('zeroed', timestamptz '2026-10-30T21:00Z', 'public', 0, null, 0, null, 12),
  -- A first read of 0 has nothing to contradict it and stays.
  ('zero_first', timestamptz '2026-10-30T21:00Z', 'public', 0, null, 0, null, 0)
) as s(name, at, src, views, ig, likes, likes_ig, comments) on s.name = v.name;

select tracking.rollup_video_daily(id, '2026-10-30') from v;

create temp view d as
select v.name, d.day, d.views, d.views_ig_only, d.likes
from tracking.video_daily d join v on v.id = d.video_id;

-- Unchecked cross-posts --------------------------------------------------------
select is(
  (select views from d where name = 'unchecked' and day = '2026-10-30'),
  1000::bigint,
  'a combined reel before its cross-post check shows its Instagram read, not 0'
);
select is(
  (select views from d where name = 'unchecked_real' and day = '2026-10-30'),
  3418::bigint,
  'an unchecked read stored with views null counts its Instagram-only views'
);
select is(
  (select likes from d where name = 'unchecked_real' and day = '2026-10-29'),
  37::bigint,
  'and its Instagram-only likes'
);
select is(
  (select views from d where name = 'graph_unchecked' and day = '2026-10-30'),
  5000::bigint,
  'a Graph-verified account (no Facebook profile) keeps its Graph read over an unchecked one of ours'
);
select is(
  (select count(*) from tracking.video_daily d
   join tracking.video_snapshots s on s.id = d.snapshot_id
   join v on v.id = d.video_id
   where v.name = 'graph_unchecked' and s.source = 'scrapecreators'),
  0::bigint,
  'no day of the Graph-verified reel points at its unchecked scrapecreators read'
);

-- Instagram's own count --------------------------------------------------------
select has_column('tracking', 'video_daily', 'views_ig_only', 'video_daily carries views_ig_only');
select is(
  (select views_ig_only from d where name = 'paired' and day = '2026-10-30'),
  26817::bigint,
  'a cross-posted combined reel carries Instagram''s own 26,817 beside the combined 57,931'
);
select is(
  (select views from d where name = 'paired' and day = '2026-10-30'),
  57931::bigint,
  'its views stay combined'
);
select is(
  (select views_ig_only from d where name = 'ig_only' and day = '2026-10-30'),
  7500::bigint,
  'an instagram_only reel''s views_ig_only equals its views'
);
select is(
  (select views_ig_only from d where name = 'ig_only' and day = '2026-10-29'),
  7000::bigint,
  'also on an imported reading'
);
select is(
  (select row(views, views_ig_only)::text from d where name = 'unverified_reel' and day = '2026-10-30'),
  '(9000,7000)',
  'a day read from an import takes views_ig_only from that day''s own read'
);
select is(
  (select views_ig_only from d where name = 'unchecked_real' and day = '2026-10-30'),
  3418::bigint,
  'an unchecked reel''s Instagram-only read is its views_ig_only'
);
select is(
  (select count(*) from d where name in ('zeroed', 'rounded_day30') and views_ig_only is not null),
  0::bigint,
  'views_ig_only is null off Instagram'
);
select is(
  (select r.views_ig_only from tracking.video_rows_at(
     (select ws from v where name = 'paired'), array[(select id from v where name = 'paired')], array[date '2026-10-30']) r),
  26817::bigint,
  'video_rows_at returns views_ig_only'
);

-- Rounded TikTok reads ---------------------------------------------------------
select ok(tracking.tiktok_read_rounded('tiktok', 'public', 40500), 'a public TikTok read of 40,500 is rounded');
select ok(not tracking.tiktok_read_rounded('tiktok', 'public', 40523), '40,523 is not');
select ok(not tracking.tiktok_read_rounded('tiktok', 'public', 9900), 'below 10,000 the page is exact');
select ok(not tracking.tiktok_read_rounded('tiktok', 'scrapecreators', 40500), 'a paid read is exact');
select ok(not tracking.tiktok_read_rounded('instagram', 'public', 40500), 'only TikTok rounds');
select is(
  (select p.views from tracking.payout_views_at(
     array[(select id from v where name = 'rounded_day30')], array[date '2026-10-30'], '2026-10-31') p),
  40523::bigint,
  'payout_views_at prefers the day''s exact read over a later rounded one'
);
select is(
  (select p.views from tracking.payout_views_at(
     array[(select id from v where name = 'rounded_alone')], array[date '2026-10-30'], '2026-10-31') p),
  40500::bigint,
  'with only a rounded read that day, it still pays'
);

-- Zeroed reads -----------------------------------------------------------------
select ok(
  exists (select 1 from tracking.snapshot_exclusions x
          join tracking.video_snapshots s on s.id = x.snapshot_id
          join v on v.id = s.video_id
          where v.name = 'zeroed' and s.views = 0),
  'a zeroed public TikTok read after 5,000 is in snapshot_exclusions'
);
select is(
  (select views from d where name = 'zeroed' and day = '2026-10-30'),
  5000::bigint,
  'video_daily keeps 5,000'
);
select ok(
  not exists (select 1 from tracking.snapshot_exclusions x
              join tracking.video_snapshots s on s.id = x.snapshot_id
              join v on v.id = s.video_id where v.name = 'zero_first'),
  'a first read of 0 is not excluded'
);

-- Removed videos ---------------------------------------------------------------
select tracking.note_not_found(id) from v where name in ('gone', 'flaky');
-- A read between the two 404s: they are not consecutive. An Instagram-only
-- read (views null) is a read too.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select ws, id, '2026-10-30T22:00Z', 'public', 800 from v where name = 'flaky';
select tracking.note_not_found(id) from v where name = 'unverified_reel';
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select ws, id, '2026-10-30T22:00Z', 'scrapecreators', null, 7100 from v where name = 'unverified_reel';
select is(
  (select not_found_count from tracking.videos where id = (select id from v where name = 'unverified_reel')),
  0::smallint,
  'an Instagram-only read resets the 404 count'
);
select is(
  (select array_agg(tracking.note_not_found(id) order by name) from v where name in ('flaky', 'gone')),
  array[false, true],
  'the second consecutive 404 marks the video removed; a read between resets the count'
);
select is(
  (select array_agg(is_removed order by external_id) from tracking.videos where id in (select id from v where name in ('flaky', 'gone'))),
  array[false, true],
  'is_removed is set on the gone video only, and its history stays'
);
select ok(
  not has_function_privilege('authenticated', 'tracking.note_not_found(uuid)', 'execute')
  and has_function_privilege('service_role', 'tracking.note_not_found(uuid)', 'execute'),
  'only the service role can mark a video not found'
);

-- The day's last run -----------------------------------------------------------
-- A paused TikTok, uploaded Sep 30: its day 30 is Oct 30.
with acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle, status)
  select ws, 'tiktok', 'ra_paused', 'paused' from v where name = 'zeroed'
  returning workspace_id, id
)
insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
select workspace_id, id, 'tiktok', x.ext, 'https://example.com/' || x.ext, x.at
from acc, (values ('paused_d30', timestamptz '2026-09-30T23:00Z'), ('paused_d29', timestamptz '2026-10-01T01:00Z')) as x(ext, at);

create temp table due as
select v2.external_id, d.paused, d.read_today, d.exact_today
from tracking.day30_reads_due((select ws from v where name = 'zeroed'), 'tiktok', '2026-10-30') d
join tracking.videos v2 on v2.id = d.video_id;

select is(
  (select array_agg(external_id order by external_id) from due),
  array['flaky', 'paused_d30', 'rounded_alone', 'rounded_day30', 'zero_first', 'zeroed'],
  'day30_reads_due names the videos whose day 30 is Oct 30, removed ones left out'
);
select is(
  (select row(paused, read_today, exact_today)::text from due where external_id = 'paused_d30'),
  '(t,f,f)',
  'a paused account''s video, unread that day'
);
select is(
  (select array_agg(row(external_id, read_today, exact_today)::text order by external_id) from due
   where external_id like 'rounded%'),
  array['(rounded_alone,t,f)', '(rounded_day30,t,t)'],
  'a video read only rounded that day has no exact read; one with an exact read does'
);
select ok(
  not has_function_privilege('authenticated', 'tracking.day30_reads_due(uuid, tracking.platform, date)', 'execute')
  and has_function_privilege('service_role', 'tracking.day30_reads_due(uuid, tracking.platform, date)', 'execute'),
  'day30_reads_due is the service role''s'
);

select * from finish();
rollback;
