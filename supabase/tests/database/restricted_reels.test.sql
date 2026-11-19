begin;
\ir ../fixtures/seed.psql
select plan(12);

-- The collector records a restriction on the video, a read that
-- gets through clears it, members cannot set it, and a restricted video's
-- payout reading is never carried forward.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('restricted', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle, views_basis)
  select id, 'instagram', 'creator_one', 'instagram_only' from ws
  returning workspace_id, id
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select workspace_id, id, 'instagram', x.code, 'https://www.instagram.com/reel/' || x.code, timestamptz '2026-10-18T17:40:00Z'
  from acc, (values ('ReelAAA0001'), ('Open')) as x(code)
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

-- Our reads run until 10-30 18:30Z (ScrapeCreators), then nothing of ours.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
select v.ws, v.id, s.at, 'scrapecreators', s.views, s.views
from v cross join (values
  (timestamptz '2026-10-29T21:12:00Z', 8732::bigint),
  (timestamptz '2026-10-30T18:30:40Z', 8779)
) as s(at, views);

-- 1. note_restricted records why and when, and keeps the episode's first time.
select tracking.note_restricted((select id from v where name = 'ReelAAA0001'), 'age restricted', '2026-10-31T06:15:00Z');
select tracking.note_restricted((select id from v where name = 'ReelAAA0001'), 'age restricted', '2026-10-31T18:15:00Z');
select results_eq(
  $$select restricted_reason, restricted_at, restricted_checked_at from tracking.videos v join pg_temp.v t on t.id = v.id where t.name = 'ReelAAA0001'$$,
  $$values ('age restricted'::text, timestamptz '2026-10-31T06:15:00Z', timestamptz '2026-10-31T18:15:00Z')$$,
  'the restriction keeps its first refusal and its latest'
);

-- 2. Day 30 (11-17) with no reading on or after it: missing, not 10-30's read carried.
select results_eq(
  $$select views, method from tracking.payout_views_at(
      array[(select id from pg_temp.v where name = 'ReelAAA0001'), (select id from pg_temp.v where name = 'Open')],
      array[date '2026-11-17', date '2026-11-17'], date '2026-11-18') order by method$$,
  $$values (8779::bigint, 'carried'::text), (null::bigint, 'missing'::text)$$,
  'a restricted reel is missing on a day nobody read it; an open one still carries'
);

-- 3. A fallback reading on the day (a daily import) is a real read.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select ws, id, timestamptz '2026-11-17T21:47:00Z', 'imported', 9300 from v where name = 'ReelAAA0001';
select results_eq(
  $$select views, method, source::text from tracking.payout_views_at(
      array[(select id from pg_temp.v where name = 'ReelAAA0001')], array[date '2026-11-17'], date '2026-11-18')$$,
  $$values (9300::bigint, 'snapshot'::text, 'imported'::text)$$,
  'the import read on day 30 is the reading'
);

-- 4. Across the restriction's 18-day gap (10-30 to 11-17) it is not drawn: missing.
--    Between two readings at most 2 days apart it interpolates, as for any video.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select ws, id, timestamptz '2026-11-15T21:47:00Z', 'imported', 9200 from v where name = 'ReelAAA0001';
select results_eq(
  $$select views, method from tracking.payout_views_at(
      array[(select id from pg_temp.v where name = 'ReelAAA0001'), (select id from pg_temp.v where name = 'ReelAAA0001')],
      array[date '2026-11-10', date '2026-11-16'], date '2026-11-18') order by day$$,
  $$values (null::bigint, 'missing'::text), (9250::bigint, 'interpolated'::text)$$,
  'no line across the gap; interpolation between close reads stands'
);

-- 5. The day after the last reading, with nothing later: missing again.
select results_eq(
  $$select views, method from tracking.payout_views_at(
      array[(select id from pg_temp.v where name = 'ReelAAA0001')], array[date '2026-11-18'], date '2026-11-18')$$,
  $$values (null::bigint, 'missing'::text)$$,
  'no carry past the last real read'
);

-- 6-7. clear_restricted ends it, and only for videos that had one.
select is(
  tracking.clear_restricted(array[(select id from v where name = 'ReelAAA0001'), (select id from v where name = 'Open')]),
  1, 'one restriction cleared'
);
select is(
  (select restricted_at from tracking.videos where id = (select id from v where name = 'ReelAAA0001')),
  null, 'cleared'
);

-- 8. Cleared, it carries like any video.
select results_eq(
  $$select method from tracking.payout_views_at(
      array[(select id from pg_temp.v where name = 'ReelAAA0001')], array[date '2026-11-18'], date '2026-11-18')$$,
  $$values ('carried'::text)$$,
  'an open video carries'
);

-- 9-10. Only the server records or clears restrictions.
select is(
  (select has_function_privilege('authenticated', 'tracking.note_restricted(uuid, text, timestamptz)', 'execute')),
  false, 'members cannot call note_restricted'
);
select is(
  (select has_function_privilege('authenticated', 'tracking.clear_restricted(uuid[])', 'execute')),
  false, 'members cannot call clear_restricted'
);

-- 11-12. A member cannot clear a restriction or insert a video carrying one.
create temp table ids as
select
  'aaaaaaaa-0000-0000-0000-000000000107'::uuid as member,
  test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000107', 'wr') as ws;
grant select on ids to authenticated, service_role;
update tracking.videos set restricted_reason = 'age restricted', restricted_at = now()
where external_id = 'vid_wr';
select test_fixtures.login((select member from ids));
select throws_ok(
  $$ update tracking.videos set restricted_at = null, restricted_reason = null where external_id = 'vid_wr' $$,
  '42501', null, 'members cannot clear a restriction');
select throws_ok(
  $$ insert into tracking.videos (workspace_id, platform, external_id, url, restricted_reason, restricted_at)
     select ws, 'tiktok', 'member_reel', 'https://example.com/member_reel', 'made up', now() from ids $$,
  '42501', null, 'a member cannot insert a video with a restriction');

select * from finish();
rollback;
