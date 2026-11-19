begin;
\ir ../fixtures/seed.psql
select plan(18);

-- A range's ends on one basis. The imported daily lens pulls
-- (stamped D 23:59:59.999) run above its latest_views pulls by a constant per
-- video; our own reads carry the platform's count. Example series:
-- * juliet: a TikTok whose history runs 11,718 above the platform's own count.
-- * india: a TikTok whose history is excluded as lens drift, 12,767 above;
--   with it excluded, Sep 30 interpolates from an Aug 28 day-30 pull to Oct 24.
-- * own: only our own reads (no offset): unchanged.
-- * new: uploaded inside the range: no start row.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('lens-basis', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'lens_basis' from ws returning workspace_id, id
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select acc.workspace_id, acc.id, 'tiktok', x.ext, 'https://example.com/' || x.ext, x.up
  from acc, (values
    ('juliet', timestamptz '2026-06-21T15:00Z'), ('india', timestamptz '2026-07-29T02:12Z'),
    ('own', timestamptz '2026-09-01T10:00Z'), ('new', timestamptz '2026-10-10T10:00Z'),
    ('d30', timestamptz '2026-08-31T10:00Z')
  ) as x(ext, up)
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, likes, comments)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.likes, s.comments
from v join (values
  ('juliet', timestamptz '2026-09-29T23:59:59.999Z', 'imported', 812000::bigint, 91000::bigint, 700::bigint),
  ('juliet', '2026-09-30T23:59:59.999Z', 'imported', 812400, 91040, 701),
  ('juliet', '2026-10-28T16:56:00Z', 'imported', 815233, 91692, 742),
  -- Two later latest_views reads that lost their likes (0): missing values, not counts.
  ('juliet', '2026-10-28T20:00:00Z', 'imported', 815233, 0, 742),
  ('juliet', '2026-10-28T21:00:00Z', 'imported', 815233, 0, 742),
  ('juliet', '2026-10-28T23:59:59.999Z', 'imported', 826951, 92815, 751),
  ('juliet', '2026-10-29T01:41:00Z', 'scrapecreators', 815871, 91739, 743),
  ('india', '2026-08-28T00:00:00Z', 'imported', 33412, 3978, 20),
  ('india', '2026-09-30T23:59:59.999Z', 'imported', 36705, 4460, 20),
  ('india', '2026-10-24T18:38:00Z', 'imported', 24061, 3152, 20),
  ('india', '2026-10-28T16:56:00Z', 'imported', 24072, 3152, 20),
  ('india', '2026-10-28T23:59:59.999Z', 'imported', 36839, 4460, 20),
  ('india', '2026-10-29T01:43:00Z', 'public', 24100, 3152, 20),
  ('own', '2026-09-20T12:00:00Z', 'public', 5000, 50, 5),
  ('own', '2026-10-29T12:00:00Z', 'public', 7000, 70, 7),
  -- d30: history 5,000 above the platform; on its day 30 (Sep 30) the import's
  -- row is its day-30 reading, the platform's count, at 00:00 and 23:59 alike.
  ('d30', '2026-09-28T23:59:59.999Z', 'imported', 15000, 100, 1),
  ('d30', '2026-09-29T23:59:59.999Z', 'imported', 15100, 101, 1),
  ('d30', '2026-09-30T00:00:00Z', 'imported', 10150, 101, 1),
  ('d30', '2026-09-30T23:59:59.999Z', 'imported', 10150, 101, 1),
  ('d30', '2026-10-01T23:59:59.999Z', 'imported', 15200, 102, 1),
  ('d30', '2026-10-28T16:00:00Z', 'imported', 10900, 110, 1),
  ('d30', '2026-10-28T23:59:59.999Z', 'imported', 15900, 110, 1),
  ('d30', '2026-10-29T12:00:00Z', 'public', 10950, 111, 1),
  ('new', '2026-10-12T12:00:00Z', 'public', 300, 3, 0),
  ('new', '2026-10-29T12:00:00Z', 'public', 900, 9, 1)
) as s(name, at, src, views, likes, comments) on s.name = v.name;

-- india's history reads are excluded as lens drift: more than 2% from the platform's own count.
insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, s.workspace_id, 'imported daily lens is a sum of gains that drifted more than 2% from the platform''s own count (lens drift)'
from tracking.video_snapshots s
where s.video_id = (select id from v where name = 'india') and s.captured_at::time = '23:59:59.999';

select tracking.rollup_video_daily(id, '2026-10-30') from v;

