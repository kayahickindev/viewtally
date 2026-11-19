-- The response cache keeps the previous data version's bodies, and
-- api_cache_lookup answers one while the current version has none, never an
-- older one.
begin;
select plan(27);

create temp table w as
with ws as (
  insert into public.workspaces (name, created_by) values ('swr', gen_random_uuid()) returning id
)
select id as ws from ws;
grant select on w to service_role;
create temp table out (k text primary key, b boolean, v bigint, t text);
grant all on out to service_role;

-- A version's marks. In one test transaction pg_current_xact_id() marks once,
-- so each move inserts a mark of its own (weight 1, as every writer's is).
create temp sequence fake_xact start 89001;
create function pg_temp.move() returns bigint language sql as $$
  insert into tracking.data_changes (xact) values (nextval('fake_xact')::text::xid8);
  select tracking.data_version();
$$;

select pg_temp.move();
insert into out (k, v) select 'v1', tracking.data_version();

-- Version 1: the Overview's summary and a claim are stored, plus a shared read.
set local role service_role;
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|overview/summary||x=1', '{"v":1}'),
  'a body is stored at the version');
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|~page|overview|x=1', '1|nonce'),
  'and a page group''s claim');
reset role;
select tracking.shared_read_store((select ws from w), tracking.data_version(), '~catalog|x', 'big');

-- A run ends: the version moves once.
select pg_temp.move();
select is(tracking.data_version(), (select v from out where k = 'v1') + 1, 'every mark weighs 1: the previous version is version - 1');

set local role service_role;
insert into out (k, v, t)
select 'stale', stale_version, stale_body from tracking.api_cache_lookup((select ws from w), 'b|d|overview/summary||x=1');
insert into out (k, t) select 'fresh-body', body from tracking.api_cache_lookup((select ws from w), 'b|d|overview/summary||x=1');
insert into out (k, t)
select 'claim', coalesce(body, '') || '/' || coalesce(stale_body, '')
from tracking.api_cache_lookup((select ws from w), 'b|d|~page|overview|x=1');
insert into out (k, t) select 'old-get', body from tracking.api_cache_get((select ws from w), 'b|d|overview/summary||x=1');
insert into out (k, t)
select 'other', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|overview/series||x=1');
reset role;
select is((select t from out where k = 'fresh-body'), null, 'the new version has no body yet');
select is((select t from out where k = 'stale'), '{"v":1}', 'so the lookup answers the previous version''s');
select is((select v from out where k = 'stale'), (select v from out where k = 'v1'), 'naming that version');
select is((select t from out where k = 'old-get'), null,
  'api_cache_get never answers it as fresh');
select is((select t from out where k = 'claim'), '/', 'a page group''s claim is never answered from another version');
select is((select t from out where k = 'other'), 'none', 'a key the previous version never stored has no stale body');

-- The new version's first put keeps the previous version's bodies, frees its shared reads.
set local role service_role;
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|overview/virality||x=1', '{"v":2}'),
  'a body at the new version');
reset role;
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and version = (select v from out where k = 'v1')
             and key = 'b|d|overview/summary||x=1'), 1::bigint,
  'the previous version''s body stays');
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and version = (select v from out where k = 'v1')
             and key like '~%'), 0::bigint,
  'its shared reads are freed');

-- Once the new version has its own body, that is the answer.
set local role service_role;
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|overview/summary||x=1', '{"v":2}'),
  'the revalidated body is stored');
insert into out (k, t)
select 'revalidated', body || '/' || coalesce(stale_body, '') from tracking.api_cache_lookup((select ws from w), 'b|d|overview/summary||x=1');
reset role;
select is((select t from out where k = 'revalidated'), '{"v":2}/', 'and answered as the version''s own, with no stale body');

-- Two more moves: version 1 is two versions old and is never answered.
select pg_temp.move();
set local role service_role;
insert into out (k, t)
select 'one-back', stale_body from tracking.api_cache_lookup((select ws from w), 'b|d|overview/summary||x=1');
reset role;
select is((select t from out where k = 'one-back'), '{"v":2}', 'one version back is answered');
select pg_temp.move();
-- A key only version 1 stored (its row kept here because nothing put since).
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), (select v from out where k = 'v1'), 'b|d|only-v1', 'ancient');
set local role service_role;
insert into out (k, t)
select 'two-back', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|overview/summary||x=1');
insert into out (k, t)
select 'ancient', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|only-v1');
select ok(tracking.api_cache_put((select ws from w), tracking.data_version(), 'b|d|x', '{}'), 'a put at the newest version');
reset role;
select is((select t from out where k = 'two-back'), 'none', 'two versions back is never answered');
select is((select t from out where k = 'ancient'), 'none', 'nor anything older');
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and version < tracking.data_version() - 1), 0::bigint,
  'and a put frees everything older than the previous version');

-- Run minutes: after a run, the newest minute's body of the run that ended.
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version(), tracking.run_cache_prefix(now() - interval '1 minute') || 'b|d|mid-only', 'older-minute'),
       ((select ws from w), tracking.data_version(), tracking.run_cache_prefix(now()) || 'b|d|mid-only', 'newest-minute');
select pg_temp.move();
set local role service_role;
insert into out (k, t)
select 'minute', stale_body from tracking.api_cache_lookup((select ws from w), 'b|d|mid-only');
reset role;
select is((select t from out where k = 'minute'), 'newest-minute',
  'a key first computed mid-run answers the run''s newest minute');

-- The hourly prune keeps the same rule.
select pg_temp.move();
select tracking.prune_api_cache();
select is((select count(*) from tracking_cache.responses
           where workspace_id = (select ws from w) and version < tracking.data_version() - 1), 0::bigint,
  'the prune frees versions before the previous one');

-- Stale only while the version is young: one whose newest mark is 5 minutes old
-- (its bodies could not be stored) is computed in the foreground again.
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version() - 1, 'b|d|young', 'prev');
set local role service_role;
insert into out (k, t) select 'young', stale_body from tracking.api_cache_lookup((select ws from w), 'b|d|young');
reset role;
select is((select t from out where k = 'young'), 'prev', 'a young version answers the previous one''s body');
update tracking.data_changes set changed_at = now() - interval '6 minutes';
set local role service_role;
insert into out (k, t)
select 'old', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|young');
reset role;
select is((select t from out where k = 'old'), 'none', 'a version 6 minutes old answers nothing stale');
update tracking.data_changes set changed_at = now();

-- A schema change marks weight 2: the body the old SQL computed is never served under the new.
insert into out (k, v) select 'before-ddl', tracking.data_version();
insert into tracking_cache.responses (workspace_id, version, key, body)
values ((select ws from w), tracking.data_version(), 'b|d|old-sql', 'old-sql-body');
create function tracking.zz_089_probe() returns int language sql as 'select 1';
select is(tracking.data_version(), (select v from out where k = 'before-ddl') + 2,
  'a schema change moves the version by 2');
set local role service_role;
insert into out (k, t)
select 'ddl', coalesce(stale_body, 'none') from tracking.api_cache_lookup((select ws from w), 'b|d|old-sql');
reset role;
select is((select t from out where k = 'ddl'), 'none', 'so nothing is stale across it');

-- Grants: only the service role reads the cache.
select ok(has_function_privilege('service_role', 'tracking.api_cache_lookup(uuid, text)', 'execute'),
  'the API (service role) may look up');
select ok(not has_function_privilege('authenticated', 'tracking.api_cache_lookup(uuid, text)', 'execute')
          and not has_function_privilege('anon', 'tracking.api_cache_lookup(uuid, text)', 'execute'),
  'members and anon may not');

select * from finish();
rollback;
