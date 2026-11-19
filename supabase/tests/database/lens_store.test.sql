-- Each video's rebased rows are stored once and read back while
-- nothing of the video has changed; every answer equals lens_rebased's.
-- The videos of lens_basis.test.sql: juliet and india have offsets, own and new
-- have only our own reads, d30 has a day-30 reading inside its history.
begin;
select plan(31);

create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('lens-store', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'lens_store' from ws returning workspace_id, id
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
  ('juliet', '2026-10-28T20:00:00Z', 'imported', 815233, 0, 742),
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

insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, s.workspace_id, 'imported daily lens is a sum of gains that drifted more than 2% from the platform''s own count (lens drift)'
from tracking.video_snapshots s
where s.video_id = (select id from v where name = 'india') and s.captured_at::time = '23:59:59.999';

select tracking.rollup_video_daily(id, '2026-10-30') from v;

create function pg_temp.ws() returns uuid language sql as $$ select ws from v limit 1 $$;
create function pg_temp.ids() returns uuid[] language sql as $$ select array_agg(id order by name) from v $$;
create function pg_temp.id(p text) returns uuid language sql as $$ select id from v where name = p $$;
create function pg_temp.fresh() returns text[] language sql as $$
  select coalesce(array_agg(v.name order by v.name), '{}')
  from tracking.lens_fresh(pg_temp.ws(), pg_temp.ids()) f join v on v.id = f.video_id
$$;
-- Every range the API asks, as one comparable text: series and range ends.
create function pg_temp.answers() returns text language sql as $$
  select string_agg(x, E'\n' order by x) from (
    select format('totals %s %s %s', r.f, r.t, t) as x
    from (values ('2026-09-30'::date, '2026-10-30'::date), ('2026-10-24', '2026-10-30'), ('2026-10-01', '2026-10-30'),
                 ('2026-08-06', '2026-10-30'), ('2026-09-28', '2026-10-02'), ('2026-10-29', '2026-10-29'),
                 ('2026-08-01', '2026-10-30'), ('2026-10-31', '2026-11-02')) as r(f, t),
         lateral tracking.lens_daily_totals(pg_temp.ws(), pg_temp.ids(), r.f, r.t) t
    union all
    select format('rows %s', t)
    from tracking.lens_rows_at(pg_temp.ws(),
      (select array_agg(i) from unnest(pg_temp.ids()) i, generate_series(1, 6) n),
      (select array_agg((array['2026-09-27', '2026-09-30', '2026-10-01', '2026-10-28', '2026-10-30', '2026-08-04'])[n]::date)
       from unnest(pg_temp.ids()) i, generate_series(1, 6) n)) t
    union all
    select format('rebased %s', t)
    from tracking.lens_rebased_any(pg_temp.ws(),
      (select array_agg(d.video_id order by d.video_id, d.day) from tracking.video_daily d where d.video_id = any(pg_temp.ids())),
      (select array_agg(d.day order by d.video_id, d.day) from tracking.video_daily d where d.video_id = any(pg_temp.ids()))) t
  ) a
$$;
-- The same answers with every video read live (the store retired for the
-- moment by a new generation, then restored).
create function pg_temp.live() returns text language plpgsql as $$
declare a text;
begin
  update tracking_cache.lens_generation set gen = gen + 1;
  a := pg_temp.answers();
  update tracking_cache.lens_generation set gen = gen - 1;
  return a;
end $$;

select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'tracking_cache' and c.relname in ('lens_videos', 'lens_rows', 'lens_dirty', 'lens_generation')),
  4::bigint, 'the store lives outside tracking, so storing never moves the data version');

