-- A video marked removed after two 404s in a row comes back with its next
-- read that has views, and is read again at a low rate until its bonus window
-- closes, so a post that was only briefly gone still gets a payout-day read.
begin;
\ir ../fixtures/seed.psql
select plan(12);

create temp table t as
select test_fixtures.seed_workspace('aaaaaaaa-0000-0000-0000-000000000077', 'rm77') as ws;
alter table t add column grp uuid, add column acc uuid, add column back uuid, add column old uuid,
  add column recent uuid, add column kept uuid, add column imported uuid;
update t set grp = (select id from tracking.creator_groups g where g.workspace_id = t.ws),
             acc = (select id from tracking.creator_accounts a where a.workspace_id = t.ws);
update tracking.creator_groups set bonus_window_days = 30 where id = (select grp from t);

-- Uploaded 20 days ago, so its window is open for 10 more days.
with v as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select ws, acc, 'tiktok', x.ext, 'https://example.com/' || x.ext, now() - x.age
  from t, (values ('rm_back', interval '20 days'), ('rm_old', interval '45 days'),
                  ('rm_recent', interval '20 days'), ('rm_kept', interval '20 days'),
                  ('rm_imported', interval '20 days')) as x(ext, age)
  returning id, external_id
)
update t set back = (select id from v where external_id = 'rm_back'),
             old = (select id from v where external_id = 'rm_old'),
             recent = (select id from v where external_id = 'rm_recent'),
             kept = (select id from v where external_id = 'rm_kept'),
             imported = (select id from v where external_id = 'rm_imported');

select tracking.note_not_found(id) from tracking.videos
where id in (select unnest(array[back, old, recent, kept, imported]) from t);
select is(
  (select array_agg(tracking.note_not_found(id) order by external_id) from tracking.videos
   where id in (select unnest(array[back, old, recent, kept, imported]) from t)),
  array[true, true, true, true, true],
  'the second 404 in a row marks each video removed'
);
select ok(
  (select bool_and(not_found_at is not null) from tracking.videos
   where id in (select unnest(array[back, old, recent, kept]) from t)),
  'each 404 records when it was seen'
);

-- The last 404s were a day ago, except rm_recent's.
update tracking.videos set not_found_at = now() - interval '1 day'
where id in (select unnest(array[back, old, kept, imported]) from t);

select set_eq(
  $$ select video_id from tracking.removed_videos_probe_due((select ws from t), 'tiktok') $$,
  $$ select unnest(array[back, kept, imported]) from t $$,
  'a removed video is due a re-read once its last 404 is old enough and its window is open'
);
select ok(
  not exists (select 1 from tracking.removed_videos_probe_due((select ws from t), 'tiktok') d
              where d.video_id = (select recent from t)),
  'a removed video read and missed in the last 20 hours waits'
);
select ok(
  not exists (select 1 from tracking.removed_videos_probe_due((select ws from t), 'tiktok') d
              where d.video_id = (select old from t)),
  'a removed video whose window has closed is not read again'
);
update tracking.creator_groups set bonus_window_days = 60 where id = (select grp from t);
select ok(
  exists (select 1 from tracking.removed_videos_probe_due((select ws from t), 'tiktok') d
          where d.video_id = (select old from t)),
  'the window is the program''s bonus window'
);
update tracking.creator_groups set bonus_window_days = 30 where id = (select grp from t);

-- A read with views clears the mark; an imported reading does not.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select ws, back, now(), 'scrapecreators', 52000 from t;
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select ws, imported, now(), 'imported', 52000 from t;
select is(
  (select array[is_removed, not_found_count = 0] from tracking.videos where id = (select back from t)),
  array[false, true],
  'a read of ours with views clears is_removed and the 404 count'
);
select is(
  (select is_removed from tracking.videos where id = (select imported from t)),
  true,
  'an imported reading leaves the video removed'
);
select is(
  (select is_removed from tracking.videos where id = (select kept from t)),
  true,
  'a video that was not read stays removed'
);

-- Back on its payout day: the day-30 pass sees it again.
update tracking.videos set uploaded_at = now() - interval '30 days' where id = (select back from t);
select ok(
  exists (select 1 from tracking.day30_reads_due((select ws from t), 'tiktok', (now() at time zone 'utc')::date) d
          where d.video_id = (select back from t)),
  'a video that came back is in the day-30 reads again'
);

select ok(
  not has_function_privilege('authenticated', 'tracking.removed_videos_probe_due(uuid, tracking.platform)', 'execute')
  and has_function_privilege('service_role', 'tracking.removed_videos_probe_due(uuid, tracking.platform)', 'execute'),
  'only the service role lists removed videos to re-read'
);

-- Signed-in users still cannot clear the mark themselves.
select test_fixtures.login('aaaaaaaa-0000-0000-0000-000000000077');
select throws_ok(
  $$ update tracking.videos set is_removed = false where external_id = 'rm_kept' $$,
  '42501', null,
  'an owner cannot clear is_removed'
);
reset role;

select * from finish();
rollback;
