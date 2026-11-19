begin;
\ir ../fixtures/seed.psql
select plan(39);

-- Catalog marks, video_catalog_since and video_reads_of. Every test
-- runs in this one transaction, so a mark's transaction id is ours: a call
-- with `since` at our id reads it, and one past our id reads nothing.
create temp table v (name text primary key, id uuid, ws uuid, acc uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('catalog-marks', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'tiktok', 'sierra' from ws
  returning workspace_id, id
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at, caption)
  select workspace_id, id, 'tiktok', x, 'https://www.tiktok.com/@sierra/video/' || x, timestamptz '2026-08-01T15:00Z', 'first'
  from acc, (values ('1'), ('2'), ('3')) as t(x)
  returning id, external_id, workspace_id, account_id
)
insert into v select external_id, id, workspace_id, account_id from vids;

create temp table other_acc as
with acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select ws, 'tiktok', 'golf' from v limit 1
  returning workspace_id, id
), vid as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
  select workspace_id, id, 'tiktok', '9', 'https://www.tiktok.com/@golf/video/9' from acc
  returning id, account_id
)
select id as video_id, account_id from vid;

create function pg_temp.ws() returns uuid language sql as $$ select ws from v limit 1 $$;
create function pg_temp.gen() returns bigint language sql as $$ select gen from tracking_cache.lens_generation $$;
-- The ids video_catalog_since answers as changed since our own transaction.
create function pg_temp.changed() returns text[] language sql as $$
  select coalesce(array_agg(r->>'id' order by r->>'id'), '{}')
  from json_array_elements(tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen(), pg_current_xact_id())->'rows') r
$$;
create function pg_temp.ids(p_names text[]) returns text[] language sql as $$
  select array_agg(id::text order by id::text) from v where name = any(p_names)
$$;

-- 1. The whole catalog --------------------------------------------------------
select is(
  (select json_array_length(tracking.video_catalog_since(pg_temp.ws(), null, null)->'rows')),
  4,
  'with no since: every video of the workspace'
);
select is(
  (select tracking.video_catalog_since(pg_temp.ws(), null, null)->>'full'),
  'true',
  'with no since: full'
);
select is(
  (select tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen() - 1, pg_current_xact_id())->>'full'),
  'true',
  'a generation that moved (a truncate, DDL on tracking): full'
);
select is(
  (select tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen(), pg_current_xact_id())->>'full'),
  'false',
  'the same generation and a since: only the marked rows'
);
select is(
  (select (tracking.video_catalog_since(pg_temp.ws(), null, null)->>'since')::xid8 <= pg_current_xact_id()),
  true,
  'since is at most a running transaction''s id, so its marks are read again'
);
-- Each row is video_catalog_page's without last_captured_at.
select is(
  (select array_agg(k order by k) from json_object_keys(
    tracking.video_catalog_since(pg_temp.ws(), null, null)->'rows'->0) k),
  (select array_agg(k order by k) from json_object_keys(
    (select row_to_json(c) from tracking.video_catalog_page(pg_temp.ws(), null, 1) c)) k
   where k <> 'last_captured_at'),
  'the rows carry video_catalog_page''s columns but last_captured_at'
);
select is(
  (select json_agg(r)::jsonb from json_array_elements(tracking.video_catalog_since(pg_temp.ws(), null, null)->'rows') r),
  (select json_agg((row_to_json(c)::jsonb - 'last_captured_at') order by c.id)::jsonb
   from tracking.video_catalog_page(pg_temp.ws(), null, null) c),
  'and the same values, in id order'
);

-- 2. What marks a video -------------------------------------------------------
delete from tracking_cache.catalog_marks;
update tracking.videos set public_miss_at = now(), crosspost_checked_at = now() where id in (select id from v);
select is(pg_temp.changed(), '{}'::text[], 'a write of columns the catalog does not show marks nothing');
select is((select count(*)::int from tracking_cache.catalog_marks), 0, 'and stores no mark');