select is(pg_temp.fresh(), '{}', 'nothing is stored before a refresh');
select is((select array_agg(c.relpersistence::text order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'tracking_cache' and c.relname in ('lens_videos', 'lens_rows', 'lens_dirty')),
  array['u', 'u', 'u'], 'the store is unlogged (no WAL for its rewrites)');
create temp table before as select pg_temp.answers() as a;

select is(tracking.lens_refresh(pg_temp.ws(), pg_temp.ids()), 5, 'a refresh stores every asked video');
select is(pg_temp.fresh(), array['d30', 'india', 'juliet', 'new', 'own'], 'and every one reads from the store');
select is((select array_agg(v.name order by v.name) from tracking_cache.lens_videos lv join v on v.id = lv.video_id where lv.has_offset),
  array['d30', 'india', 'juliet'], 'with its offset');
select is((select count(*) from tracking_cache.lens_rows where day < '2026-08-06'), 0::bigint,
  'rows before Aug 6 are not stored (they read as stored in video_daily)');
select is(pg_temp.answers(), (select a from before), 'every series, range end and row reads the same from the store');
select is(tracking.lens_refresh(pg_temp.ws(), pg_temp.ids()), 0, 'a second refresh has nothing to do');

-- Each input of lens_rebased marks its video.
-- Three more imported readings move juliet's median offset.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, likes, comments)
select pg_temp.ws(), pg_temp.id('juliet'), t, 'imported', 780000, 91000, 742
from unnest(array['2026-10-28T21:00Z', '2026-10-28T21:30Z', '2026-10-28T22:00Z']::timestamptz[]) t;
select is(pg_temp.fresh(), array['d30', 'india', 'new', 'own'], 'a new snapshot marks its video');
select isnt(pg_temp.answers(), (select a from before), 'which then reads live, on its new offset');

insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select s.id, s.workspace_id, 'test' from tracking.video_snapshots s
where s.video_id = pg_temp.id('d30') and s.captured_at = '2026-10-01T23:59:59.999Z';
select is(pg_temp.fresh(), array['india', 'new', 'own'], 'an exclusion marks the video of its snapshot');

update tracking.video_daily set views = views + 1 where video_id = pg_temp.id('own') and day = '2026-10-30';
select is(pg_temp.fresh(), array['india', 'new'], 'a daily row write marks its video');

update tracking.videos set thumbnail_path = 'x/y.jpg', caption = 'c' where id = pg_temp.id('new');
select is(pg_temp.fresh(), array['india', 'new'], 'a thumbnail or caption write does not');
update tracking.videos set platform = 'instagram' where id = pg_temp.id('new');
select is(pg_temp.fresh(), array['india'], 'a platform change does');
update tracking.videos set platform = 'tiktok' where id = pg_temp.id('new');

select is(pg_temp.answers(), pg_temp.live(), 'with some videos stored and some not, every answer is the live one');

-- A refresh for another workspace never takes this workspace's marks.
select is(tracking.lens_refresh(gen_random_uuid(), pg_temp.ids()), 0, 'a refresh of another workspace stores nothing');
select is((select count(*) from tracking_cache.lens_dirty where video_id = any(pg_temp.ids())), 4::bigint,
  'and leaves every mark of this one');

select is(tracking.lens_refresh(pg_temp.ws(), pg_temp.ids()), 4, 'a refresh stores only the marked videos');
select is(pg_temp.fresh(), array['d30', 'india', 'juliet', 'new', 'own'], 'and they read from the store again');
select is((select count(*) from tracking_cache.lens_dirty where video_id = any(pg_temp.ids())), 0::bigint,
  'with no mark left');
select is(pg_temp.answers(), pg_temp.live(), 'reading the new rows');

update tracking_cache.lens_generation set gen = gen + 1;
create temp table stored as select pg_temp.answers() as a;
-- A crash empties the unlogged store: every video then reads live, the same.
create temp table keep_videos as select * from tracking_cache.lens_videos;
delete from tracking_cache.lens_videos;
select is(pg_temp.answers(), (select a from stored), 'an emptied store (after a crash) answers the same, live');
insert into tracking_cache.lens_videos select * from keep_videos;
update tracking_cache.lens_generation set gen = gen + 1;
select is(pg_temp.fresh(), '{}', 'a new generation (DDL on tracking) retires every stored video');
select is(pg_temp.answers(), (select a from stored), 'which read live, the same');
select is(tracking.lens_refresh_batch(1000) >= 5, true, 'the cron refresh stores them again');
select is(pg_temp.fresh(), array['d30', 'india', 'juliet', 'new', 'own'], 'every one');

-- Who reads the store: a member does; another member's user reads live under row security.
insert into public.workspace_members (workspace_id, user_id, role)
values (pg_temp.ws(), 'aaaaaaaa-0000-0000-0000-000000000073', 'owner') on conflict do nothing;
grant select on v to authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'aaaaaaaa-0000-0000-0000-000000000073', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000073', true);
set local role authenticated;
select is((select count(*) from tracking.lens_fresh((select ws from v limit 1), (select array_agg(id) from v))), 5::bigint,
  'a member reads the store');
reset role;
select set_config('request.jwt.claims', json_build_object('sub', 'bbbbbbbb-0000-0000-0000-000000000073', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-000000000073', true);
set local role authenticated;
select is((select count(*) from tracking.lens_fresh((select ws from v limit 1), (select array_agg(id) from v))), 0::bigint,
  'someone outside the workspace does not');
select throws_ok($$ select * from tracking_cache.lens_rows $$, '42501', null, 'nor the table itself');
reset role;

select is(
  (select tracking.lens_daily_totals_shared(pg_temp.ws(), pg_temp.ids(), '2026-09-30', '2026-10-30')::text),
  (select coalesce(json_agg(t order by t.day), '[]'::json)::text
   from tracking.lens_daily_totals(pg_temp.ws(), pg_temp.ids(), '2026-09-30', '2026-10-30') t),
  'the shared lens totals are lens_daily_totals, as JSON');

select * from finish();
rollback;
