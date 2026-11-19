begin;
\ir ../fixtures/seed.psql
select plan(7);

-- Which of a video's reads may pay has one home, tracking.payout_reads, which
-- payout_views_at calls. Each read below sits alone on its UTC day, so
-- payout_views_at takes it as that day's 'snapshot' exactly when the rule
-- lets it pay.
create temp table v (name text primary key, id uuid, ws uuid);

with ws as (
  insert into public.workspaces (name, created_by) values ('payout reads', gen_random_uuid()) returning id
), acc as (
  insert into tracking.creator_accounts (workspace_id, platform, handle, views_basis)
  select id, p::tracking.platform, h, b from ws,
    (values ('instagram', 'unver', 'unverified'), ('instagram', 'comb', 'combined'),
            ('instagram', 'igonly', 'instagram_only'), ('tiktok', 'tt', 'unverified')) as x(p, h, b)
  returning workspace_id, id, handle, platform
), vids as (
  insert into tracking.videos (workspace_id, account_id, platform, external_id, url, uploaded_at,
                               crosspost_external_id, crosspost_checked_at)
  select a.workspace_id, a.id, a.platform, x.name, 'https://example.com/' || x.name, timestamptz '2026-10-01T15:00Z',
         x.xid, x.xchecked
  from acc a join (values
    ('unver', 'u1', null, null::timestamptz),
    ('comb', 'unsettled', null, null),
    ('comb', 'paired', '9001', null),
    ('comb', 'settled', null, timestamptz '2026-10-02T00:00Z'),
    ('igonly', 'igonly', null, null),
    ('tt', 'tt', null, null),
    ('unver', 'restricted', null, null)
  ) as x(handle, name, xid, xchecked) on x.handle = a.handle
  returning id, external_id, workspace_id
)
insert into v select external_id, id, workspace_id from vids;

-- A video with no account reads as unverified.
insert into tracking.videos (workspace_id, platform, external_id, url, uploaded_at)
select ws, 'instagram', 'noacct', 'https://example.com/noacct', timestamptz '2026-10-01T15:00Z'
from v limit 1;
insert into v select 'noacct', id, workspace_id from tracking.videos where external_id = 'noacct';

create temp table r (label text primary key, id bigint);
with ins as (
  insert into tracking.video_snapshots (workspace_id, video_id, captured_at, source, views, views_ig_only)
  select v.ws, v.id, s.at, s.src::tracking.data_source, s.views, s.ig
  from v join (values
    ('u1 sc', 'u1', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 1000::bigint, 900::bigint),
    ('u1 public', 'u1', timestamptz '2026-10-04T12:00Z', 'public', 1100, null),
    ('u1 graph', 'u1', timestamptz '2026-10-05T12:00Z', 'ig_graph', 1200, null),
    ('unsettled sc', 'unsettled', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 2000, 2000),
    ('paired sc ig-only', 'paired', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 3000, 3000),
    ('paired sc whole', 'paired', timestamptz '2026-10-04T12:00Z', 'scrapecreators', 3500, 3100),
    ('paired sc no ig', 'paired', timestamptz '2026-10-05T12:00Z', 'scrapecreators', 3600, null),
    ('settled sc', 'settled', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 4000, 4000),
    ('igonly sc', 'igonly', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 5000, 5000),
    ('tt sc', 'tt', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 6000, null),
    ('tt public excluded', 'tt', timestamptz '2026-10-04T12:00Z', 'public', 9, null),
    ('tt public null', 'tt', timestamptz '2026-10-05T12:00Z', 'public', null, null),
    ('noacct sc', 'noacct', timestamptz '2026-10-03T12:00Z', 'scrapecreators', 7000, 7000),
    ('noacct public', 'noacct', timestamptz '2026-10-04T12:00Z', 'public', 7100, null),
    ('restricted public', 'restricted', timestamptz '2026-10-03T12:00Z', 'public', 8000, null),
    ('restricted import', 'restricted', timestamptz '2026-10-04T12:00Z', 'imported', 8500, null)
  ) as s(label, name, at, src, views, ig) on s.name = v.name
  returning id, video_id, captured_at
)
insert into r
select s.label, ins.id
from ins join v on v.id = ins.video_id
join (values
    ('u1 sc', 'u1', timestamptz '2026-10-03T12:00Z'), ('u1 public', 'u1', timestamptz '2026-10-04T12:00Z'),
    ('u1 graph', 'u1', timestamptz '2026-10-05T12:00Z'), ('unsettled sc', 'unsettled', timestamptz '2026-10-03T12:00Z'),
    ('paired sc ig-only', 'paired', timestamptz '2026-10-03T12:00Z'), ('paired sc whole', 'paired', timestamptz '2026-10-04T12:00Z'),
    ('paired sc no ig', 'paired', timestamptz '2026-10-05T12:00Z'), ('settled sc', 'settled', timestamptz '2026-10-03T12:00Z'),
    ('igonly sc', 'igonly', timestamptz '2026-10-03T12:00Z'), ('tt sc', 'tt', timestamptz '2026-10-03T12:00Z'),
    ('tt public excluded', 'tt', timestamptz '2026-10-04T12:00Z'), ('tt public null', 'tt', timestamptz '2026-10-05T12:00Z'),
    ('noacct sc', 'noacct', timestamptz '2026-10-03T12:00Z'), ('noacct public', 'noacct', timestamptz '2026-10-04T12:00Z'),
    ('restricted public', 'restricted', timestamptz '2026-10-03T12:00Z'), ('restricted import', 'restricted', timestamptz '2026-10-04T12:00Z')
  ) as s(label, name, at) on s.name = v.name and s.at = ins.captured_at;