update tracking.videos set caption = 'second' where id = (select id from v where name = '1');
select is(pg_temp.changed(), pg_temp.ids(array['1']), 'a new caption marks its video');
select is(
  (select xact from tracking_cache.catalog_marks where kind = 'video' and id = (select id from v where name = '1')),
  pg_current_xact_id(),
  'with the writer''s transaction id'
);
-- A mark older than since (an ended writer's; ids here are ours, so it is set back).
update tracking_cache.catalog_marks set xact = '2'::xid8 where id = (select id from v where name = '1');
select is(
  (select json_array_length(tracking.video_catalog_since(
     pg_temp.ws(), pg_temp.gen(), pg_snapshot_xmin(pg_current_snapshot()))->'rows')),
  0,
  'a call past the writer''s id reads none of its marks'
);

delete from tracking_cache.catalog_marks;
update tracking.videos set thumbnail_path = pg_temp.ws() || '/x.jpg' where id = (select id from v where name = '2');
select is(pg_temp.changed(), pg_temp.ids(array['2']), 'a cached thumbnail marks its video');

-- The collector saves a fresh signed cover link at every read.
delete from tracking_cache.catalog_marks;
update tracking.videos set thumbnail_source_url = 'https://p16.tiktokcdn.com/' || external_id || '.jpg?x-expires=2'
where id in (select id from v where name in ('1', '2'));
select is(
  pg_temp.changed(),
  pg_temp.ids(array['1']),
  'a new cover link marks a video without a stored copy, not one with a copy (its link is read fresh when shown)'
);
select is(
  (select json_array_length(tracking.video_catalog_since(
     pg_temp.ws(), pg_temp.gen(), (pg_snapshot_xmax(pg_current_snapshot())::text::bigint + 1000)::text::xid8)->'rows')),
  4,
  'a since past every transaction id (a restore or failover moved ids back): the whole catalog'
);
select is(
  (select tracking.video_catalog_since(
     pg_temp.ws(), pg_temp.gen(), (pg_snapshot_xmax(pg_current_snapshot())::text::bigint + 1000)::text::xid8)->>'full'),
  'true',
  'and says so'
);

delete from tracking_cache.catalog_marks;
update tracking.creator_accounts set handle = 'sam2' where id = (select acc from v limit 1);
select is(pg_temp.changed(), pg_temp.ids(array['1', '2', '3']), 'a new handle marks every video of the account');

-- A race: a handle change by T1 cannot see a video T2 adds to the
-- account before T2 commits, and the reader's since passes T2's id. The
-- account's mark is expanded when the catalog is read, so the video is read.
delete from tracking_cache.catalog_marks where kind = 'video';
insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
select ws, acc, 'tiktok', '4', 'https://www.tiktok.com/@sam2/video/4' from v limit 1;
insert into v select '4', id, workspace_id, account_id from tracking.videos where external_id = '4' and workspace_id = pg_temp.ws();
update tracking_cache.catalog_marks set xact = '1'::xid8 where kind = 'video';
select is(
  (select count(*)::int from tracking_cache.catalog_marks where kind = 'account' and xact = pg_current_xact_id()),
  1,
  'a new handle marks the account once, not each of its videos'
);
select is(
  pg_temp.changed(),
  pg_temp.ids(array['1', '2', '3', '4']),
  'and its videos are read through it, also one whose own mark is older than since'
);

delete from tracking_cache.catalog_marks;
update tracking.creator_accounts set status = 'paused' where id = (select acc from v limit 1);
select is(pg_temp.changed(), '{}'::text[], 'an account''s status (not in the video catalog) marks nothing');

delete from tracking_cache.catalog_marks;
insert into tracking.collections (workspace_id, name) values (pg_temp.ws(), 'picks');
select is(pg_temp.changed(), '{}'::text[], 'a new, empty collection marks nothing');
insert into tracking.collection_items (workspace_id, collection_id, video_id)
select pg_temp.ws(), c.id, (select id from v where name = '3') from tracking.collections c where c.name = 'picks';
select is(pg_temp.changed(), pg_temp.ids(array['3']), 'a video added to a collection is marked');

delete from tracking_cache.catalog_marks;
insert into tracking.collection_accounts (workspace_id, collection_id, account_id)
select pg_temp.ws(), c.id, (select account_id from other_acc) from tracking.collections c where c.name = 'picks';
select is(
  pg_temp.changed(),
  (select array[video_id::text] from other_acc),
  'an account added to a collection marks its videos'
);

delete from tracking_cache.catalog_marks;
update tracking.collections set deleted_at = now() where name = 'picks';
select is(
  pg_temp.changed(),
  (select array_agg(x order by x) from unnest(pg_temp.ids(array['3']) || (select video_id::text from other_acc)) x),
  'a deleted collection marks the videos it held, by item and by account'
);

-- 3. Removed ids, and the reads --------------------------------------------------
insert into tracking_cache.catalog_marks (workspace_id, kind, id, xact)
values (pg_temp.ws(), 'video', '00000000-0000-0000-0000-0000000000aa', pg_current_xact_id());
select is(
  (select tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen(), pg_current_xact_id())->'removed')::jsonb,
  '["00000000-0000-0000-0000-0000000000aa"]'::jsonb,
  'a marked id no longer in the workspace is answered as removed'
);