create temp table ends as
select r.video_id, r.at_day, r.views, r.likes
from tracking.lens_rows_at(
  (select ws from v limit 1),
  (select array_agg(id order by name) || array_agg(id order by name) from v),
  (select array_agg('2026-09-30'::date) || array_agg('2026-10-30'::date) from v)
) r;
create temp table raw_ends as
select r.video_id, r.at_day, r.views
from tracking.video_rows_at(
  (select ws from v limit 1),
  (select array_agg(id order by name) || array_agg(id order by name) from v),
  (select array_agg('2026-09-30'::date) || array_agg('2026-10-30'::date) from v)
) r;

create function pg_temp.gain(p_name text, p_table text default 'ends', p_metric text default 'views')
returns bigint language plpgsql as $$
declare g bigint;
begin
  execute format(
    'select coalesce(sum(case when at_day = ''2026-10-30'' then %1$I else -%1$I end), 0) from %2$I where video_id = $1',
    p_metric, p_table)
  into g using (select id from v where name = p_name);
  return g;
end $$;

-- The bug, kept visible: the raw rows mix the two bases.
select is(pg_temp.gain('juliet', 'raw_ends'), 815871 - 812400::bigint,
  'raw rows: a history start against our own end under-reads (3,471 for 15,189 gained)');
select ok(pg_temp.gain('india', 'raw_ends') < 0,
  'raw rows: an excluded history start interpolates and the gain goes negative');

select is((select views from tracking.lens_offsets((select ws from v limit 1), (select array_agg(id) from v))
           where video_id = (select id from v where name = 'juliet')), 11718::bigint,
  'offset: history minus the platform''s own count, the median over the days with both');
select is((select likes from tracking.lens_offsets((select ws from v limit 1), (select array_agg(id) from v))
           where video_id = (select id from v where name = 'juliet')), (92815 - 91692)::bigint,
  'offset: a latest_views read of 0 against a history count is left out of the median');
select is((select count(*) from tracking.lens_offsets((select ws from v limit 1), (select array_agg(id) from v))
           where video_id in (select id from v where name in ('own', 'new'))), 0::bigint,
  'no offset without a day that has both');

select is(pg_temp.gain('juliet'), 815871 - (812400 - 11718)::bigint,
  'a history start is moved onto the platform''s basis: the gain is the imported history gain');
select is(pg_temp.gain('juliet', 'ends', 'likes'), 91739 - (91040 - (92815 - 91692))::bigint,
  'likes take their own offset, without the day whose latest_views read lost its likes');
select is(pg_temp.gain('india'), 24100 - (36705 - 12767)::bigint,
  'a lens-drift-excluded history read still sets the start, less its offset');
select ok(pg_temp.gain('india') >= 0, 'india''s gain is no longer negative');
select is(pg_temp.gain('own'), pg_temp.gain('own', 'raw_ends'),
  'a video with only our own reads reads as video_rows_at');
select is((select count(*) from ends where video_id = (select id from v where name = 'new') and at_day = '2026-09-30'),
  0::bigint, 'a video uploaded inside the range has no start row');
select is(pg_temp.gain('new'), 900::bigint, 'its range value is its count at the end');

-- A history row inside the range is moved too (the Oct 28 row of juliet reads 826,951 raw).
select is((select views from tracking.lens_rows_at((select ws from v limit 1),
            array[(select id from v where name = 'juliet')], array['2026-10-28'::date])),
  826951 - 11718::bigint, 'a history row inside the range reads on the platform''s basis');

-- Totals: equal the rows' sums and never drop at the junction (Oct 28 history, Oct 29 ours).
create temp table t as
select * from tracking.lens_daily_totals((select ws from v limit 1), (select array_agg(id) from v), '2026-09-30', '2026-10-30');
select is((select views from t where day = '2026-10-30'),
  (select sum(views) from ends where at_day = '2026-10-30')::bigint, 'totals at the end equal the rows'' sum');
select is((select views from t where day = '2026-09-30'),
  (select sum(views) from ends where at_day = '2026-09-30')::bigint, 'totals at the start equal the rows'' sum');
select ok((select bool_and(b.views >= a.views) from t a join t b on b.day = a.day + 1),
  'the rebased series never falls from one day to the next');

select is((select array_agg(views order by day) from tracking.lens_rebased((select ws from v limit 1),
            array_fill((select id from v where name = 'd30'), array[4]),
            array['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01']::date[])),
  array[10000, 10100, 10150, 10200]::bigint[],
  'a day-30 reading inside the history follows the history: no fall into it, no fall out of it');

select ok(
  has_function_privilege('authenticated', 'tracking.lens_rows_at(uuid, uuid[], date[])', 'execute')
  and has_function_privilege('authenticated', 'tracking.lens_daily_totals(uuid, uuid[], date, date)', 'execute')
  and not has_function_privilege('anon', 'tracking.lens_rows_at(uuid, uuid[], date[])', 'execute'),
  'members read the lens functions; anon does not'
);

select * from finish();
rollback;
