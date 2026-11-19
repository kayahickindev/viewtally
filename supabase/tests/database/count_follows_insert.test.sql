-- Under a collector run, a write that changes which videos are
-- tracked marks a data change at once; every other run write still defers.
-- While the run's marks are pending and the version moved during it, the
-- previous version's bodies stay servable as stale past the usual 5 minutes.
begin;
select plan(24);

create temp table w as
with ws as (
  insert into public.workspaces (name, created_by) values ('count-follows', gen_random_uuid()) returning id
)
select id as ws, 'aaaaaaaa-0000-4000-8000-000000000103'::uuid as run from ws;
grant select on w to service_role;
insert into tracking.creator_accounts (workspace_id, platform, handle)
values ((select ws from w), 'instagram', 'count_a'), ((select ws from w), 'instagram', 'count_b');
create temp table a as
select (select id from tracking.creator_accounts where handle = 'count_a' and workspace_id = (select ws from w)) as one,
       (select id from tracking.creator_accounts where handle = 'count_b' and workspace_id = (select ws from w)) as two;
grant select on a to service_role;
insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
values ((select ws from w), (select one from a), 'instagram', 'known', 'https://www.instagram.com/reel/known');

-- One test transaction marks at most once (pg_current_xact_id): each step
-- clears this transaction's mark and deferred mark first.
create function pg_temp.clear() returns void language sql as $$
  delete from tracking.data_changes where xact = pg_current_xact_id();
  delete from tracking_cache.deferred_marks where xact = pg_current_xact_id();
$$;
create function pg_temp.marked() returns boolean language sql as $$
  select exists (select 1 from tracking.data_changes where xact = pg_current_xact_id());
$$;
create function pg_temp.deferred() returns boolean language sql as $$
  select exists (select 1 from tracking_cache.deferred_marks where xact = pg_current_xact_id());
$$;

-- The collector: the service role, with its run id in the request headers.
select set_config('request.headers', json_build_object('x-tracking-run', (select run from w))::text, true);

-- A read of a known reel (saveVideos' upsert, then its snapshot): deferred.
select pg_temp.clear();
set local role service_role;
insert into tracking.videos (workspace_id, account_id, platform, external_id, url, caption)
values ((select ws from w), (select one from a), 'instagram', 'known', 'https://www.instagram.com/reel/known', 'new words')
on conflict (workspace_id, platform, external_id) do update set caption = excluded.caption;
insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select (select ws from w), id, now(), 'public', 10 from tracking.videos where external_id = 'known';
reset role;
select ok(not pg_temp.marked(), 'a run''s upsert of a known video and its read leave the version');
select ok(pg_temp.deferred(), 'and defer their mark to the run''s end');

-- The same upsert inserting a new reel: the count moves, so the version does.
select pg_temp.clear();
set local role service_role;
insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
values ((select ws from w), (select one from a), 'instagram', 'known', 'https://www.instagram.com/reel/known'),
       ((select ws from w), (select one from a), 'instagram', 'new', 'https://www.instagram.com/reel/new')
on conflict (workspace_id, platform, external_id) do update set url = excluded.url;
reset role;
select ok(pg_temp.marked(), 'a run''s upsert that inserts a video marks a data change at once');
select is((select weight from tracking.data_changes where xact = pg_current_xact_id()), 1::bigint,
  'of weight 1, so the previous version stays version - 1');

-- An update the catalog shows but that counts nothing: still deferred.
select pg_temp.clear();
set local role service_role;
update tracking.videos set caption = 'other words', is_removed = true where external_id = 'new';
reset role;
select ok(not pg_temp.marked(), 'a run''s caption or removed flag leaves the version');

-- The video moves to another account: both accounts' counts change.
select pg_temp.clear();
set local role service_role;
update tracking.videos set account_id = (select two from a) where external_id = 'new';
reset role;
select ok(pg_temp.marked(), 'a run moving a video between accounts marks at once');

select pg_temp.clear();
set local role service_role;
update tracking.videos set tracking_mode = 'single' where external_id = 'new';
reset role;
select ok(pg_temp.marked(), 'and between an account and the singles');

-- A video is never deleted (forbid_delete); the delete trigger is there for
-- a delete that guard does not see.

-- An upsert that inserts nothing and moves nothing (every row on conflict).
select pg_temp.clear();
set local role service_role;
insert into tracking.videos (workspace_id, account_id, platform, external_id, url)
values ((select ws from w), (select one from a), 'instagram', 'known', 'https://www.instagram.com/reel/known')
on conflict (workspace_id, platform, external_id) do nothing;
reset role;
select ok(not pg_temp.marked(), 'an upsert that inserts no row leaves the version');

-- Outside a run (a member, an import) every write marks at once, as before.
select set_config('request.headers', '{}', true);
select pg_temp.clear();
set local role service_role;
update tracking.videos set caption = 'a member''s words' where external_id = 'known';
reset role;
select ok(pg_temp.marked(), 'outside a run a caption still marks at once');
select ok(not pg_temp.deferred(), 'and defers nothing');

-- 2. The stale window -----------------------------------------------------------
-- Clean state: no pending run, the newest mark 10 minutes old.
delete from tracking_cache.deferred_marks;
delete from tracking.data_changes where xact = pg_current_xact_id();
create temp sequence fake_xact start 103001;
create function pg_temp.mark(p_at timestamptz) returns bigint language sql as $$
  insert into tracking.data_changes (xact, changed_at) values (nextval('fake_xact')::text::xid8, p_at);
  select tracking.data_version();
$$;
create temp table out (k text primary key, t text);
grant all on out to service_role;
update tracking.data_changes set changed_at = least(changed_at, now() - interval '1 hour');

-- Version P: the accounts body stored before the run.
select pg_temp.mark(now() - interval '1 hour');
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|accounts||', '{"n":2}');
reset role;

-- The run starts 20 minutes ago; its new reel moved the version 10 minutes ago.
insert into tracking_cache.deferred_marks (xact, run_id, first_at)
values ('103900'::xid8, (select run from w), now() - interval '20 minutes');
select pg_temp.mark(now() - interval '10 minutes');

set local role service_role;
insert into out (k, t)
select 'mid-run', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|accounts||');
reset role;
select is((select t from out where k = 'mid-run'), '{"n":2}',
  'mid-run, a version the run moved serves the previous version''s body as stale past 5 minutes');

-- The run ends 10 minutes ago, no marks pending: the usual 5 minutes again.
delete from tracking_cache.deferred_marks;
set local role service_role;
insert into out (k, t)
select 'after', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|accounts||');
reset role;
select is((select t from out where k = 'after'), 'none',
  'with no run pending, a version older than 5 minutes serves nothing stale');

-- A run pending, but the version moved before it began: nothing stale either.
insert into tracking_cache.deferred_marks (xact, run_id, first_at)
values ('103901'::xid8, (select run from w), now() - interval '2 minutes');
set local role service_role;
insert into out (k, t)
select 'before-run', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|accounts||');
reset role;
select is((select t from out where k = 'before-run'), 'none',
  'a version that moved before the run began keeps the usual 5 minutes');

-- Inside 5 minutes the previous version serves, as the lookup always does.
delete from tracking_cache.deferred_marks;
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|accounts||', '{"n":3}');
reset role;
insert into out (k, t) select 'v-young', tracking.data_version()::text;
select pg_temp.mark(now() - interval '1 minute');
set local role service_role;
insert into out (k, t)
select 'young', stale_body || '@' || stale_version
from tracking.api_cache_lookup((select ws from w), 'b|d|accounts||');
reset role;
select is((select t from out where k = 'young'), '{"n":3}@' || (select t from out where k = 'v-young'),
  'a version under 5 minutes old serves the previous version''s body');

-- Two inserts in one run: the base's bodies survive the
-- second move and are served, marked with their own version.
delete from tracking_cache.deferred_marks;
update tracking.data_changes set changed_at = least(changed_at, now() - interval '1 hour');
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|filter||', '{"n":2}');
reset role;
insert into out (k, t) select 'base', tracking.data_version()::text;
insert into tracking_cache.deferred_marks (xact, run_id, first_at)
values ('103902'::xid8, (select run from w), now() - interval '30 minutes');
select pg_temp.mark(now() - interval '20 minutes');
-- Nobody read the filter at the version between (its minutes would serve first).
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|series||', '{}');
reset role;
select pg_temp.mark(now() - interval '10 minutes');
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|other||', '{}');
insert into out (k, t)
select 'second', stale_body || '@' || stale_version
from tracking.api_cache_lookup((select ws from w), 'b|d|filter||');
reset role;
select is(tracking.run_base_version(), (select t::bigint from out where k = 'base'),
  'the run''s base is the version before its first deferred mark');
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and key = 'b|d|filter||'
             and version = (select t::bigint from out where k = 'base')), 1::bigint,
  'a put two versions on keeps the base''s body while the run is pending');