delete from tracking_cache.catalog_marks;
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views
from v join (values
  ('1', timestamptz '2026-10-29T06:00Z', 'public', 100::bigint),
  ('2', timestamptz '2026-10-29T06:00Z', 'public', 100::bigint),
  ('2', timestamptz '2026-10-30T07:00Z', 'imported', 500),
  ('3', timestamptz '2026-10-30T07:00Z', 'imported', 900)
) as s(name, at, src, views) on s.name = v.name;
select is(
  (select tracking.video_reads_of(pg_temp.ws(), null)::jsonb),
  jsonb_build_object(
    (select id::text from v where name = '1'), to_jsonb(timestamptz '2026-10-29T06:00Z'),
    (select id::text from v where name = '2'), jsonb_build_array(timestamptz '2026-10-29T06:00Z', timestamptz '2026-10-30T07:00Z'),
    (select id::text from v where name = '3'), jsonb_build_array(null, timestamptz '2026-10-30T07:00Z')
  ),
  'reads: the own read alone when it is the last read, else [own, any]; a video never read is left out'
);
select is(
  (select tracking.video_reads_of(pg_temp.ws(), array(select id from v where name in ('1', '4')))::jsonb),
  jsonb_build_object(
    (select id::text from v where name = '1'), to_jsonb(timestamptz '2026-10-29T06:00Z'),
    (select id::text from v where name = '4'), null
  ),
  'asked for given videos: one never read answers null, so a reader clears it'
);
select is(
  (select tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen(), pg_current_xact_id())->'reads')::jsonb,
  (select tracking.video_reads_of(pg_temp.ws(), array(select id from v where name in ('1', '2', '3')))::jsonb),
  'new snapshots mark their videos'' reads, which the delta answers'
);
select is(
  (select json_array_length(tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen(), pg_current_xact_id())->'rows')),
  0,
  'and no catalog row: a read changes no row but its last reads'
);
-- Reads kept as snapshots are written equal a search of the snapshots.
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select v.ws, v.id, timestamptz '2026-10-01T00:00Z', 'public', 1 from v where name = '2';
select is(
  (select tracking.video_reads_of(pg_temp.ws(), null)::jsonb),
  (select jsonb_object_agg(v.id, case when o.at is not distinct from a.at then to_jsonb(o.at) else jsonb_build_array(o.at, a.at) end)
   from v
   cross join lateral (select max(s.captured_at) at from tracking.video_snapshots s where s.video_id = v.id) a
   cross join lateral (select max(s.captured_at) at from tracking.video_snapshots s
                       where s.video_id = v.id and s.source in ('public', 'scrapecreators', 'ig_graph', 'tiktok_display')) o
   where a.at is not null),
  'kept reads equal the snapshots'' (an older read written later moves nothing)'
);
-- Snapshots are append-only, so a delete or an update reaches the
-- recompute paths only under session_replication_role = replica (a restore,
-- a bulk load), where the append-only guards do not fire and the marks do.
delete from tracking_cache.catalog_marks;
set local session_replication_role = replica;
delete from tracking.video_snapshots
where video_id = (select id from v where name = '2') and captured_at = timestamptz '2026-10-30T07:00Z';
update tracking.video_snapshots set captured_at = timestamptz '2026-10-31T09:00Z'
where video_id = (select id from v where name = '3');
set local session_replication_role = origin;
select is(
  (select tracking.video_reads_of(pg_temp.ws(), array(select id from v where name in ('2', '3')))::jsonb),
  jsonb_build_object(
    (select id::text from v where name = '2'), to_jsonb(timestamptz '2026-10-29T06:00Z'),
    (select id::text from v where name = '3'), jsonb_build_array(null, timestamptz '2026-10-31T09:00Z')
  ),
  'under replica, a deleted snapshot moves its video''s read back and an updated one moves it on'
);
select is(
  (select array_agg(k order by k) from json_object_keys(
     tracking.video_catalog_since(pg_temp.ws(), pg_temp.gen(), pg_current_xact_id())->'reads') k),
  pg_temp.ids(array['2', '3']),
  'and both videos are marked, so the delta answers their reads'
);
-- Shared once per data version, like the other shared reads.
select is(
  (select json_agg(t)::jsonb from json_array_elements(tracking.lens_rows_at_shared(
     pg_temp.ws(), array(select id from v order by name), array(select date '2026-10-30' from v order by name))) t),
  (select json_agg(t)::jsonb from tracking.lens_rows_at(
     pg_temp.ws(), array(select id from v order by name), array(select date '2026-10-30' from v order by name)) t),
  'lens_rows_at_shared answers lens_rows_at'
);
select is(
  (select array_agg(key order by key) from tracking_cache.responses
   where workspace_id = pg_temp.ws() and version = tracking.data_version() and key like '~lens-rows-at|%'),
  array['~lens-rows-at|' || substr(tracking.rows_at_key(
     array(select id from v order by name), array(select date '2026-10-30' from v order by name)), 10)],
  'and is stored for the data version, under its own key'
);

