begin;
\ir ../fixtures/seed.psql
select plan(3);

-- Last refresh is our collectors' last read. An imported reading
-- newer than our reads does not count; a video only the import read has none.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('own-reads', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle)
  select id, 'instagram', 'sierra' from ws
  returning workspace_id, id
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at)
  select workspace_id, id, 'instagram', x, 'https://www.instagram.com/reel/' || x, timestamptz '2026-08-01T15:00Z'
  from acc, (values ('read'), ('import_only')) as t(x)
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views)
select v.ws, v.id, s.at, s.src::tracking.data_source, s.views
from v join (values
  ('read', timestamptz '2026-10-29T01:02Z', 'scrapecreators', 100::bigint),
  ('read', timestamptz '2026-10-29T06:00Z', 'public', null),
  ('read', timestamptz '2026-10-30T07:00Z', 'imported', 500),
  ('import_only', timestamptz '2026-10-30T07:00Z', 'imported', 900)
) as s(name, at, src, views) on s.name = v.name;

select is(
  (tracking.video_own_reads((select ws from v limit 1)) ->> (select id::text from v where name = 'read'))::timestamptz,
  timestamptz '2026-10-29T06:00Z',
  'the last own read, even without a count, and not the newer imported reading'
);
select is(
  tracking.video_own_reads((select ws from v limit 1)) ? (select id::text from v where name = 'import_only'),
  false,
  'a video only the import read has no own read'
);
select is(
  tracking.video_own_reads(gen_random_uuid()),
  '{}'::jsonb,
  'another workspace sees nothing'
);

select * from finish();
rollback;