select is((select t from out where k = 'second'), '{"n":2}@' || (select t from out where k = 'base'),
  'and the lookup serves it, marked stale with the base''s own version');
select tracking.prune_api_cache();
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and key = 'b|d|filter||'
             and version = (select t::bigint from out where k = 'base')), 1::bigint,
  'the hourly prune keeps it too');

-- The run ends: the next put frees it, as it frees any older version.
delete from tracking_cache.deferred_marks;
select pg_temp.mark(now());
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|other||', '{}');
reset role;
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and key = 'b|d|filter||'
             and version = (select t::bigint from out where k = 'base')), 0::bigint,
  'after the run its base''s bodies are freed');
select is(tracking.run_base_version(), null, 'and there is no base');

-- A run pending past an hour, compacted, keeps its base; a schema
-- change during the run turns the base fallback off.
delete from tracking_cache.deferred_marks;
update tracking.data_changes set changed_at = least(changed_at, now() - interval '3 hours');
set local role service_role;
select tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|long||', '{"n":5}');
reset role;
insert into out (k, t) select 'long-base', tracking.data_version()::text;
insert into tracking_cache.deferred_marks (xact, run_id, first_at)
values ('103903'::xid8, (select run from w), now() - interval '2 hours');
select pg_temp.mark(now() - interval '100 minutes');
select pg_temp.mark(now() - interval '90 minutes');
select tracking.compact_data_changes();
select is(tracking.run_base_version(), (select t::bigint from out where k = 'long-base'),
  'compaction never folds a run''s marks into its base, nor the base past its start');
select is((select count(*) from tracking.data_changes where changed_at >= now() - interval '2 hours'), 2::bigint,
  'the run''s own marks stay unfolded while it is pending');
set local role service_role;
insert into out (k, t)
select 'long', stale_body || '@' || stale_version from tracking.api_cache_lookup((select ws from w), 'b|d|long||');
reset role;
select is((select t from out where k = 'long'), '{"n":5}@' || (select t from out where k = 'long-base'),
  'and two hours in, the base body still serves, marked with its version');

insert into tracking.data_changes (xact, changed_at, weight) values (nextval('fake_xact')::text::xid8, now() - interval '30 minutes', 2);
set local role service_role;
insert into out (k, t)
select 'schema', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|long||');
reset role;
select is((select t from out where k = 'schema'), 'none',
  'after a schema change during the run, no body from before it is served');
delete from tracking_cache.deferred_marks;

select * from finish();
rollback;