insert into tracking.snapshot_exclusions (snapshot_id, workspace_id, reason)
select r.id, (select ws from v limit 1), 'test: a bad read' from r where label = 'tt public excluded';

select has_function('tracking', 'payout_reads',
  array['uuid', 'boolean', 'text', 'text', 'timestamp with time zone', 'boolean', 'timestamp with time zone', 'bigint[]'],
  'payout_reads is the one home of the rule');
-- What payout_views_at takes for each read's own day.
create temp table pays as
select r.label, coalesce(p.method = 'snapshot' and p.captured_at = s.captured_at, false) as pays
from pg_temp.r
join tracking.video_snapshots s on s.id = r.id
cross join lateral tracking.payout_views_at(array[s.video_id], array[(s.captured_at at time zone 'utc')::date], date '2026-10-31') p
where s.source <> 'imported';

-- 1. The rule, read by read.
select results_eq(
  $$select label, pays from pg_temp.pays order by label$$,
  $$values ('noacct public', true), ('noacct sc', false),
           ('paired sc ig-only', false), ('paired sc no ig', false), ('paired sc whole', true),
           ('restricted public', true),
           ('settled sc', true), ('igonly sc', true),
           ('tt public excluded', false), ('tt public null', false), ('tt sc', true),
           ('u1 graph', true), ('u1 public', true), ('u1 sc', false),
           ('unsettled sc', false)
    order by 1$$,
  'payout_views_at pays exactly the reads the rule allows'
);

-- 2. An imported reading pays on its own day like any accepted read.
select results_eq(
  $$select views, method from tracking.payout_views_at(array[(select id from pg_temp.v where name = 'restricted')],
      array[date '2026-10-04'], date '2026-10-31')$$,
  $$values (8500::bigint, 'snapshot'::text)$$,
  'an imported reading pays on its day'
);

-- 3. payout_read_context reads the account's basis and the video's pairing.
select results_eq(
  $$select c.is_ig, c.basis, c.xid, c.restricted, c.prefer_import
    from tracking.payout_read_context((select id from pg_temp.v where name = 'paired')) c$$,
  $$values (true, 'combined'::text, '9001'::text, false, false)$$,
  'payout_read_context answers the basis and pairing'
);
select results_eq(
  $$select c.basis from tracking.payout_read_context((select id from pg_temp.v where name = 'noacct')) c$$,
  $$values ('unverified'::text)$$,
  'a video with no account reads as unverified'
);

-- 4. A pending run's writes pay nowhere yet: payout_views_at reads as of the
--    data version. Every read above is this transaction's, so marking it
--    pending holds all of them back.
delete from tracking.data_changes where xact = pg_current_xact_id();
delete from tracking_cache.deferred_marks where xact = pg_current_xact_id();
insert into tracking_cache.deferred_marks (xact, run_id) values (pg_current_xact_id(), gen_random_uuid());
select results_eq(
  $$select views, method from tracking.payout_views_at(array[(select id from pg_temp.v where name = 'u1')],
      array[date '2026-10-04'], date '2026-10-31')$$,
  $$values (null::bigint, 'missing'::text)$$,
  'payouts hold a pending run''s reads back'
);

-- 5. Members cannot call the rule directly; the service role can.
select ok(
  not has_function_privilege('anon', 'tracking.payout_reads(uuid, boolean, text, text, timestamptz, boolean, timestamptz, bigint[])', 'execute')
  and has_function_privilege('service_role', 'tracking.payout_reads(uuid, boolean, text, text, timestamptz, boolean, timestamptz, bigint[])', 'execute'),
  'payout_reads is not open to anon'
);

select * from finish();
rollback;