-- The stored whole answer for new instances.
select is(
  (tracking.video_catalog_base(pg_temp.ws())::jsonb - 'since'),
  (tracking.video_catalog_since(pg_temp.ws(), null, null)::jsonb - 'since'),
  'video_catalog_base answers the whole catalog'
);
select is(
  (select generation from tracking_cache.catalog_base where workspace_id = pg_temp.ws()),
  pg_temp.gen(),
  'and stores it with its generation'
);
update tracking_cache.lens_generation set gen = gen + 1;
select is(
  (tracking.video_catalog_base(pg_temp.ws())->>'generation')::bigint,
  pg_temp.gen(),
  'a stored answer of another generation is computed again'
);

-- 4. Who may call, and replica writes ---------------------------------------------
select is(
  has_function_privilege('authenticated', 'tracking.video_catalog_since(uuid, bigint, xid8)', 'execute')
    or has_function_privilege('anon', 'tracking.video_catalog_since(uuid, bigint, xid8)', 'execute')
    or has_function_privilege('authenticated', 'tracking.video_reads_of(uuid, uuid[])', 'execute')
    or has_function_privilege('authenticated', 'tracking.video_catalog_base(uuid)', 'execute')
    or has_function_privilege('authenticated', 'tracking.lens_rows_at_shared(uuid, uuid[], date[])', 'execute')
    or has_function_privilege('anon', 'tracking.lens_rows_at_shared(uuid, uuid[], date[])', 'execute'),
  false,
  'only the service role reads the catalog delta, the reads and the shared lens rows'
);
select is(
  (select count(*)::int from pg_trigger
   where tgname like 'catalog_mark_%' and tgenabled = 'A'
     and tgrelid in ('tracking.videos'::regclass, 'tracking.creator_accounts'::regclass,
                     'tracking.collections'::regclass, 'tracking.collection_items'::regclass,
                     'tracking.collection_accounts'::regclass, 'tracking.video_snapshots'::regclass)),
  24,
  'the marks fire on all six tables, also under session_replication_role = replica'
);

select * from finish();
rollback;
