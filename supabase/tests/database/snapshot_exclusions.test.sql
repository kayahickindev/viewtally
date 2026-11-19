begin;
\ir ../fixtures/seed.psql
select plan(16);

-- Video "tt": uploaded Jul 31; a window-gain import snapshot (Aug 1, 112) that gets excluded
-- and a real count (Aug 5, 900). Video "ig": an Instagram video on an unverified account with a
-- imported count (Oct 5, 700) and an Instagram-only scrapecreators read (Oct 6, 50).
create temp table v (name text primary key, id uuid, ws uuid);
with ws as (
  insert into public.workspaces (name, created_by) values ('excl', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'excl' from ws returning workspace_id, id
), vid as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select acc.workspace_id, acc.id, p::tracking.platform, n, 'https://example.com/' || n,
    case n when 'tt' then timestamptz '2026-07-31T15:00Z' else timestamptz '2026-10-04T15:00Z' end
  from acc, (values ('tt', 'tiktok'), ('ig', 'instagram'), ('ig2', 'instagram'), ('pay', 'tiktok')) as x(n, p)
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vid;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.ig
from v join (values
  ('tt', timestamptz '2026-08-01T00:00Z', 'imported', 112::bigint, null::bigint),
  ('tt', timestamptz '2026-08-05T00:00Z', 'imported', 900, null),
  ('ig', timestamptz '2026-10-05T00:00Z', 'imported', 700, null),
  ('ig', timestamptz '2026-10-06T12:00Z', 'scrapecreators', 50, 50)
) as s(name, at, src, views, ig) on s.name = v.name;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select v.ws, v.id, s.at, 'public', s.views
from v, (values (timestamptz '2026-10-03T12:00Z', 100::bigint), (timestamptz '2026-10-05T12:00Z', 999::bigint),
  (timestamptz '2026-10-08T12:00Z', 200::bigint)) s(at, views) where v.name = 'pay';

-- The basis filter still holds: the Instagram-only read does not reach video_daily.
select tracking.rollup_video_daily((select id from v where name = 'ig'), '2026-10-07');
select is((select views from tracking.video_daily where video_id = (select id from v where name = 'ig') and day = '2026-10-06'),
  700::bigint, 'basis filter: an unverified account''s Instagram-only read is ignored');

-- Before exclusion the window gain is read as a count.
select tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-08-05');
select is((select views from tracking.video_daily where video_id = (select id from v where name = 'tt') and day = '2026-08-01'),
  112::bigint, 'before exclusion: the window gain is read as a count');

insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, s.workspace_id, 'test' from tracking.video_snapshots s
where s.captured_at = '2026-08-01T00:00Z';

select is(tracking.rollup_video_daily((select id from v where name = 'tt'), '2026-08-05'), 6,
  'after exclusion: every day re-reads from the Aug 5 snapshot');
select is((select views from tracking.video_daily where video_id = (select id from v where name = 'tt') and day = '2026-08-01'),
  900::bigint, 'the excluded snapshot no longer feeds the rollup');
select is((select count(*) from tracking.video_snapshots where captured_at = '2026-08-01T00:00Z'), 1::bigint,
  'the excluded snapshot is kept');

-- Daily rows dated before the upload day are ignored by the reads.
insert into tracking.video_daily (workspace_id, video_id, day, method, views, views_gained)
select ws, id, '2026-07-29', 'interpolated', 5000, 5000 from v where name = 'tt';
select is((select count(*) from tracking.video_rows_at((select ws from v limit 1), array[(select id from v where name = 'tt')], array['2026-07-30'::date])),
  0::bigint, 'video_rows_at: nothing before the upload day');
select is((select views from tracking.daily_totals((select ws from v limit 1), array[(select id from v where name = 'tt')], '2026-07-29', '2026-07-29')),
  0::bigint, 'daily_totals: a pre-upload row counts 0');
select is((select coalesce(sum(views), 0) from tracking.org_daily where day = '2026-07-29'), 0::numeric,
  'org_daily: a pre-upload row is ignored');

-- A video whose only readings are excluded ends with null views (the withdrawal pre-check).
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select ws, id, timestamptz '2026-10-05T12:00Z', 'public', 500 from v where name = 'ig2';
select tracking.rollup_video_daily((select id from v where name = 'ig2'), '2026-10-07');
select is((select views from tracking.video_daily where video_id = (select id from v where name = 'ig2') and day = '2026-10-06'),
  500::bigint, 'a video with a counted reading carries it');
insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, s.workspace_id, 'test' from tracking.video_snapshots s where s.video_id = (select id from v where name = 'ig2');
select tracking.rollup_video_daily((select id from v where name = 'ig2'), '2026-10-07');
select is((select count(*) from tracking.video_daily where video_id = (select id from v where name = 'ig2') and views is not null), 0::bigint,
  'a video whose only readings are excluded ends with null views');

-- workspace_id comes from the snapshot, whatever the insert says.
insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, gen_random_uuid(), 'wrong ws' from tracking.video_snapshots s
where s.video_id = (select id from v where name = 'ig') and s.source = 'scrapecreators';
select is((select e.workspace_id from tracking.snapshot_exclusions e join tracking.video_snapshots s on s.id = e.snapshot_id
  where e.reason = 'wrong ws'), (select ws from v where name = 'ig'), 'the trigger sets workspace_id from the snapshot');
-- An excluded snapshot changes neither video_daily nor payout_views_at (Oct 5, 999, is bad).
select tracking.rollup_video_daily((select id from v where name = 'pay'), '2026-10-09');
select is((select views from tracking.payout_views_at(array[(select id from v where name = 'pay')], array[date '2026-10-05'], '2026-10-09')),
  999::bigint, 'before exclusion: payouts read the bad snapshot');
insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, s.workspace_id, 'test' from tracking.video_snapshots s
where s.video_id = (select id from v where name = 'pay') and s.views = 999;
select tracking.rollup_video_daily((select id from v where name = 'pay'), '2026-10-09');
select is((select views from tracking.video_daily where video_id = (select id from v where name = 'pay') and day = '2026-10-05'),
  140::bigint, 'excluded snapshot: video_daily interpolates around it');
select is((select views from tracking.payout_views_at(array[(select id from v where name = 'pay')], array[date '2026-10-05'], '2026-10-09')),
  140::bigint, 'excluded snapshot: payout_views_at interpolates around it too');

select throws_ok($$update tracking.snapshot_exclusions set reason = 'x'$$, null, null, 'exclusions are never updated');

select throws_ok($$delete from tracking.snapshot_exclusions$$, null, null, 'exclusions are never deleted');

select * from finish();
rollback;
