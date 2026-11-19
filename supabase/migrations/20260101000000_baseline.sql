-- Baseline schema for the short-form video tracker.
--
-- One migration creates everything the tracker needs on an empty Supabase
-- project:
--
--   public          workspaces, workspace_members (owner, member, viewer) and
--                   the membership checks every row-level security policy uses.
--   tracking        creators, creator groups, creator accounts, videos, their
--                   append-only snapshots, the daily rollup (video_daily),
--                   collections, payouts, sync runs and snapshot exclusions,
--                   plus the read functions the API calls.
--   tracking_cache  derived state the database keeps for fast reads: the API
--                   response cache, the shared cache, the lens store, run
--                   marks and catalog marks. All of it can be rebuilt.
--   storage         the private video-thumbnails bucket.
--   cron            four in-database maintenance jobs (end of this file).
--
-- Rules the schema enforces: row-level security on every table (a member
-- sees only their workspace; viewers read, owners and members write where a
-- policy allows it, and only owners change the creator roster and which
-- creator an account pays), child rows share their parent's workspace, history is
-- never deleted (delete and truncate triggers on creators, accounts, videos,
-- snapshots, payouts and runs), and snapshots are append-only. Collector-only
-- columns can be written by the service role alone.
--
-- Apply with `supabase db push` on a new project. Generated from a working
-- database with `supabase db dump`, then annotated; edit with care.

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

-- Extensions. pg_cron runs the four maintenance jobs at the end of this file.
CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";

-- Schemas. tracking holds the tracker's data; tracking_cache holds derived
-- state (API response cache, lens store, run marks) that can be rebuilt.
CREATE SCHEMA IF NOT EXISTS "tracking";

CREATE SCHEMA IF NOT EXISTS "tracking_cache";

-- Types
CREATE TYPE "public"."workspace_role" AS ENUM (
    'owner',
    'member',
    'viewer'
);

CREATE TYPE "tracking"."data_source" AS ENUM (
    'public',
    'scrapecreators',
    'ig_graph',
    'tiktok_display',
    'imported'
);

CREATE TYPE "tracking"."platform" AS ENUM (
    'tiktok',
    'instagram',
    'youtube',
    'facebook'
);

-- Functions and procedures
CREATE OR REPLACE FUNCTION "public"."create_workspace_with_owner"("p_workspace_name" "text", "p_load_demo_data" boolean DEFAULT true) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_workspace_id uuid;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_workspace_name IS NULL OR length(trim(p_workspace_name)) = 0 THEN
    RAISE EXCEPTION 'Workspace name is required';
  END IF;

  INSERT INTO public.workspaces (name, created_by) VALUES (trim(p_workspace_name), v_user_id)
  RETURNING id INTO v_workspace_id;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  SELECT v_workspace_id, v_user_id, 'owner'::workspace_role
  WHERE NOT EXISTS (SELECT 1 FROM public.workspace_members WHERE workspace_id = v_workspace_id AND user_id = v_user_id);

  -- p_load_demo_data is accepted for older callers and ignored.

  RETURN v_workspace_id;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."guard_server_managed_columns"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  col text;
  new_row jsonb := to_jsonb(NEW);
  old_row jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF TG_OP = 'INSERT' THEN
      IF coalesce(new_row -> col, 'null'::jsonb) <> 'null'::jsonb THEN
        RAISE EXCEPTION '%.% is managed by the server', TG_TABLE_NAME, col USING ERRCODE = '42501';
      END IF;
    ELSIF (new_row -> col) IS DISTINCT FROM (old_row -> col) THEN
      RAISE EXCEPTION '%.% is managed by the server', TG_TABLE_NAME, col USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."is_workspace_member"("_workspace_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists(
    select 1 from public.workspace_members
    where workspace_id = _workspace_id and user_id = auth.uid()
  )
$$;

CREATE OR REPLACE FUNCTION "public"."is_workspace_owner"("_workspace_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists(
    select 1 from public.workspace_members
    where workspace_id = _workspace_id and user_id = auth.uid() and role = 'owner'
  )
$$;

CREATE OR REPLACE FUNCTION "public"."is_workspace_writer"("_workspace_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists(
    select 1 from public.workspace_members
    where workspace_id = _workspace_id and user_id = auth.uid() and role in ('owner', 'member')
  )
$$;

CREATE OR REPLACE FUNCTION "public"."workspace_members_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'UPDATE' and (new.workspace_id <> old.workspace_id or new.user_id <> old.user_id) then
    raise exception 'only a member''s role can change' using errcode = '42501';
  end if;
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    -- No row means the workspace itself is being deleted (cascade): allowed.
    perform 1 from public.workspaces w where w.id = old.workspace_id for update;
    if found and not exists (
         select 1 from public.workspace_members m
         where m.workspace_id = old.workspace_id and m.role = 'owner' and m.user_id <> old.user_id
       ) then
      raise exception 'a workspace needs at least one owner' using errcode = '23514';
    end if;
  end if;
  return case tg_op when 'DELETE' then old else new end;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."workspaces_add_owner_member"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  insert into public.workspace_members (workspace_id, user_id, role)
  values (new.id, new.created_by, 'owner')
  on conflict (workspace_id, user_id) do update set role = excluded.role;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."workspaces_check_timezone"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_catalog'
    AS $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'unknown timezone: %', new.timezone using errcode = '22023';
  end if;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."workspaces_set_created_by"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.created_by is null then
    new.created_by := auth.uid();
  end if;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "tracking"."account_catalog"("p_workspace_id" "uuid", "p_from" "date" DEFAULT NULL::"date", "p_to" "date" DEFAULT NULL::"date") RETURNS TABLE("id" "uuid", "platform" "tracking"."platform", "handle" "text", "status" "text", "followers" bigint, "following" bigint, "post_count" bigint, "last_captured_at" timestamp with time zone, "followers_from" bigint, "followers_to" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select
    a.id, a.platform, a.handle, a.status,
    last.followers, last.following, last.post_count, last.captured_at,
    (select s.followers from tracking.account_snapshots s
      where s.account_id = a.id and p_from is not null
        and s.captured_at < p_from::timestamp at time zone 'utc'
      order by s.captured_at desc limit 1),
    (select s.followers from tracking.account_snapshots s
      where s.account_id = a.id and p_to is not null
        and s.captured_at < (p_to + 1)::timestamp at time zone 'utc'
      order by s.captured_at desc limit 1)
  from tracking.creator_accounts a
  left join lateral (
    select s.followers, s.following, s.post_count, s.captured_at
    from tracking.account_snapshots s
    where s.account_id = a.id
    order by s.captured_at desc
    limit 1
  ) last on true
  where a.workspace_id = p_workspace_id
  order by a.id
$$;

CREATE OR REPLACE FUNCTION "tracking"."api_cache_get"("p_workspace_id" "uuid", "p_key" "text") RETURNS TABLE("version" bigint, "body" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint := tracking.data_version();
  v_body text;
begin
  if not tracking.run_marks_pending() then
    select r.body into v_body from tracking_cache.responses r
    where r.workspace_id = p_workspace_id and r.version = v_version and r.key = p_key;
  else
    -- The version's own body (stored before the run: still exactly the
    -- version's), else this minute's, else the last minute's. A page
    -- group's claim or done marker (|~page|) is only ever the minutes': a
    -- holder or done marker from before the run is not this run's group.
    select r.body into v_body from tracking_cache.responses r
    where r.workspace_id = p_workspace_id and r.version = v_version
      and r.key in (case when strpos(p_key, '|~page|') = 0 then p_key end,
                    tracking.run_cache_prefix(now()) || p_key,
                    tracking.run_cache_prefix(now() - interval '1 minute') || p_key)
    order by r.key = p_key desc, r.key desc
    limit 1;
  end if;
  return query select v_version, v_body;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."api_cache_lookup"("p_workspace_id" "uuid", "p_key" "text") RETURNS TABLE("version" bigint, "body" "text", "stale_version" bigint, "stale_body" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint;
  v_body text;
  v_stale text;
  v_stale_version bigint;
  v_minute text;
  v_newest timestamptz;
  v_base bigint;
begin
  select g.version, g.body into v_version, v_body from tracking.api_cache_get(p_workspace_id, p_key) g;
  -- A page group's claim or done marker is never answered from another version.
  if v_body is null and strpos(p_key, '|~page|') = 0 then
    select max(c.changed_at) into v_newest from tracking.data_changes c;
    if v_newest > now() - interval '5 minutes'
       -- The version moved while a run's marks are pending (a video it added).
       or v_newest > (select min(m.first_at) from tracking_cache.deferred_marks m) then
      select r.body into v_stale from tracking_cache.responses r
      where r.workspace_id = p_workspace_id and r.version = v_version - 1 and r.key = p_key;
      if v_stale is null then
        -- The run's last minute kept (api_cache_put keeps the last two), then the one before.
        select left(r.key, 15) into v_minute from tracking_cache.responses r
        where r.workspace_id = p_workspace_id and r.version = v_version - 1
          and r.key >= '~run' and r.key < '~ruo'
        order by r.key desc
        limit 1;
        if v_minute is not null then
          select r.body into v_stale from tracking_cache.responses r
          where r.workspace_id = p_workspace_id and r.version = v_version - 1
            and r.key in (v_minute || p_key,
                          '~run' || lpad((substr(v_minute, 5, 10)::bigint - 1)::text, 10, '0') || '|' || p_key)
          order by r.key desc
          limit 1;
        end if;
      end if;
      if v_stale is not null then
        v_stale_version := v_version - 1;
      end if;
    end if;
    if v_stale is null then
      v_base := tracking.run_base_version();
      -- Never across a schema change made during the run (weight 2): a
      -- body the old SQL computed is not served under the new.
      if v_base is not null and v_base < v_version
         and not exists (select 1 from tracking.data_changes c
                         where c.weight > 1
                           and c.changed_at >= (select min(m.first_at) from tracking_cache.deferred_marks m)) then
        select r.body, r.version into v_stale, v_stale_version from tracking_cache.responses r
        where r.workspace_id = p_workspace_id and r.key = p_key
          and r.version >= v_base and r.version < v_version
        order by r.version desc
        limit 1;
      end if;
    end if;
  end if;
  return query select v_version, v_body, v_stale_version, v_stale;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."api_cache_put"("p_workspace_id" "uuid", "p_version" bigint, "p_key" "text", "p_body" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_prefix text;
  v_base bigint := tracking.run_base_version();
begin
  if p_version <> tracking.data_version() then
    return false;
  end if;
  delete from tracking_cache.responses
  where workspace_id = p_workspace_id
    and (version < p_version - 1
         or (version = p_version - 1 and key like '~%' and key not like '~run%'))
    -- A pending run's own bodies from its base are its stale answers.
    and not (v_base is not null and version >= v_base and key not like '~%');
  if v_base is not null then
    -- Mid-run: kept for this minute and the next only, never as the version's.
    v_prefix := tracking.run_cache_prefix(now());
    delete from tracking_cache.responses
    where workspace_id = p_workspace_id and version = p_version
      and key like '~run%' and key < tracking.run_cache_prefix(now() - interval '1 minute');
    if (select count(*) from tracking_cache.responses
        where workspace_id = p_workspace_id and version = p_version
          and starts_with(key, v_prefix)) >= 2000 then
      return false;
    end if;
    insert into tracking_cache.responses (workspace_id, version, key, body)
    values (p_workspace_id, p_version, v_prefix || p_key, p_body)
    on conflict do nothing;
    return true;
  end if;
  if (select count(*) from tracking_cache.responses
      where workspace_id = p_workspace_id and version = p_version and key not like '~%') >= 5000 then
    return false;
  end if;
  insert into tracking_cache.responses (workspace_id, version, key, body)
  values (p_workspace_id, p_version, p_key, p_body)
  on conflict do nothing;
  return true;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."beat_run"("p_run" "uuid") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  update tracking_cache.collector_runs set beat_at = now() where run_id = p_run and finished_at is null
$$;

CREATE OR REPLACE FUNCTION "tracking"."begin_run"("p_run" "uuid", "p_dead" "uuid" DEFAULT NULL::"uuid", "p_unregistered_dead" boolean DEFAULT true) RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into tracking_cache.collector_runs (run_id) values (p_run)
  on conflict (run_id) do update set beat_at = now(), finished_at = null;
  if p_dead is not null and p_dead <> p_run then
    insert into tracking_cache.collector_runs (run_id, finished_at) values (p_dead, now())
    on conflict (run_id) do update set finished_at = coalesce(tracking_cache.collector_runs.finished_at, now());
  end if;
  delete from tracking_cache.collector_runs where started_at < now() - interval '7 days';
  return tracking.end_dead_run_marks(p_run, p_unregistered_dead);
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."cap_active_accounts"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_cap constant integer := 50;
  v_active integer;
begin
  if new.status <> 'active' or new.platform not in ('instagram', 'facebook') then
    return new;
  end if;
  if tg_op = 'UPDATE' and (old.status, old.platform, old.workspace_id)
                          is not distinct from (new.status, new.platform, new.workspace_id) then
    return new;
  end if;
  -- Held to commit: a parallel insert waits here, then counts this one.
  perform pg_advisory_xact_lock(hashtextextended('tracking.creator_accounts.active:' || new.workspace_id, 0));
  select count(*) into v_active
  from tracking.creator_accounts
  where workspace_id = new.workspace_id
    and platform = new.platform
    and status = 'active'
    and id <> new.id;
  if v_active >= v_cap then
    raise exception 'this workspace already has % active % accounts', v_cap, new.platform
      using errcode = 'check_violation', hint = 'active_account_cap';
  end if;
  return new;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."catalog_mark_reads"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_ids uuid[];
begin
  if tg_op = 'INSERT' then
    insert into tracking_cache.video_reads (video_id, workspace_id, own_at, any_at)
    select n.video_id, min(n.workspace_id::text)::uuid,
      max(n.captured_at) filter (where tracking.own_read_source(n.source)), max(n.captured_at)
    from new_rows n group by n.video_id
    order by 1
    on conflict (video_id) do update set
      own_at = greatest(tracking_cache.video_reads.own_at, excluded.own_at),
      any_at = greatest(tracking_cache.video_reads.any_at, excluded.any_at);
    insert into tracking_cache.catalog_marks (workspace_id, kind, id, xact)
    select distinct n.workspace_id, 'read', n.video_id, pg_current_xact_id() from new_rows n
    order by 1, 3
    on conflict (workspace_id, kind, id) do update set xact = excluded.xact;
    return null;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct o.video_id) into v_ids from old_rows o;
    insert into tracking_cache.catalog_marks (workspace_id, kind, id, xact)
    select distinct o.workspace_id, 'read', o.video_id, pg_current_xact_id() from old_rows o
    order by 1, 3
    on conflict (workspace_id, kind, id) do update set xact = excluded.xact;
  else
    select array_agg(distinct x.video_id) into v_ids
    from old_rows o join new_rows n on n.id = o.id,
      lateral (values (o.video_id), (n.video_id)) x(video_id);
    insert into tracking_cache.catalog_marks (workspace_id, kind, id, xact)
    select distinct x.workspace_id, 'read', x.video_id, pg_current_xact_id()
    from old_rows o join new_rows n on n.id = o.id,
      lateral (values (o.workspace_id, o.video_id), (n.workspace_id, n.video_id)) x(workspace_id, video_id)
    where (o.workspace_id, o.video_id, o.captured_at, o.source)
      is distinct from (n.workspace_id, n.video_id, n.captured_at, n.source)
    order by 1, 3
    on conflict (workspace_id, kind, id) do update set xact = excluded.xact;
  end if;
  if v_ids is not null then
    perform tracking.video_reads_recompute(v_ids);
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."catalog_mark_rows"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_kind text := case tg_table_name
    when 'videos' then 'video'
    when 'collection_items' then 'video'
    when 'creator_accounts' then 'account'
    when 'collection_accounts' then 'account'
    else 'collection'
  end;
  v_key text := case tg_table_name
    when 'collection_items' then 'video_id'
    when 'collection_accounts' then 'account_id'
    else 'id'
  end;
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(to_jsonb(n)) into v_rows from new_rows n;
  elsif tg_op = 'DELETE' then
    select jsonb_agg(to_jsonb(o)) into v_rows from old_rows o;
  elsif tg_table_name = 'videos' then
    select jsonb_agg(x.r) into v_rows from (
      select to_jsonb(o) as r1, to_jsonb(n) as r2
      from old_rows o join new_rows n on n.id = o.id
      where (o.workspace_id, o.platform, o.account_id, o.url, o.caption, o.uploaded_at,
             o.duration_seconds, o.sound, o.tracking_mode, o.is_removed, o.is_private,
             o.is_hidden, o.first_seen_at, o.thumbnail_path)
        is distinct from
            (n.workspace_id, n.platform, n.account_id, n.url, n.caption, n.uploaded_at,
             n.duration_seconds, n.sound, n.tracking_mode, n.is_removed, n.is_private,
             n.is_hidden, n.first_seen_at, n.thumbnail_path)
        -- The collector saves a fresh signed cover link at every read, so
        -- nearly every video's link changes each full run. A video with a
        -- stored copy shows that copy; its link is read only when the copy
        -- cannot be signed, and the API then reads the current link
        -- (thumbnailSources), never the kept one.
        or (n.thumbnail_path is null and o.thumbnail_source_url is distinct from n.thumbnail_source_url)
    ) c, lateral (values (c.r1), (c.r2)) x(r);
  elsif tg_table_name = 'creator_accounts' then
    select jsonb_agg(x.r) into v_rows from (
      select to_jsonb(o) as r1, to_jsonb(n) as r2
      from old_rows o join new_rows n on n.id = o.id
      where (o.workspace_id, o.handle) is distinct from (n.workspace_id, n.handle)
    ) c, lateral (values (c.r1), (c.r2)) x(r);
  elsif tg_table_name = 'collections' then
    select jsonb_agg(x.r) into v_rows from (
      select to_jsonb(o) as r1, to_jsonb(n) as r2
      from old_rows o join new_rows n on n.id = o.id
      where (o.workspace_id, o.deleted_at is null) is distinct from (n.workspace_id, n.deleted_at is null)
    ) c, lateral (values (c.r1), (c.r2)) x(r);
  else
    -- collection_items, collection_accounts: any change of a membership row.
    select jsonb_agg(r) into v_rows from (
      select to_jsonb(o) as r from old_rows o
      union all
      select to_jsonb(n) from new_rows n
    ) x;
  end if;
  if v_rows is not null then
    insert into tracking_cache.catalog_marks (workspace_id, kind, id, xact)
    select distinct (r->>'workspace_id')::uuid, v_kind, (r->>v_key)::uuid, pg_current_xact_id()
    from jsonb_array_elements(v_rows) r
    order by 1, 3
    on conflict (workspace_id, kind, id) do update set xact = excluded.xact;
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."clear_restricted"("p_video_ids" "uuid"[]) RETURNS integer
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  with c as (
    update tracking.videos
    set restricted_reason = null, restricted_at = null, restricted_checked_at = null
    where id = any(p_video_ids) and restricted_at is not null
    returning 1
  )
  select count(*)::integer from c
$$;

CREATE OR REPLACE FUNCTION "tracking"."compact_data_changes"() RETURNS bigint
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with cut as (
    select least(now() - interval '1 hour',
                 coalesce((select min(m.first_at) from tracking_cache.deferred_marks m), 'infinity')) as at
  ),
  gone as (
    delete from tracking.data_changes c using cut
    where c.changed_at < cut.at and c.xact <> pg_current_xact_id()
    returning c.weight, c.changed_at
  )
  insert into tracking.data_changes (xact, changed_at, weight)
  select pg_current_xact_id(), max(changed_at), sum(weight) from gone
  having count(*) > 0
  on conflict (xact) do update set weight = tracking.data_changes.weight + excluded.weight
  returning weight
$$;

CREATE OR REPLACE FUNCTION "tracking"."daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") RETURNS TABLE("day" "date", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with ids as (
    select distinct unnest(p_video_ids) as id
  ),
  days as (
    select g::date as day from generate_series(p_from, p_to, interval '1 day') g
  ),
  on_day as (
    select d.day, sum(d.views) as views, sum(d.likes) as likes, sum(d.comments) as comments,
           sum(d.shares) as shares, sum(d.saves) as saves
    from tracking.video_daily d
    join ids on ids.id = d.video_id
    join tracking.videos vv on vv.id = d.video_id
    where d.workspace_id = p_workspace_id and d.day between p_from and p_to
      and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
    group by d.day
  ),
  last_row as (
    select l.*
    from ids
    join tracking.videos vv on vv.id = ids.id
    cross join lateral (
      select d.video_id, d.day, d.views, d.likes, d.comments, d.shares, d.saves
      from tracking.video_daily d
      where d.video_id = ids.id and d.workspace_id = p_workspace_id and d.day <= p_to
        and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
      order by d.day desc
      limit 1
    ) l
  ),
  tail as (
    select days.day, sum(l.views) as views, sum(l.likes) as likes, sum(l.comments) as comments,
           sum(l.shares) as shares, sum(l.saves) as saves
    from days
    join last_row l on l.day < days.day
    group by days.day
  )
  select
    days.day,
    (coalesce(o.views, 0) + coalesce(t.views, 0))::bigint,
    case when o.likes is null and t.likes is null then null else (coalesce(o.likes, 0) + coalesce(t.likes, 0))::bigint end,
    case when o.comments is null and t.comments is null then null else (coalesce(o.comments, 0) + coalesce(t.comments, 0))::bigint end,
    case when o.shares is null and t.shares is null then null else (coalesce(o.shares, 0) + coalesce(t.shares, 0))::bigint end,
    case when o.saves is null and t.saves is null then null else (coalesce(o.saves, 0) + coalesce(t.saves, 0))::bigint end
  from days
  left join on_day o on o.day = days.day
  left join tail t on t.day = days.day
  order by days.day
$$;

CREATE OR REPLACE FUNCTION "tracking"."daily_totals_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint := tracking.data_version();
  v_key text := '~totals|' || to_char(p_from, 'YYYY-MM-DD') || '|' || to_char(p_to, 'YYYY-MM-DD') || '|'
    || encode(sha256(convert_to(array_to_string(p_video_ids, ',', '-'), 'UTF8')), 'hex');
  v_body text;
begin
  if v_key is null then
    return (select coalesce(json_agg(t order by t.day), '[]'::json)
            from tracking.daily_totals(p_workspace_id, p_video_ids, p_from, p_to) t);
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || v_version || '|' || v_key, 66)) then
    return null;
  end if;
  select r.body into v_body from tracking_cache.responses r
  where r.workspace_id = p_workspace_id and r.version = v_version and r.key = v_key;
  if v_body is null then
    select coalesce(json_agg(t order by t.day), '[]'::json)::text into v_body
    from tracking.daily_totals(p_workspace_id, p_video_ids, p_from, p_to) t;
    perform tracking.shared_read_store(p_workspace_id, v_version, v_key, v_body);
  end if;
  return v_body::json;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."data_version"() RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select coalesce(sum(weight), 0)::bigint from tracking.data_changes
$$;

CREATE OR REPLACE FUNCTION "tracking"."day30_reads_due"("p_workspace_id" "uuid", "p_platform" "tracking"."platform", "p_day" "date") RETURNS TABLE("video_id" "uuid", "external_id" "text", "uploaded_at" timestamp with time zone, "paused" boolean, "read_today" boolean, "exact_today" boolean)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select v.id, v.external_id, v.uploaded_at,
    v.tracking_mode = 'account' and a.status = 'paused',
    exists (
      select 1 from tracking.video_snapshots s
      where s.video_id = v.id and s.views is not null and s.source <> 'imported'
        and s.captured_at >= p_day::timestamp at time zone 'utc'
        and s.captured_at < (p_day + 1)::timestamp at time zone 'utc'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id)
    ),
    exists (
      select 1 from tracking.video_snapshots s
      where s.video_id = v.id and s.views is not null
        and s.captured_at >= p_day::timestamp at time zone 'utc'
        and s.captured_at < (p_day + 1)::timestamp at time zone 'utc'
        and not tracking.tiktok_read_rounded(v.platform, s.source, s.views)
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id)
    )
  from tracking.videos v
  left join tracking.creator_accounts a on a.id = v.account_id
  where v.workspace_id = p_workspace_id and v.platform = p_platform and not v.is_removed
    and coalesce(v.vendor_upload_day, (v.uploaded_at at time zone 'utc')::date) = p_day - 30
    and (v.tracking_mode = 'single' or a.status in ('active', 'paused'))
$$;

CREATE OR REPLACE FUNCTION "tracking"."deferring_run"() RETURNS "uuid"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
declare
  v_headers text := current_setting('request.headers', true);
  v_run text;
begin
  if current_setting('role') <> 'service_role' or coalesce(v_headers, '') = '' then
    return null;
  end if;
  v_run := v_headers::json->>'x-tracking-run';
  if v_run !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return v_run::uuid;
exception when others then
  return null;
end
$_$;

CREATE OR REPLACE FUNCTION "tracking"."delete_collection"("p_collection_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  update tracking.collections set deleted_at = now()
  where id = p_collection_id and deleted_at is null;
  if not found then
    raise exception 'collection not found' using errcode = 'P0002';
  end if;
end $$;

CREATE OR REPLACE FUNCTION "tracking"."end_dead_run_marks"("p_keep" "uuid", "p_legacy" boolean) RETURNS bigint
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with dead as (
    select m.run_id
    from tracking_cache.deferred_marks m
    left join tracking_cache.collector_runs r on r.run_id = m.run_id
    where m.run_id is distinct from p_keep
    group by m.run_id, r.run_id, r.finished_at, r.beat_at
    having
      -- Finished or silent: dead.
      r.finished_at is not null
      or r.beat_at < now() - interval '3 minutes'
      -- Never registered (a collector that does not call begin_run): dead when
      -- the caller knows it (begin_run, inside the host's lock), or after 45 minutes.
      or (r.run_id is null and (p_legacy or min(m.first_at) < now() - interval '45 minutes'))
      -- A run alive this long is stuck: its marks end anyway.
      or min(m.first_at) < now() - interval '3 hours'
  ), gone as (
    delete from tracking_cache.deferred_marks m
    where m.run_id in (select run_id from dead)
    returning 1
  ), mark as (
    insert into tracking.data_changes (xact)
    select pg_current_xact_id() where exists (select 1 from gone)
    on conflict do nothing
    returning 1
  )
  select count(*) from gone
$$;

CREATE OR REPLACE FUNCTION "tracking"."end_run_marks"("p_run" "uuid") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  with gone as (
    delete from tracking_cache.deferred_marks where run_id = p_run returning 1
  )
  insert into tracking.data_changes (xact)
  select pg_current_xact_id() where exists (select 1 from gone)
  on conflict do nothing;
  return tracking.data_version();
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."finish_run"("p_run" "uuid") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  update tracking_cache.collector_runs set finished_at = now() where run_id = p_run;
  perform tracking.end_dead_run_marks(p_run, false);
  return tracking.end_run_marks(p_run);
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."forbid_delete"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  raise exception '% is history and is never deleted', tg_table_schema || '.' || tg_table_name
    using errcode = 'restrict_violation';
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."forbid_update"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  raise exception '% is append-only', tg_table_schema || '.' || tg_table_name
    using errcode = 'restrict_violation';
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."guard_account_collector_columns"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.views_basis := 'unverified';
    new.views_basis_note := null;
    new.crosspost_profile_id := null;
    new.crosspost_profile_url := null;
    new.crosspost_checked_at := null;
    new.external_id := null;
    new.paused_reason := null;
    new.source := 'public';
    new.tracking_started_at := now();
    return new;
  end if;
  -- Where an account's reads come from and when tracking started are the
  -- collector's record, not a setting.
  if (new.views_basis, new.views_basis_note, new.crosspost_profile_id,
      new.crosspost_profile_url, new.crosspost_checked_at, new.external_id, new.paused_reason,
      new.source, new.tracking_started_at)
     is distinct from
     (old.views_basis, old.views_basis_note, old.crosspost_profile_id,
      old.crosspost_profile_url, old.crosspost_checked_at, old.external_id, old.paused_reason,
      old.source, old.tracking_started_at) then
    raise exception 'views_basis, crosspost_*, external_id, paused_reason, source and tracking_started_at are set by the server only'
      using errcode = 'insufficient_privilege';
  end if;
  if (new.id, new.platform, new.handle, new.workspace_id, new.status)
     is distinct from (old.id, old.platform, old.handle, old.workspace_id, old.status) then
    raise exception 'id, platform, handle, workspace and status are set by the server only; archive through the API'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."guard_creator_membership"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;
  if (tg_op = 'INSERT' and (new.group_id is not null or new.offboarded_at is not null
                            or new.status <> 'active'))
     or (tg_op = 'UPDATE' and (new.group_id, new.offboarded_at, new.status)
                              is distinct from (old.group_id, old.offboarded_at, old.status)) then
    raise exception 'a creator''s program, off-boarding and status are changed by the server only'
      using errcode = 'insufficient_privilege';
  end if;
  -- A creator stays the same row in the same workspace; payout lines and
  -- accounts point at it by (workspace_id, id).
  if tg_op = 'UPDATE' and (new.id, new.workspace_id) is distinct from (old.id, old.workspace_id) then
    raise exception 'a creator''s id and workspace never change'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."guard_video_collector_columns"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  -- Videos are written by the server only: Track Videos, the collectors and
  -- the API all use the service role. What a video is, its upload day, its
  -- tracking mode and whether it was removed decide which payout it counts in
  -- and whether it is still read. The collector's upsert never rewrites
  -- vendor_upload_day or is_removed, and sets tracking_mode only to file a
  -- video an account listing returned as that account's. Signed-in users hold no
  -- INSERT or UPDATE on videos; this refuses them too if a grant or policy
  -- ever gives one back.
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;
  raise exception 'videos are written by the server only'
    using errcode = 'insufficient_privilege';
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."guard_video_thumbnails"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user in ('authenticated', 'anon') and (
    (tg_op = 'INSERT' and (new.thumbnail_source_url is not null or new.thumbnail_path is not null
                           or new.thumbnail_cached_at is not null))
    or (tg_op = 'UPDATE' and (new.thumbnail_source_url is distinct from old.thumbnail_source_url
                              or new.thumbnail_path is distinct from old.thumbnail_path
                              or new.thumbnail_cached_at is distinct from old.thumbnail_cached_at))
  ) then
    raise exception 'thumbnail columns are written by the collectors only'
      using errcode = '42501';
  end if;
  return new;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") RETURNS TABLE("day" "date", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  -- A series starting before Aug 6 reads as stored (lens_rebased).
  select t.* from tracking.daily_totals(p_workspace_id, p_video_ids, p_from, p_to) t
  where p_from < date '2026-08-06'
  union all
  select * from (
    with fresh as (
      select f.video_id, f.has_offset from tracking.lens_fresh(p_workspace_id, p_video_ids) f
    ),
    -- Offset videos read live: the ones not stored. The stored ones are
    -- summed by lens_stored_totals.
    off_live as (
      select o.video_id from tracking.lens_offsets(
        p_workspace_id,
        array(select distinct unnest(p_video_ids) except select f.video_id from fresh f)
      ) o
    ),
    off as (
      select f.video_id from fresh f where f.has_offset
      union all
      select o.video_id from off_live o
    ),
    days as (
      select g::date as day from generate_series(p_from, p_to, interval '1 day') g
    ),
    plain as (
      select t.* from tracking.daily_totals(
        p_workspace_id,
        array(select distinct unnest(p_video_ids) except select video_id from off),
        p_from,
        p_to
      ) t
    ),
    -- Each offset video's rows inside the range, and its last row up to p_to
    -- (repeated on the days after it, daily_totals' tail).
    last_row as (
      select o.video_id, l.day
      from off_live o
      join tracking.videos vv on vv.id = o.video_id
      cross join lateral (
        select d.day
        from tracking.video_daily d
        where d.video_id = o.video_id and d.workspace_id = p_workspace_id and d.day <= p_to
          and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
        order by d.day desc
        limit 1
      ) l
    ),
    k as (
      select d.video_id, d.day
      from tracking.video_daily d
      join off_live o on o.video_id = d.video_id
      join tracking.videos vv on vv.id = d.video_id
      where d.workspace_id = p_workspace_id and d.day between p_from and p_to
        and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
      union
      select l.video_id, l.day from last_row l
    ),
    rebased as (
      select r.* from tracking.lens_rebased(
        p_workspace_id,
        (select array_agg(k.video_id order by k.video_id, k.day) from k),
        (select array_agg(k.day order by k.video_id, k.day) from k)
      ) r
    ),
    on_day as (
      select x.day, sum(x.views) as views, sum(x.likes) as likes, sum(x.comments) as comments,
             sum(x.shares) as shares, sum(x.saves) as saves
      from (
        select b.day, b.views, b.likes, b.comments, b.shares, b.saves
        from rebased b
        where b.day between p_from and p_to
        union all
        select days.day, b.views, b.likes, b.comments, b.shares, b.saves
        from last_row l
        join rebased b on b.video_id = l.video_id and b.day = l.day
        join days on l.day < days.day
        union all
        select s.day, s.views, s.likes, s.comments, s.shares, s.saves
        from tracking.lens_stored_totals(p_workspace_id, p_video_ids, p_from, p_to) s
      ) x
      group by x.day
    )
    select
      days.day,
      (coalesce(p.views, 0) + coalesce(o.views, 0))::bigint,
      case when p.likes is null and o.likes is null then null else (coalesce(p.likes, 0) + coalesce(o.likes, 0))::bigint end,
      case when p.comments is null and o.comments is null then null else (coalesce(p.comments, 0) + coalesce(o.comments, 0))::bigint end,
      case when p.shares is null and o.shares is null then null else (coalesce(p.shares, 0) + coalesce(o.shares, 0))::bigint end,
      case when p.saves is null and o.saves is null then null else (coalesce(p.saves, 0) + coalesce(o.saves, 0))::bigint end
    from days
    left join plain p on p.day = days.day
    left join on_day o on o.day = days.day
  ) x
  where p_from >= date '2026-08-06'
  order by 1
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_daily_totals_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint := tracking.data_version();
  v_key text := '~lens-totals|' || to_char(p_from, 'YYYY-MM-DD') || '|' || to_char(p_to, 'YYYY-MM-DD') || '|'
    || encode(sha256(convert_to(array_to_string(p_video_ids, ',', '-'), 'UTF8')), 'hex');
  v_body text;
begin
  if v_key is null then
    return (select coalesce(json_agg(t order by t.day), '[]'::json)
            from tracking.lens_daily_totals(p_workspace_id, p_video_ids, p_from, p_to) t);
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || v_version || '|' || v_key, 66)) then
    return null;
  end if;
  select r.body into v_body from tracking_cache.responses r
  where r.workspace_id = p_workspace_id and r.version = v_version and r.key = v_key;
  if v_body is null then
    select coalesce(json_agg(t order by t.day), '[]'::json)::text into v_body
    from tracking.lens_daily_totals(p_workspace_id, p_video_ids, p_from, p_to) t;
    perform tracking.shared_read_store(p_workspace_id, v_version, v_key, v_body);
  end if;
  return v_body::json;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_fresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) RETURNS TABLE("video_id" "uuid", "has_offset" boolean)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select lv.video_id, lv.has_offset
  from tracking_cache.lens_videos lv
  where lv.video_id = any(p_video_ids)
    and lv.workspace_id = p_workspace_id
    and lv.gen = (select g.gen from tracking_cache.lens_generation g)
    and not exists (select 1 from tracking_cache.lens_dirty x where x.video_id = lv.video_id)
    and tracking.lens_store_reader(p_workspace_id)
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_mark_all"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  update tracking_cache.lens_generation set gen = gen + 1;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_mark_new"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_table_name = 'snapshot_exclusions' then
    insert into tracking_cache.lens_dirty (video_id)
    select distinct s.video_id from new_rows n join tracking.video_snapshots s on s.id = n.snapshot_id order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  elsif tg_table_name = 'videos' then
    insert into tracking_cache.lens_dirty (video_id)
    select distinct n.id from new_rows n order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  else
    insert into tracking_cache.lens_dirty (video_id)
    select distinct n.video_id from new_rows n order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_mark_old"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_table_name = 'snapshot_exclusions' then
    insert into tracking_cache.lens_dirty (video_id)
    select distinct s.video_id from old_rows o join tracking.video_snapshots s on s.id = o.snapshot_id order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  elsif tg_table_name = 'videos' then
    insert into tracking_cache.lens_dirty (video_id)
    select distinct o.id from old_rows o order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  else
    insert into tracking_cache.lens_dirty (video_id)
    select distinct o.video_id from old_rows o order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_mark_updated"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_table_name = 'snapshot_exclusions' then
    insert into tracking_cache.lens_dirty (video_id)
    select distinct s.video_id
    from (select snapshot_id from old_rows union select snapshot_id from new_rows) x
    join tracking.video_snapshots s on s.id = x.snapshot_id
    order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  elsif tg_table_name = 'videos' then
    -- Only the columns lens_rebased reads: a thumbnail or caption write is not a change.
    insert into tracking_cache.lens_dirty (video_id)
    select distinct o.id from old_rows o join new_rows n on n.id = o.id
    where n.platform is distinct from o.platform or n.workspace_id is distinct from o.workspace_id
    order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  else
    insert into tracking_cache.lens_dirty (video_id)
    select x.video_id from (select video_id from old_rows union select video_id from new_rows) x
    order by 1
    on conflict (video_id) do update set gen = tracking_cache.lens_dirty.gen + 1;
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_offsets"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) RETURNS TABLE("video_id" "uuid", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select ids.id, x.views, x.likes, x.comments, x.shares, x.saves
  from (select distinct unnest(p_video_ids) as id) ids
  cross join lateral (
    select
      percentile_disc(0.5) within group (order by p.h_views - p.l_views)
        filter (where p.l_views is not null and p.h_views is not null and (p.l_views > 0 or p.h_views = 0)) as views,
      percentile_disc(0.5) within group (order by p.h_likes - p.l_likes)
        filter (where p.l_likes is not null and p.h_likes is not null and (p.l_likes > 0 or p.h_likes = 0)) as likes,
      percentile_disc(0.5) within group (order by p.h_comments - p.l_comments)
        filter (where p.l_comments is not null and p.h_comments is not null and (p.l_comments > 0 or p.h_comments = 0)) as comments,
      percentile_disc(0.5) within group (order by p.h_shares - p.l_shares)
        filter (where p.l_shares is not null and p.h_shares is not null and (p.l_shares > 0 or p.h_shares = 0)) as shares,
      percentile_disc(0.5) within group (order by p.h_saves - p.l_saves)
        filter (where p.l_saves is not null and p.h_saves is not null and (p.l_saves > 0 or p.h_saves = 0)) as saves
    from tracking.video_snapshots l
    cross join lateral (
      select h.views as h_views, h.likes as h_likes, h.comments as h_comments, h.shares as h_shares, h.saves as h_saves,
        l.views as l_views, l.likes as l_likes, l.comments as l_comments, l.shares as l_shares, l.saves as l_saves
      from tracking.video_snapshots h
      where h.video_id = l.video_id
        and h.captured_at = ((l.captured_at at time zone 'utc')::date + 1)::timestamp at time zone 'utc' - interval '1 millisecond'
        and h.source = 'imported' and h.views is not null
        and (h.captured_at at time zone 'utc')::time = '23:59:59.999'
        and h.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = h.id and x.reason not like '%(lens drift)')
        -- on a video's day 30 the row is the imported day-30 reading, the platform's count
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = h.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', h.captured_at at time zone 'utc') at time zone 'utc' and z.views = h.views)
      limit 1
    ) p
    where l.video_id = ids.id and l.workspace_id = p_workspace_id
      and l.source = 'imported' and l.views is not null
      and (l.captured_at at time zone 'utc')::time not in ('00:00:00', '23:59:59.999')
      and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = l.id)
  ) x
  where x.views is not null
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_rebased"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS TABLE("video_id" "uuid", "day" "date", "method" "text", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with off as (
    select * from tracking.lens_offsets(p_workspace_id, p_video_ids)
  ),
  rows as (
    select d.video_id, d.day, d.method, d.snapshot_id, d.views, d.likes, d.comments, d.shares, d.saves, vv.platform,
      o.views as o_views, o.likes as o_likes, o.comments as o_comments, o.shares as o_shares, o.saves as o_saves,
      coalesce(sn.source = 'imported', false) as snap_sz
    from unnest(p_video_ids, p_days) as p(video_id, day)
    join tracking.video_daily d on d.video_id = p.video_id and d.day = p.day and d.workspace_id = p_workspace_id
    join tracking.videos vv on vv.id = d.video_id
    left join tracking.video_snapshots sn on sn.id = d.snapshot_id
    left join off o on o.video_id = d.video_id
  ),
  -- Each row's history read: the one stamped at the end of its day, else its
  -- own snapshot when that is one (a carried row).
  r as (
    select rows.*, coalesce(hd.id, so.id) as h_id, coalesce(hd.day, so.day) as h_day,
      coalesce(hd.views, so.views) as h_views, coalesce(hd.likes, so.likes) as h_likes,
      coalesce(hd.comments, so.comments) as h_comments, coalesce(hd.shares, so.shares) as h_shares,
      coalesce(hd.saves, so.saves) as h_saves
    from rows
    left join lateral (
      select s.id, rows.day, s.views, s.likes, s.comments, s.shares, s.saves
      from tracking.video_snapshots s
      where rows.o_views is not null and rows.views is not null
        -- a row from one of our own reads keeps that read
        and (rows.method <> 'snapshot' or rows.snap_sz)
        and s.video_id = rows.video_id
        and s.captured_at = (rows.day + 1)::timestamp at time zone 'utc' - interval '1 millisecond'
        and s.source = 'imported' and s.views is not null
        and (s.captured_at at time zone 'utc')::time = '23:59:59.999'
        and s.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id and x.reason not like '%(lens drift)')
        -- on a video's day 30 the row is the imported day-30 reading, the platform's count
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = s.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', s.captured_at at time zone 'utc') at time zone 'utc' and z.views = s.views)
    ) hd on true
    left join lateral (
      select s.id, (s.captured_at at time zone 'utc')::date as day, s.views, s.likes, s.comments, s.shares, s.saves
      from tracking.video_snapshots s
      where hd.id is null and rows.o_views is not null and rows.views is not null
        and rows.method = 'carried'
        and s.id = rows.snapshot_id
        and s.source = 'imported' and s.views is not null
        and (s.captured_at at time zone 'utc')::time = '23:59:59.999'
        and s.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id and x.reason not like '%(lens drift)')
        -- on a video's day 30 the row is the imported day-30 reading, the platform's count
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = s.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', s.captured_at at time zone 'utc') at time zone 'utc' and z.views = s.views)
    ) so on true
  )
  select r.video_id, r.day, r.method,
    case
      when r.o_views is null or r.views is null or r.day < date '2026-08-06' then r.views
      when r.h_id = r.snapshot_id then
        case when r.views is null or r.o_views is null then r.views else greatest(r.views - r.o_views, 0) end
      when r.h_id is not null then
        case when r.h_views is null or r.o_views is null then r.views
          else greatest(r.h_views - r.o_views, 0) end
      when hn.day is not null then
        case when hp.views is null or hn.views is null or r.o_views is null then r.views
          else greatest(floor((hp.views) + ((hn.views) - (hp.views))::numeric * (r.day - hp.day) / (hn.day - hp.day))::bigint - r.o_views, 0) end
      when hb.views is not null then
        case when hb.views is null or r.o_views is null then r.views
          else greatest(hb.views - r.o_views, 0) end
      else r.views
    end,
    case
      when r.o_views is null or r.views is null or r.day < date '2026-08-06' then r.likes
      when r.h_id = r.snapshot_id then
        case when r.likes is null or r.o_likes is null then r.likes else greatest(r.likes - r.o_likes, 0) end
      when r.h_id is not null then
        case when r.h_likes is null or r.o_likes is null then r.likes
          else greatest(r.h_likes - r.o_likes, 0) end
      when hn.day is not null then
        case when hp.likes is null or hn.likes is null or r.o_likes is null then r.likes
          else greatest(floor((hp.likes) + ((hn.likes) - (hp.likes))::numeric * (r.day - hp.day) / (hn.day - hp.day))::bigint - r.o_likes, 0) end
      when hb.views is not null then
        case when hb.likes is null or r.o_likes is null then r.likes
          else greatest(hb.likes - r.o_likes, 0) end
      else r.likes
    end,
    case
      when r.o_views is null or r.views is null or r.day < date '2026-08-06' then r.comments
      when r.h_id = r.snapshot_id then
        case when r.comments is null or r.o_comments is null then r.comments else greatest(r.comments - r.o_comments, 0) end
      when r.h_id is not null then
        case when r.h_comments is null or r.o_comments is null then r.comments
          else greatest(r.h_comments - r.o_comments, 0) end
      when hn.day is not null then
        case when hp.comments is null or hn.comments is null or r.o_comments is null then r.comments
          else greatest(floor((hp.comments) + ((hn.comments) - (hp.comments))::numeric * (r.day - hp.day) / (hn.day - hp.day))::bigint - r.o_comments, 0) end
      when hb.views is not null then
        case when hb.comments is null or r.o_comments is null then r.comments
          else greatest(hb.comments - r.o_comments, 0) end
      else r.comments
    end,
    case
      when r.o_views is null or r.views is null or r.day < date '2026-08-06' then r.shares
      when r.h_id = r.snapshot_id then
        case when r.shares is null or r.o_shares is null then r.shares else greatest(r.h_shares - r.o_shares, 0) end
      when r.h_id is not null then
        case when r.h_shares is null or r.o_shares is null then r.shares
          when r.platform = 'instagram' then null
          else greatest(r.h_shares - r.o_shares, 0) end
      when hn.day is not null then
        case when hp.shares is null or hn.shares is null or r.o_shares is null then r.shares
          when r.platform = 'instagram' then null
          else greatest(floor((hp.shares) + ((hn.shares) - (hp.shares))::numeric * (r.day - hp.day) / (hn.day - hp.day))::bigint - r.o_shares, 0) end
      when hb.views is not null then
        case when hb.shares is null or r.o_shares is null then r.shares
          when r.platform = 'instagram' then null
          else greatest(hb.shares - r.o_shares, 0) end
      else r.shares
    end,
    case
      when r.o_views is null or r.views is null or r.day < date '2026-08-06' then r.saves
      when r.h_id = r.snapshot_id then
        case when r.saves is null or r.o_saves is null then r.saves else greatest(r.h_saves - r.o_saves, 0) end
      when r.h_id is not null then
        case when r.h_saves is null or r.o_saves is null then r.saves
          when r.platform = 'instagram' then null
          else greatest(r.h_saves - r.o_saves, 0) end
      when hn.day is not null then
        case when hp.saves is null or hn.saves is null or r.o_saves is null then r.saves
          when r.platform = 'instagram' then null
          else greatest(floor((hp.saves) + ((hn.saves) - (hp.saves))::numeric * (r.day - hp.day) / (hn.day - hp.day))::bigint - r.o_saves, 0) end
      when hb.views is not null then
        case when hb.saves is null or r.o_saves is null then r.saves
          when r.platform = 'instagram' then null
          else greatest(hb.saves - r.o_saves, 0) end
      else r.saves
    end
  from r
  -- An interpolated row, or an imported day-30 reading inside the history,
  -- with no history read of its own: the history reads around it, when none
  -- of our own reads lies between them.
  left join lateral (
    select (s.captured_at at time zone 'utc')::date as day, s.views, s.likes, s.comments, s.shares, s.saves
    from tracking.video_snapshots s
    where r.o_views is not null and r.views is not null and r.h_id is null
      and (r.method = 'interpolated' or (r.method = 'snapshot' and r.snap_sz))
      and s.video_id = r.video_id and s.captured_at < r.day::timestamp at time zone 'utc'
      and s.source = 'imported' and s.views is not null
        and (s.captured_at at time zone 'utc')::time = '23:59:59.999'
        and s.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id and x.reason not like '%(lens drift)')
        -- on a video's day 30 the row is the imported day-30 reading, the platform's count
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = s.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', s.captured_at at time zone 'utc') at time zone 'utc' and z.views = s.views)
    order by s.captured_at desc
    limit 1
  ) hp on true
  left join lateral (
    select (s.captured_at at time zone 'utc')::date as day, s.views, s.likes, s.comments, s.shares, s.saves
    from tracking.video_snapshots s
    where hp.day is not null
      and s.video_id = r.video_id and s.captured_at >= (r.day + 1)::timestamp at time zone 'utc'
      and s.source = 'imported' and s.views is not null
        and (s.captured_at at time zone 'utc')::time = '23:59:59.999'
        and s.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id and x.reason not like '%(lens drift)')
        -- on a video's day 30 the row is the imported day-30 reading, the platform's count
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = s.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', s.captured_at at time zone 'utc') at time zone 'utc' and z.views = s.views)
      and not exists (
        select 1 from tracking.video_daily d2
        join tracking.video_snapshots s2 on s2.id = d2.snapshot_id
        where d2.video_id = r.video_id and d2.method = 'snapshot'
          and d2.day > hp.day and d2.day < (s.captured_at at time zone 'utc')::date
          and s2.source <> 'imported'
      )
    order by s.captured_at
    limit 1
  ) hn on true
  -- A row backfilled before the first read, with no history read of its own:
  -- the first history read after it.
  left join lateral (
    select (s.captured_at at time zone 'utc')::date as day, s.views, s.likes, s.comments, s.shares, s.saves
    from tracking.video_snapshots s
    where r.o_views is not null and r.views is not null and r.h_id is null and r.method = 'backfill'
      and s.video_id = r.video_id and s.captured_at >= (r.day + 1)::timestamp at time zone 'utc'
      and s.source = 'imported' and s.views is not null
        and (s.captured_at at time zone 'utc')::time = '23:59:59.999'
        and s.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id and x.reason not like '%(lens drift)')
        -- on a video's day 30 the row is the imported day-30 reading, the platform's count
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = s.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', s.captured_at at time zone 'utc') at time zone 'utc' and z.views = s.views)
    order by s.captured_at
    limit 1
  ) hb on true
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_rebased_any"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS TABLE("video_id" "uuid", "day" "date", "method" "text", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with fresh as (
    select f.video_id from tracking.lens_fresh(p_workspace_id, p_video_ids) f
  ),
  p as (
    select p.video_id, p.day, p.i, f.video_id is not null as stored
    from unnest(p_video_ids, p_days) with ordinality as p(video_id, day, i)
    left join fresh f on f.video_id = p.video_id
  )
  select s.* from tracking.lens_rebased_stored(
    p_workspace_id,
    array(select p.video_id from p where p.stored order by p.i),
    array(select p.day from p where p.stored order by p.i)
  ) s
  union all
  select r.* from tracking.lens_rebased(
    p_workspace_id,
    array(select p.video_id from p where not p.stored order by p.i),
    array(select p.day from p where not p.stored order by p.i)
  ) r
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_rebased_stored"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS TABLE("video_id" "uuid", "day" "date", "method" "text", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select d.video_id, d.day,
    case when r.video_id is null then d.method else r.method end,
    case when r.video_id is null then d.views else r.views end,
    case when r.video_id is null then d.likes else r.likes end,
    case when r.video_id is null then d.comments else r.comments end,
    case when r.video_id is null then d.shares else r.shares end,
    case when r.video_id is null then d.saves else r.saves end
  from unnest(p_video_ids, p_days) as p(video_id, day)
  join tracking.lens_fresh(p_workspace_id, p_video_ids) f on f.video_id = p.video_id
  join tracking.video_daily d on d.video_id = p.video_id and d.day = p.day and d.workspace_id = p_workspace_id
  left join tracking_cache.lens_rows r on f.has_offset and r.video_id = p.video_id and r.day = p.day
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_refresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_gen bigint;
  v_taken uuid[];
  v_busy uuid[];
  v_ids uuid[];
begin
  if not pg_try_advisory_xact_lock(hashtextextended('lens-refresh|' || p_workspace_id::text, 73)) then
    return -1;
  end if;
  select g.gen into v_gen from tracking_cache.lens_generation g;
  -- Only this workspace's videos: a mark of another workspace's video stays
  -- for that workspace's refresh.
  v_taken := array(
    select x.video_id from tracking_cache.lens_dirty x
    join tracking.videos v on v.id = x.video_id and v.workspace_id = p_workspace_id
    where x.video_id = any(p_video_ids)
    order by x.video_id
    for update of x skip locked
  );
  v_busy := array(
    select x.video_id from tracking_cache.lens_dirty x
    join tracking.videos v on v.id = x.video_id and v.workspace_id = p_workspace_id
    where x.video_id = any(p_video_ids) and not (x.video_id = any(v_taken))
  );
  v_ids := array(
    select v.id from tracking.videos v
    where v.id = any(p_video_ids) and v.workspace_id = p_workspace_id
      and not (v.id = any(v_busy))
      and (v.id = any(v_taken) or not exists (
        select 1 from tracking_cache.lens_videos lv
        where lv.video_id = v.id and lv.workspace_id = p_workspace_id and lv.gen = v_gen
      ))
    order by v.id
  );
  delete from tracking_cache.lens_dirty where video_id = any(v_taken);
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  delete from tracking_cache.lens_rows where video_id = any(v_ids);
  delete from tracking_cache.lens_videos where video_id = any(v_ids);
  insert into tracking_cache.lens_videos (video_id, workspace_id, gen, has_offset)
  select i.id, p_workspace_id, v_gen, o.video_id is not null
  from unnest(v_ids) as i(id)
  left join tracking.lens_offsets(p_workspace_id, v_ids) o on o.video_id = i.id;
  insert into tracking_cache.lens_rows (video_id, day, method, views, likes, comments, shares, saves)
  select r.video_id, r.day, r.method, r.views, r.likes, r.comments, r.shares, r.saves
  from tracking.lens_rebased(
    p_workspace_id,
    array(
      select d.video_id from tracking.video_daily d
      join tracking_cache.lens_videos lv on lv.video_id = d.video_id and lv.has_offset
      where d.video_id = any(v_ids) and d.workspace_id = p_workspace_id and d.day >= date '2026-08-06'
      order by d.video_id, d.day
    ),
    array(
      select d.day from tracking.video_daily d
      join tracking_cache.lens_videos lv on lv.video_id = d.video_id and lv.has_offset
      where d.video_id = any(v_ids) and d.workspace_id = p_workspace_id and d.day >= date '2026-08-06'
      order by d.video_id, d.day
    )
  ) r;
  return cardinality(v_ids);
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_refresh_batch"("p_limit" integer DEFAULT 200) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_gen bigint;
  v_ws uuid;
  v_ids uuid[];
begin
  if exists (select 1 from tracking_cache.deferred_marks) then
    return 0;
  end if;
  select g.gen into v_gen from tracking_cache.lens_generation g;
  select v.workspace_id into v_ws
  from tracking.videos v
  where exists (select 1 from tracking_cache.lens_dirty x where x.video_id = v.id)
     or not exists (
       select 1 from tracking_cache.lens_videos lv
       where lv.video_id = v.id and lv.workspace_id = v.workspace_id and lv.gen = v_gen)
  -- At random, as are the videos below: a batch whose videos writers hold
  -- stores nothing, and the next tick tries others.
  order by random()
  limit 1;
  if v_ws is null then
    -- Nothing to store: free what deleted videos left behind.
    delete from tracking_cache.lens_videos lv where not exists (select 1 from tracking.videos v where v.id = lv.video_id);
    delete from tracking_cache.lens_dirty x where not exists (select 1 from tracking.videos v where v.id = x.video_id);
    delete from tracking_cache.lens_rows r
    where not exists (select 1 from tracking_cache.lens_videos lv where lv.video_id = r.video_id);
    return 0;
  end if;
  v_ids := array(
    select v.id from tracking.videos v
    where v.workspace_id = v_ws
      and (exists (select 1 from tracking_cache.lens_dirty x where x.video_id = v.id)
        or not exists (
          select 1 from tracking_cache.lens_videos lv
          where lv.video_id = v.id and lv.workspace_id = v_ws and lv.gen = v_gen))
    order by random()
    limit p_limit
  );
  return greatest(tracking.lens_refresh(v_ws, v_ids), 0);
end
$$;

-- No SET search_path here: a procedure with a SET clause cannot COMMIT. It
-- names everything with its schema, and only its owner (pg_cron) runs it.
CREATE PROCEDURE "tracking"."lens_refresh_due"(IN "p_batches" integer DEFAULT 15)
    LANGUAGE "plpgsql"
    AS $$
declare
  n integer;
begin
  for i in 1..p_batches loop
    n := tracking.lens_refresh_batch(200);
    commit;
    exit when n = 0;
  end loop;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS TABLE("video_id" "uuid", "at_day" "date", "day" "date", "method" "text", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with p as (
    select p.video_id, p.at_day, d.day
    from unnest(p_video_ids, p_days) as p(video_id, at_day)
    join tracking.videos vv on vv.id = p.video_id
    cross join lateral (
      select d.day
      from tracking.video_daily d
      where d.video_id = p.video_id and d.workspace_id = p_workspace_id and d.day <= p.at_day
        and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
      order by d.day desc
      limit 1
    ) d
  ),
  -- A video asked about a day before Aug 6 reads as stored (lens_rebased).
  k as (
    select distinct p.video_id, p.day from p
    where p.video_id not in (select q.video_id from p q where q.at_day < date '2026-08-06')
  ),
  rows as (
    select r.* from tracking.lens_rebased_any(
      p_workspace_id,
      (select array_agg(k.video_id order by k.video_id, k.day) from k),
      (select array_agg(k.day order by k.video_id, k.day) from k)
    ) r
  )
  select p.video_id, p.at_day, d.day, d.method,
    coalesce(r.views, d.views), coalesce(r.likes, d.likes), coalesce(r.comments, d.comments),
    case when r.video_id is null then d.shares else r.shares end,
    case when r.video_id is null then d.saves else r.saves end
  from p
  join tracking.video_daily d on d.video_id = p.video_id and d.day = p.day
  left join rows r on r.video_id = p.video_id and r.day = p.day
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_rows_at_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint := tracking.data_version();
  -- rows_at_key's digest under its own prefix: '~lens-rows-at|<sha256>'.
  v_key text := '~lens-' || substr(tracking.rows_at_key(p_video_ids, p_days), 2);
  v_body text;
begin
  if v_key is null then
    return (select coalesce(json_agg(t), '[]'::json) from tracking.lens_rows_at(p_workspace_id, p_video_ids, p_days) t);
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || v_version || '|' || v_key, 66)) then
    return null;
  end if;
  select r.body into v_body from tracking_cache.responses r
  where r.workspace_id = p_workspace_id and r.version = v_version and r.key = v_key;
  if v_body is null then
    select coalesce(json_agg(t), '[]'::json)::text into v_body
    from tracking.lens_rows_at(p_workspace_id, p_video_ids, p_days) t;
    perform tracking.shared_read_store(p_workspace_id, v_version, v_key, v_body);
  end if;
  return v_body::json;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_store_reader"("p_workspace_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select current_setting('role') = 'service_role'
    or (current_setting('role') = 'none' and session_user::text in ('postgres', 'supabase_admin'))
    or public.is_workspace_member(p_workspace_id)
$$;

CREATE OR REPLACE FUNCTION "tracking"."lens_stored_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") RETURNS TABLE("day" "date", "views" numeric, "likes" numeric, "comments" numeric, "shares" numeric, "saves" numeric)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with f as (
    select f.video_id from tracking.lens_fresh(p_workspace_id, p_video_ids) f where f.has_offset
  ),
  days as (
    select g::date as day from generate_series(p_from, p_to, interval '1 day') g
  ),
  in_range as (
    select r.day, r.views, r.likes, r.comments, r.shares, r.saves
    from f
    join tracking.videos vv on vv.id = f.video_id
    join tracking_cache.lens_rows r on r.video_id = f.video_id
    where r.day between p_from and p_to
      and (vv.uploaded_at is null or r.day >= (vv.uploaded_at at time zone 'utc')::date)
  ),
  last_row as (
    select
      case when r.video_id is null then l.views else r.views end as views,
      case when r.video_id is null then l.likes else r.likes end as likes,
      case when r.video_id is null then l.comments else r.comments end as comments,
      case when r.video_id is null then l.shares else r.shares end as shares,
      case when r.video_id is null then l.saves else r.saves end as saves,
      l.day
    from f
    join tracking.videos vv on vv.id = f.video_id
    cross join lateral (
      select d.day, d.views, d.likes, d.comments, d.shares, d.saves
      from tracking.video_daily d
      where d.video_id = f.video_id and d.workspace_id = p_workspace_id and d.day <= p_to
        and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
      order by d.day desc
      limit 1
    ) l
    left join tracking_cache.lens_rows r on r.video_id = f.video_id and r.day = l.day
  ),
  tail as (
    select days.day, l.views, l.likes, l.comments, l.shares, l.saves
    from days
    join last_row l on l.day < days.day
  )
  select x.day, sum(x.views), sum(x.likes), sum(x.comments), sum(x.shares), sum(x.saves)
  from (select * from in_range union all select * from tail) x
  group by x.day
$$;

CREATE OR REPLACE FUNCTION "tracking"."note_count_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_moved boolean;
begin
  -- Outside a run note_data_change has marked this transaction already.
  if tracking.deferring_run() is null then
    return null;
  end if;
  -- One branch per event: a statement may only name the transition tables its
  -- trigger has.
  if tg_op = 'INSERT' then
    v_moved := exists (select 1 from new_rows);
  elsif tg_op = 'DELETE' then
    v_moved := exists (select 1 from old_rows);
  else
    v_moved := exists (
      select 1 from old_rows o join new_rows n on n.id = o.id
      where (o.workspace_id, o.platform, o.account_id, o.tracking_mode)
            is distinct from (n.workspace_id, n.platform, n.account_id, n.tracking_mode));
  end if;
  if v_moved then
    insert into tracking.data_changes (xact) values (pg_current_xact_id()) on conflict do nothing;
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."note_data_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_run uuid := tracking.deferring_run();
begin
  if v_run is not null then
    insert into tracking_cache.deferred_marks (xact, run_id) values (pg_current_xact_id(), v_run)
    on conflict do nothing;
  else
    insert into tracking.data_changes (xact) values (pg_current_xact_id()) on conflict do nothing;
  end if;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."note_not_found"("p_video_id" "uuid") RETURNS boolean
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  update tracking.videos
  set not_found_count = least(not_found_count + 1, 2),
      is_removed = is_removed or not_found_count + 1 >= 2,
      not_found_at = now()
  where id = p_video_id
  returning is_removed
$$;

CREATE OR REPLACE FUNCTION "tracking"."note_restricted"("p_video_id" "uuid", "p_reason" "text", "p_at" timestamp with time zone) RETURNS "void"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  update tracking.videos
  set restricted_reason = left(p_reason, 500),
      restricted_at = coalesce(restricted_at, p_at),
      restricted_checked_at = greatest(coalesce(restricted_checked_at, p_at), p_at)
  where id = p_video_id
$$;

CREATE OR REPLACE FUNCTION "tracking"."note_schema_change"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if exists (select 1 from pg_event_trigger_ddl_commands() c where c.schema_name = 'tracking') then
    insert into tracking.data_changes (xact, weight) values (pg_current_xact_id(), 2)
    on conflict (xact) do update set weight = greatest(tracking.data_changes.weight, 2);
    update tracking_cache.lens_generation set gen = gen + 1;
  end if;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."note_schema_drop"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if exists (select 1 from pg_event_trigger_dropped_objects() o where o.schema_name = 'tracking') then
    insert into tracking.data_changes (xact, weight) values (pg_current_xact_id(), 2)
    on conflict (xact) do update set weight = greatest(tracking.data_changes.weight, 2);
    update tracking_cache.lens_generation set gen = gen + 1;
  end if;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."own_read_source"("p_source" "tracking"."data_source") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select p_source::text in ('public', 'scrapecreators', 'ig_graph', 'tiktok_display')
$$;

-- No SET search_path on payout_read_context and payout_reads: a SET clause
-- stops Postgres inlining a SQL function, and payout_views_at (which sets an
-- empty search_path) calls them per video and day; inlined, its reads use
-- the snapshot index, and not inlined they ran 17 times slower on the demo
-- data (1,128 video-days: 19 ms against 340 ms). Both
-- run with the caller's rights and name every table with its schema, and
-- anon, authenticated and service_role cannot create objects in any schema.
CREATE OR REPLACE FUNCTION "tracking"."payout_read_context"("p_video_id" "uuid") RETURNS TABLE("video_id" "uuid", "platform" "tracking"."platform", "is_ig" boolean, "basis" "text", "xid" "text", "xchecked" timestamp with time zone, "restricted" boolean, "prefer_import" boolean, "run_from" timestamp with time zone, "run_xacts" bigint[])
    LANGUAGE "sql" STABLE
    AS $$
  select
    v.id,
    v.platform,
    (v.platform = 'instagram'),
    coalesce(a.views_basis, 'unverified'),
    v.crosspost_external_id,
    v.crosspost_checked_at,
    (v.restricted_at is not null),
    false,
    w.first_at,
    w.xacts
  from tracking.videos v
  left join tracking.creator_accounts a on a.id = v.account_id
  cross join tracking.pending_run_writes() w
  where v.id = p_video_id
$$;

SET default_tablespace = '';

SET default_table_access_method = "heap";

-- video_snapshots is created among the functions: the ones after it return
-- its row type.
CREATE TABLE IF NOT EXISTS "tracking"."video_snapshots" (
    "id" bigint NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "video_id" "uuid" NOT NULL,
    "captured_at" timestamp with time zone NOT NULL,
    "source" "tracking"."data_source" NOT NULL,
    "views" bigint,
    "views_ig_only" bigint,
    "likes" bigint,
    "comments" bigint,
    "shares" bigint,
    "saves" bigint,
    "reach" bigint,
    "payload_hash" "text",
    "inserted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "likes_ig_only" bigint,
    "comments_ig_only" bigint,
    CONSTRAINT "video_snapshots_comments_check" CHECK (("comments" >= 0)),
    CONSTRAINT "video_snapshots_comments_ig_only_check" CHECK (("comments_ig_only" >= 0)),
    CONSTRAINT "video_snapshots_likes_check" CHECK (("likes" >= 0)),
    CONSTRAINT "video_snapshots_likes_ig_only_check" CHECK (("likes_ig_only" >= 0)),
    CONSTRAINT "video_snapshots_reach_check" CHECK (("reach" >= 0)),
    CONSTRAINT "video_snapshots_saves_check" CHECK (("saves" >= 0)),
    CONSTRAINT "video_snapshots_shares_check" CHECK (("shares" >= 0)),
    CONSTRAINT "video_snapshots_views_check" CHECK (("views" >= 0)),
    CONSTRAINT "video_snapshots_views_ig_only_check" CHECK (("views_ig_only" >= 0))
);

CREATE OR REPLACE FUNCTION "tracking"."payout_reads"("p_video_id" "uuid", "p_is_ig" boolean, "p_basis" "text", "p_xid" "text", "p_xchecked" timestamp with time zone, "p_prefer_import" boolean, "p_run_from" timestamp with time zone, "p_run_xacts" bigint[]) RETURNS SETOF "tracking"."video_snapshots"
    LANGUAGE "sql" STABLE
    AS $$
  select s.*
  from tracking.video_snapshots s
  where s.video_id = p_video_id and s.views is not null
    and not (p_is_ig and s.source = 'scrapecreators' and (
      p_basis = 'unverified'
      or (p_basis = 'combined' and p_xid is null and p_xchecked is null)
      or (p_basis = 'combined' and p_xid is not null and s.views = s.views_ig_only)))
    and not (p_prefer_import and s.source <> 'imported')
    and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id)
    and not (s.inserted_at >= p_run_from and s.xmin::text::bigint = any(p_run_xacts))
$$;

CREATE OR REPLACE FUNCTION "tracking"."payout_views_at"("p_video_ids" "uuid"[], "p_days" "date"[], "p_today" "date" DEFAULT (("now"() AT TIME ZONE 'utc'::"text"))::"date") RETURNS TABLE("video_id" "uuid", "day" "date", "views" bigint, "method" "text", "source" "tracking"."data_source", "captured_at" timestamp with time zone)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with pairs as (
    select
      x.video_id, x.day,
      c.platform, c.is_ig, c.basis, c.xid, c.xchecked, c.restricted, c.prefer_import,
      least((x.day + 1)::timestamp at time zone 'utc', (p_today + 1)::timestamp at time zone 'utc') as day_end,
      (p_today + 1)::timestamp at time zone 'utc' as today_end,
      c.run_from, c.run_xacts
    from unnest(p_video_ids, p_days) as x(video_id, day)
    cross join lateral tracking.payout_read_context(x.video_id) c
  ),
  sides as (
    select
      p.video_id, p.day, p.restricted,
      prev.views as p_views, prev.source as p_source, prev.captured_at as p_at, pd.d as p_day,
      nxt.views as n_views, nxt.source as n_source, nxt.captured_at as n_at, nd.d as n_day
    from pairs p
    -- The last day on or before the day with a reading, and that day's reading.
    left join lateral (
      select (s.captured_at at time zone 'utc')::date as d
      from tracking.payout_reads(p.video_id, p.is_ig, p.basis, p.xid, p.xchecked, p.prefer_import, p.run_from, p.run_xacts) s
      where s.captured_at < p.day_end
      order by s.captured_at desc
      limit 1
    ) pd on true
    left join lateral (
      select s.views, s.source, s.captured_at
      from tracking.payout_reads(p.video_id, p.is_ig, p.basis, p.xid, p.xchecked, p.prefer_import, p.run_from, p.run_xacts) s
      where s.captured_at >= pd.d::timestamp at time zone 'utc'
        and s.captured_at < least((pd.d + 1)::timestamp at time zone 'utc', p.day_end)
      order by (s.source = 'imported') desc,
        tracking.tiktok_read_rounded(p.platform, s.source, s.views),
        s.captured_at desc, s.id desc
      limit 1
    ) prev on true
    -- The first later day with a reading, and that day's reading.
    left join lateral (
      select (s.captured_at at time zone 'utc')::date as d
      from tracking.payout_reads(p.video_id, p.is_ig, p.basis, p.xid, p.xchecked, p.prefer_import, p.run_from, p.run_xacts) s
      where s.captured_at >= (p.day + 1)::timestamp at time zone 'utc' and s.captured_at < p.today_end
      order by s.captured_at
      limit 1
    ) nd on true
    left join lateral (
      select s.views, s.source, s.captured_at
      from tracking.payout_reads(p.video_id, p.is_ig, p.basis, p.xid, p.xchecked, p.prefer_import, p.run_from, p.run_xacts) s
      where s.captured_at >= nd.d::timestamp at time zone 'utc'
        and s.captured_at < least((nd.d + 1)::timestamp at time zone 'utc', p.today_end)
      order by (s.source = 'imported') desc,
        tracking.tiktok_read_rounded(p.platform, s.source, s.views),
        s.captured_at desc, s.id desc
      limit 1
    ) nxt on true
  )
  select
    s.video_id,
    s.day,
    case
      when s.stale then null
      when s.p_at is null then s.n_views
      when s.p_day = s.day or s.n_at is null then s.p_views
      else floor(s.p_views + (s.n_views - s.p_views)::numeric * (s.day - s.p_day) / (s.n_day - s.p_day))::bigint
    end,
    case
      when s.stale or (s.p_at is null and s.n_at is null) then 'missing'
      when s.p_at is null then 'backfill'
      when s.p_day = s.day then 'snapshot'
      when s.n_at is null then 'carried'
      else 'interpolated'
    end,
    case when s.stale then null when s.p_at is null then s.n_source when s.p_day = s.day or s.n_at is null then s.p_source end,
    case when s.stale then null when s.p_at is null then s.n_at when s.p_day = s.day or s.n_at is null then s.p_at end
  from (
    -- A restricted video has no reading carried forward: with no
    -- read on the day and none after it, its count is missing, not the last
    -- read before the restriction held over the days nobody could read it.
    -- Nor is it drawn across a gap of more than 2 days between two readings:
    -- a straight line over the days nobody read it is not a reading either.
    select x.*, (x.restricted and x.p_at is not null and x.p_day <> x.day
                 and (x.n_at is null or x.n_day - x.p_day > 2)) as stale
    from sides x
  ) s
$$;

CREATE OR REPLACE FUNCTION "tracking"."pending_run_writes"() RETURNS TABLE("first_at" timestamp with time zone, "xacts" bigint[])
    LANGUAGE "sql" STABLE SECURITY DEFINER ROWS 1
    SET "search_path" TO ''
    AS $$
  select min(m.first_at),
         coalesce(array_agg(m.xact::text::bigint & 4294967295)
                    filter (where not exists (select 1 from tracking.data_changes c where c.xact = m.xact)),
                  '{}')
  from tracking_cache.deferred_marks m
  -- Run marks carry no workspace: they time every collector run on the
  -- database. Only the server (service_role, or the database owner in a
  -- direct session) reads them. A signed-in user, workspace owners included,
  -- gets none, so its own payout_views_at counts every committed reading, as
  -- its table reads do.
  where current_setting('role') = 'service_role'
     or (current_setting('role') = 'none' and session_user::text in ('postgres', 'supabase_admin'))
$$;

CREATE OR REPLACE FUNCTION "tracking"."prune_api_cache"() RETURNS bigint
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with v as (select tracking.data_version() as version, tracking.run_base_version() as base),
  gone as (
    delete from tracking_cache.responses r using v
    where ((r.version < v.version - 1
            or (r.version = v.version - 1 and r.key like '~%' and r.key not like '~run%'))
           and not (v.base is not null and r.version >= v.base and r.key not like '~%'))
       or r.created_at < now() - interval '1 day'
    returning 1
  )
  select count(*) from gone
$$;

CREATE OR REPLACE FUNCTION "tracking"."removed_videos_probe_due"("p_workspace_id" "uuid", "p_platform" "tracking"."platform") RETURNS TABLE("video_id" "uuid")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  -- Removed videos the collectors read again: one read at most every 20
  -- hours each (the last 404 sets not_found_at), and only while the bonus
  -- window of the workspace's program (the oldest group, 30 days without
  -- one) is open. A 404 is not always for good; a read with views clears
  -- is_removed (snapshot_read_checks), so a post that comes back is read on
  -- its payout day again.
  select v.id
  from tracking.videos v
  where v.workspace_id = p_workspace_id and v.platform = p_platform and v.is_removed
    and (v.not_found_at is null or v.not_found_at < now() - interval '20 hours')
    and coalesce(v.vendor_upload_day, (v.uploaded_at at time zone 'utc')::date)
        + coalesce((select g.bonus_window_days from tracking.creator_groups g
                    where g.workspace_id = p_workspace_id
                    order by g.created_at limit 1), 30)
        >= (now() at time zone 'utc')::date
$$;

CREATE OR REPLACE FUNCTION "tracking"."rollup_video_daily"("p_video_id" "uuid", "p_today" "date" DEFAULT (("now"() AT TIME ZONE 'utc'::"text"))::"date") RETURNS integer
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_written integer;
begin
  -- Nothing of this video counts any more (all its own reads are excluded and
  -- it has no imported reading): its daily rows keep no views. Rows stay.
  if not exists (
    select 1
    from tracking.video_snapshots s
    join tracking.videos v on v.id = s.video_id
    left join tracking.creator_accounts a on a.id = v.account_id
    where s.video_id = p_video_id
      and (case
             when v.platform = 'instagram' and s.source = 'scrapecreators' and a.views_basis = 'combined'
               and a.crosspost_profile_id is not null
               and v.crosspost_external_id is null and v.crosspost_checked_at is null
             then coalesce(s.views, s.views_ig_only)
             else s.views
           end) is not null
      and s.captured_at < (p_today + 1)::timestamp at time zone 'utc'
      and not (
        v.platform = 'instagram' and s.source = 'scrapecreators' and (
          coalesce(a.views_basis, 'unverified') = 'unverified'
          or (a.views_basis = 'combined' and a.crosspost_profile_id is null
              and v.crosspost_external_id is null and v.crosspost_checked_at is null)
          or (a.views_basis = 'combined' and v.crosspost_external_id is not null and s.views = s.views_ig_only)
        )
      )
      and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id)
  ) then
    update tracking.video_daily
    set views = null, likes = null, comments = null, shares = null, saves = null, views_ig_only = null,
        views_gained = null, likes_gained = null, comments_gained = null,
        shares_gained = null, saves_gained = null, computed_at = now()
    where video_id = p_video_id
      and (views, likes, comments, shares, saves, views_ig_only)
        is distinct from (null::bigint, null::bigint, null::bigint, null::bigint, null::bigint, null::bigint);
    get diagnostics v_written = row_count;
    return v_written;
  end if;

  with vid as (
    select v.id, v.workspace_id, v.platform, (v.uploaded_at at time zone 'utc')::date as upload_day,
      coalesce(a.views_basis, 'unverified') as views_basis,
      v.crosspost_external_id, v.crosspost_checked_at,
      a.crosspost_profile_id is not null as has_profile,
      -- A reel whose Facebook pair is not settled yet: our reads count
      -- Instagram alone until it is.
      (v.platform = 'instagram' and a.views_basis = 'combined' and a.crosspost_profile_id is not null
        and v.crosspost_external_id is null and v.crosspost_checked_at is null) as ig_pending
    from tracking.videos v
    left join tracking.creator_accounts a on a.id = v.account_id
    where v.id = p_video_id
  ),
  -- Imported history reads run above the platform's count by a constant per
  -- video (lens_offsets); shares and saves are stored on the platform's
  -- basis, so a day series never steps down where our own reads take over.
  off as (
    select o.shares, o.saves from vid, tracking.lens_offsets(vid.workspace_id, array[vid.id]) o
  ),
  reads as (
    select s.id, s.video_id, s.captured_at, s.source,
      case when h.history and s.shares is not null then greatest(s.shares - coalesce((select off.shares from off), 0), 0) else s.shares end as shares,
      case when h.history and s.saves is not null then greatest(s.saves - coalesce((select off.saves from off), 0), 0) else s.saves end as saves,
      case when vid.ig_pending and s.source = 'scrapecreators' then coalesce(s.views, s.views_ig_only) else s.views end as views,
      case when vid.ig_pending and s.source = 'scrapecreators' then coalesce(s.likes, s.likes_ig_only) else s.likes end as likes,
      case when vid.ig_pending and s.source = 'scrapecreators' then coalesce(s.comments, s.comments_ig_only) else s.comments end as comments,
      s.views_ig_only as raw_ig_only
    from tracking.video_snapshots s
    cross join vid
    -- A history read as lens_rebased takes one: an imported reading stamped
    -- 23:59:59.999 from Aug 6, not the day's day-30 reading. A video with no
    -- offset (or no offset for the metric) keeps its counts.
    cross join lateral (
      select s.source = 'imported' and vid.platform <> 'instagram'
        and (s.captured_at at time zone 'utc')::time = '23:59:59.999'
        and s.captured_at >= timestamptz '2026-08-06T00:00:00Z'
        and exists (select 1 from off)
        and not exists (select 1 from tracking.video_snapshots z where z.video_id = s.video_id and z.source = 'imported'
          and z.captured_at = date_trunc('day', s.captured_at at time zone 'utc') at time zone 'utc' and z.views = s.views)
        as history
    ) h
    where s.video_id = vid.id
      and s.captured_at < (p_today + 1)::timestamp at time zone 'utc'
      -- Our own Instagram reads count only where they are complete (see top).
      and not (
        vid.platform = 'instagram' and s.source = 'scrapecreators' and (
          vid.views_basis = 'unverified'
          or (vid.views_basis = 'combined' and not vid.has_profile
              and vid.crosspost_external_id is null and vid.crosspost_checked_at is null)
          or (vid.views_basis = 'combined' and vid.crosspost_external_id is not null and s.views = s.views_ig_only)
        )
      )
      and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s.id)
  ),
  known as (
    select distinct on ((s.captured_at at time zone 'utc')::date)
      (s.captured_at at time zone 'utc')::date as day,
      s.id as snapshot_id,
      s.captured_at,
      s.views,
      -- A reading without likes or comments (a views-only daily pull) takes
      -- them from the day's latest accepted reading that has them.
      coalesce(s.likes, (
        select s2.likes from reads s2
        where s2.likes is not null
          and s2.captured_at >= ((s.captured_at at time zone 'utc')::date)::timestamp at time zone 'utc'
          and s2.captured_at < ((s.captured_at at time zone 'utc')::date + 1)::timestamp at time zone 'utc'
          and not tracking.rounded_read_superseded(s2.video_id, vid.platform, s2.source, s2.views, (p_today + 1)::timestamp at time zone 'utc')
        order by s2.captured_at desc, s2.id desc
        limit 1
      )) as likes,
      coalesce(s.comments, (
        select s2.comments from reads s2
        where s2.comments is not null
          and s2.captured_at >= ((s.captured_at at time zone 'utc')::date)::timestamp at time zone 'utc'
          and s2.captured_at < ((s.captured_at at time zone 'utc')::date + 1)::timestamp at time zone 'utc'
          and not tracking.rounded_read_superseded(s2.video_id, vid.platform, s2.source, s2.views, (p_today + 1)::timestamp at time zone 'utc')
        order by s2.captured_at desc, s2.id desc
        limit 1
      )) as comments,
      case when vid.platform = 'instagram' and s.source = 'imported' then null else s.shares end as shares,
      case when vid.platform = 'instagram' and s.source = 'imported' then null else s.saves end as saves,
      -- Instagram's own count of this reading. A reading without it
      -- (an imported reading) takes the day's latest own read that has it,
      -- also one the basis keeps out of views (an unverified account's).
      case
        when vid.platform <> 'instagram' then null
        when vid.views_basis = 'instagram_only' then s.views
        else coalesce(s.raw_ig_only, (
          select s3.views_ig_only from tracking.video_snapshots s3
          where s3.video_id = s.video_id and s3.views_ig_only is not null
            and s3.source in ('scrapecreators', 'ig_graph')
            and s3.captured_at >= ((s.captured_at at time zone 'utc')::date)::timestamp at time zone 'utc'
            and s3.captured_at < least(((s.captured_at at time zone 'utc')::date + 1)::timestamp at time zone 'utc',
                                       (p_today + 1)::timestamp at time zone 'utc')
            and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = s3.id)
          order by s3.captured_at desc, s3.id desc
          limit 1
        ))
      end as views_ig_only
    from reads s, vid
    where s.views is not null
      -- A rounded public TikTok read gives way to any exact read.
      and not tracking.rounded_read_superseded(s.video_id, vid.platform, s.source, s.views, (p_today + 1)::timestamp at time zone 'utc')
    order by (s.captured_at at time zone 'utc')::date, s.captured_at desc, s.id desc
  ),
  days as (
    select g::date as day
    from vid,
      generate_series(
        least(vid.upload_day, (select min(day) from known)),
        p_today,
        interval '1 day'
      ) g
    where exists (select 1 from known)
  ),
  filled as (
    select
      d.day,
      case
        when p.day is null then 'backfill'
        when p.day = d.day then 'snapshot'
        when n.day is null then 'carried'
        else 'interpolated'
      end as method,
      p.day as p_day, n.day as n_day,
      p.snapshot_id as p_snap, p.captured_at as p_at,
      n.snapshot_id as n_snap, n.captured_at as n_at,
      p.views as p_views, p.likes as p_likes, p.comments as p_comments, p.shares as p_shares, p.saves as p_saves,
      p.views_ig_only as p_ig,
      n.views as n_views, n.likes as n_likes, n.comments as n_comments, n.shares as n_shares, n.saves as n_saves,
      n.views_ig_only as n_ig
    from days d
    left join lateral (
      select * from known k where k.day <= d.day order by k.day desc limit 1
    ) p on true
    left join lateral (
      select * from known k where k.day > d.day order by k.day limit 1
    ) n on true
  ),
  valued as (
    select
      f.day,
      f.method,
      case f.method when 'backfill' then f.n_snap when 'interpolated' then null else f.p_snap end as snapshot_id,
      case f.method when 'backfill' then f.n_at when 'interpolated' then null else f.p_at end as captured_at,
      case f.method
        when 'backfill' then f.n_views
        when 'interpolated' then floor(f.p_views + (f.n_views - f.p_views)::numeric * (f.day - f.p_day) / (f.n_day - f.p_day))::bigint
        else f.p_views end as views,
      case f.method
        when 'backfill' then f.n_likes
        when 'interpolated' then floor(f.p_likes + (f.n_likes - f.p_likes)::numeric * (f.day - f.p_day) / (f.n_day - f.p_day))::bigint
        else f.p_likes end as likes,
      case f.method
        when 'backfill' then f.n_comments
        when 'interpolated' then floor(f.p_comments + (f.n_comments - f.p_comments)::numeric * (f.day - f.p_day) / (f.n_day - f.p_day))::bigint
        else f.p_comments end as comments,
      case f.method
        when 'backfill' then f.n_shares
        when 'interpolated' then floor(f.p_shares + (f.n_shares - f.p_shares)::numeric * (f.day - f.p_day) / (f.n_day - f.p_day))::bigint
        else f.p_shares end as shares,
      case f.method
        when 'backfill' then f.n_saves
        when 'interpolated' then floor(f.p_saves + (f.n_saves - f.p_saves)::numeric * (f.day - f.p_day) / (f.n_day - f.p_day))::bigint
        else f.p_saves end as saves,
      case f.method
        when 'backfill' then f.n_ig
        when 'interpolated' then floor(f.p_ig + (f.n_ig - f.p_ig)::numeric * (f.day - f.p_day) / (f.n_day - f.p_day))::bigint
        else f.p_ig end as views_ig_only
    from filled f
  ),
  -- The upload day's gain is its whole count (the day before reads 0).
  gained as (
    select
      x.*,
      coalesce(x.views - lag(x.views) over w, case when x.day = vid.upload_day then x.views end) as views_gained,
      coalesce(x.likes - lag(x.likes) over w, case when x.day = vid.upload_day then x.likes end) as likes_gained,
      coalesce(x.comments - lag(x.comments) over w, case when x.day = vid.upload_day then x.comments end) as comments_gained,
      coalesce(x.shares - lag(x.shares) over w, case when x.day = vid.upload_day then x.shares end) as shares_gained,
      coalesce(x.saves - lag(x.saves) over w, case when x.day = vid.upload_day then x.saves end) as saves_gained
    from valued x, vid
    window w as (order by x.day)
  )
  insert into tracking.video_daily as t (
    workspace_id, video_id, day, snapshot_id, captured_at, method,
    views, likes, comments, shares, saves, views_ig_only,
    views_gained, likes_gained, comments_gained, shares_gained, saves_gained, computed_at
  )
  select
    vid.workspace_id, vid.id, g.day, g.snapshot_id, g.captured_at, g.method,
    g.views, g.likes, g.comments, g.shares, g.saves, g.views_ig_only,
    g.views_gained, g.likes_gained, g.comments_gained, g.shares_gained, g.saves_gained, now()
  from gained g, vid
  on conflict (video_id, day) do update set
    snapshot_id = excluded.snapshot_id,
    captured_at = excluded.captured_at,
    method = excluded.method,
    views = excluded.views,
    likes = excluded.likes,
    comments = excluded.comments,
    shares = excluded.shares,
    saves = excluded.saves,
    views_ig_only = excluded.views_ig_only,
    views_gained = excluded.views_gained,
    likes_gained = excluded.likes_gained,
    comments_gained = excluded.comments_gained,
    shares_gained = excluded.shares_gained,
    saves_gained = excluded.saves_gained,
    computed_at = excluded.computed_at
  where (t.snapshot_id, t.captured_at, t.method, t.views, t.likes, t.comments, t.shares, t.saves, t.views_ig_only,
         t.views_gained, t.likes_gained, t.comments_gained, t.shares_gained, t.saves_gained)
    is distinct from
        (excluded.snapshot_id, excluded.captured_at, excluded.method, excluded.views, excluded.likes,
         excluded.comments, excluded.shares, excluded.saves, excluded.views_ig_only, excluded.views_gained,
         excluded.likes_gained, excluded.comments_gained, excluded.shares_gained, excluded.saves_gained);

  get diagnostics v_written = row_count;
  return v_written;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."rollup_workspace_daily"("p_workspace_id" "uuid", "p_today" "date" DEFAULT (("now"() AT TIME ZONE 'utc'::"text"))::"date", "p_video_ids" "uuid"[] DEFAULT NULL::"uuid"[]) RETURNS integer
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_id uuid;
  v_total integer := 0;
begin
  for v_id in
    select id from tracking.videos
    where workspace_id = p_workspace_id and (p_video_ids is null or id = any (p_video_ids))
    order by id
  loop
    v_total := v_total + tracking.rollup_video_daily(v_id, p_today);
  end loop;
  return v_total;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."rounded_read_superseded"("p_video_id" "uuid", "p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint, "p_before" timestamp with time zone) RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select p_platform = 'tiktok' and p_source = 'public' and coalesce(p_views, 0) >= 1000000
    and exists (
      select 1 from tracking.video_snapshots e
      where e.video_id = p_video_id and e.source <> 'public' and e.views is not null
        and e.captured_at < p_before
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = e.id)
    )
$$;

CREATE OR REPLACE FUNCTION "tracking"."rows_at_key"("p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select '~rows-at|' || encode(sha256(convert_to(
    array_to_string(p_video_ids, ',', '-') || '|'
      || coalesce((select string_agg(coalesce(to_char(d, 'YYYY-MM-DD'), '-'), ',' order by i)
                   from unnest(p_days) with ordinality as x(d, i)), ''),
    'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION "tracking"."run_base_version"() RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select (select coalesce(sum(c.weight), 0) from tracking.data_changes c where c.changed_at < m.first_at)::bigint
  from (select min(d.first_at) as first_at from tracking_cache.deferred_marks d) m
  where m.first_at is not null
$$;

CREATE OR REPLACE FUNCTION "tracking"."run_cache_prefix"("p_at" timestamp with time zone) RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select '~run' || lpad(floor(extract(epoch from p_at) / 60)::bigint::text, 10, '0') || '|'
$$;

CREATE OR REPLACE FUNCTION "tracking"."run_marks_pending"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (select 1 from tracking_cache.deferred_marks)
$$;

CREATE OR REPLACE FUNCTION "tracking"."save_creator"("p_workspace_id" "uuid", "p_creator_id" "uuid", "p_name" "text", "p_group_id" "uuid", "p_account_ids" "uuid"[], "p_offboard" boolean, "p_move_accounts" boolean DEFAULT false) RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_ids uuid[] := coalesce(p_account_ids, '{}');
  v_unknown uuid;
  v_taken text;
  v_id uuid;
begin
  -- The roster write behind POST /api/v1/creators, run by the server after
  -- it has checked the caller is an owner. It checks everything before it
  -- writes, and as one function its writes land together or not at all.
  select x into v_unknown from unnest(v_ids) x
  where not exists (select 1 from tracking.creator_accounts a
                    where a.workspace_id = p_workspace_id and a.id = x)
  limit 1;
  if v_unknown is not null then
    raise exception 'unknown account %', v_unknown using errcode = 'PT400';
  end if;
  if p_creator_id is not null and not exists (
    select 1 from tracking.creators c where c.workspace_id = p_workspace_id and c.id = p_creator_id
  ) then
    raise exception 'creator not found' using errcode = 'PT404';
  end if;
  -- The ledger pays an account's posts to the creator it is linked to now,
  -- so taking another creator's account moves its past posts too: it is
  -- done only when the caller asks for it.
  if not coalesce(p_move_accounts, false) then
    select string_agg(format('@%s (%s) is linked to %s', a.handle, a.platform, c.name), '; '
                      order by a.handle, a.platform)
    into v_taken
    from tracking.creator_accounts a
    join tracking.creators c on c.id = a.creator_id
    where a.workspace_id = p_workspace_id and a.id = any(v_ids)
      and a.creator_id is distinct from p_creator_id;
    if v_taken is not null then
      raise exception '%', v_taken using errcode = 'PT409';
    end if;
  end if;

  if p_creator_id is null then
    insert into tracking.creators (workspace_id, name, group_id, offboarded_at)
    values (p_workspace_id, p_name, p_group_id, case when p_offboard then now() end)
    returning id into v_id;
  else
    -- offboarded_at is the only off-board flag; status is left alone.
    update tracking.creators
    set name = p_name,
        group_id = p_group_id,
        offboarded_at = case when p_offboard is null then offboarded_at
                             when p_offboard then now() end
    where workspace_id = p_workspace_id and id = p_creator_id
    returning id into v_id;
  end if;

  -- Linked accounts: exactly the ones given. Accounts and their videos stay tracked either way.
  update tracking.creator_accounts set creator_id = null
  where workspace_id = p_workspace_id and creator_id = v_id and id <> all(v_ids);
  update tracking.creator_accounts set creator_id = v_id
  where workspace_id = p_workspace_id and id = any(v_ids) and creator_id is distinct from v_id;
  return v_id;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."shared_read_store"("p_workspace_id" "uuid", "p_version" bigint, "p_key" "text", "p_body" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_base bigint := tracking.run_base_version();
begin
  if p_version <> tracking.data_version() or v_base is not null then
    return;
  end if;
  delete from tracking_cache.responses
  where workspace_id = p_workspace_id
    and (version < p_version - 1
         or (version = p_version - 1 and key like '~%' and key not like '~run%'));
  if (select count(*) from tracking_cache.responses
      where workspace_id = p_workspace_id and version = p_version and key like '~%') >= 1000 then
    return;
  end if;
  insert into tracking_cache.responses (workspace_id, version, key, body)
  values (p_workspace_id, p_version, p_key, p_body)
  on conflict do nothing;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."snapshot_exclusion_workspace"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  select s.workspace_id into new.workspace_id from tracking.video_snapshots s where s.id = new.snapshot_id;
  return new;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."snapshot_read_checks"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into tracking.snapshot_exclusions (workspace_id, snapshot_id, reason)
  select n.workspace_id, n.id, 'zeroed TikTok page read after views above 0'
  from new_rows n
  join tracking.videos v on v.id = n.video_id
  where v.platform = 'tiktok' and n.source = 'public' and n.views = 0
    and (
      select p.views from tracking.video_snapshots p
      where p.video_id = n.video_id and p.views is not null and p.id <> n.id
        and p.captured_at <= n.captured_at
        and not exists (select 1 from tracking.snapshot_exclusions x where x.snapshot_id = p.id)
      order by p.captured_at desc, p.id desc
      limit 1
    ) > 0
  on conflict (snapshot_id) do nothing;

  -- A read of ours with views ends a run of 404s, and brings back a video
  -- they marked removed: the post is up again.
  update tracking.videos v
  set not_found_count = 0, is_removed = false
  where (v.not_found_count > 0 or v.is_removed)
    and v.id in (
      select n.video_id from new_rows n
      where coalesce(n.views, n.views_ig_only) is not null and n.source <> 'imported'
    );
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."sweep_deferred_marks"() RETURNS bigint
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select tracking.end_dead_run_marks(null, false)
$$;

CREATE OR REPLACE FUNCTION "tracking"."tiktok_read_rounded"("p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint) RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(p_platform = 'tiktok' and p_source = 'public' and p_views >= 10000 and p_views % 100 = 0, false)
$$;

CREATE OR REPLACE FUNCTION "tracking"."touch_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  new.updated_at = now();
  return new;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."tracked_workspaces"() RETURNS SETOF "uuid"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select distinct workspace_id from tracking.creator_accounts
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_catalog"("p_workspace_id" "uuid") RETURNS TABLE("id" "uuid", "platform" "tracking"."platform", "account_id" "uuid", "handle" "text", "url" "text", "caption" "text", "uploaded_at" timestamp with time zone, "duration_seconds" numeric, "sound" "text", "tracking_mode" "text", "is_removed" boolean, "is_private" boolean, "is_hidden" boolean, "first_seen_at" timestamp with time zone, "last_captured_at" timestamp with time zone, "collection_ids" "uuid"[], "thumbnail_source_url" "text", "thumbnail_path" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select
    v.id, v.platform, v.account_id, a.handle, v.url, v.caption, v.uploaded_at, v.duration_seconds,
    v.sound, v.tracking_mode, v.is_removed, v.is_private, v.is_hidden, v.first_seen_at,
    (select max(s.captured_at) from tracking.video_snapshots s where s.video_id = v.id),
    tracking.video_collection_ids(v.id),
    v.thumbnail_source_url, v.thumbnail_path
  from tracking.videos v
  left join tracking.creator_accounts a on a.id = v.account_id
  where v.workspace_id = p_workspace_id
  order by v.id
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_catalog_base"("p_workspace_id" "uuid") RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_gen bigint := (select g.gen from tracking_cache.lens_generation g);
  v_base tracking_cache.catalog_base;
  v_body text;
begin
  select * into v_base from tracking_cache.catalog_base b where b.workspace_id = p_workspace_id;
  if v_base.generation = v_gen
     and (v_base.stored_at > now() - interval '10 minutes'
          or not pg_try_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|catalog-base', 75))) then
    return v_base.body::json;
  end if;
  v_body := tracking.video_catalog_since(p_workspace_id, null, null)::text;
  insert into tracking_cache.catalog_base (workspace_id, generation, body)
  values (p_workspace_id, (v_body::json->>'generation')::bigint, v_body)
  on conflict (workspace_id) do update
    set generation = excluded.generation, stored_at = now(), body = excluded.body;
  return v_body::json;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_catalog_json"("p_workspace_id" "uuid") RETURNS json
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(json_agg(c order by c.id), '[]'::json)
  from tracking.video_catalog_page(p_workspace_id, null, null) c
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_catalog_page"("p_workspace_id" "uuid", "p_after" "uuid", "p_limit" integer) RETURNS TABLE("id" "uuid", "platform" "tracking"."platform", "account_id" "uuid", "handle" "text", "url" "text", "caption" "text", "uploaded_at" timestamp with time zone, "duration_seconds" numeric, "sound" "text", "tracking_mode" "text", "is_removed" boolean, "is_private" boolean, "is_hidden" boolean, "first_seen_at" timestamp with time zone, "last_captured_at" timestamp with time zone, "collection_ids" "uuid"[], "thumbnail_source_url" "text", "thumbnail_path" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select
    v.id, v.platform, v.account_id, a.handle, v.url, v.caption, v.uploaded_at, v.duration_seconds,
    v.sound, v.tracking_mode, v.is_removed, v.is_private, v.is_hidden, v.first_seen_at,
    (select max(s.captured_at) from tracking.video_snapshots s where s.video_id = v.id),
    tracking.video_collection_ids(v.id),
    v.thumbnail_source_url, v.thumbnail_path
  from tracking.videos v
  left join tracking.creator_accounts a on a.id = v.account_id
  where v.workspace_id = p_workspace_id and (p_after is null or v.id > p_after)
  order by v.id
  limit p_limit
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_catalog_shared"("p_workspace_id" "uuid") RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint := tracking.data_version();
  v_key text := '~catalog';
  v_body text;
begin
  -- Never waits here (a waiting call holds one of PostgREST's few
  -- connections): while another caller computes, answer null and let the
  -- API ask again.
  if not pg_try_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || v_version || '|' || v_key, 66)) then
    return null;
  end if;
  -- Each statement reads anew: a body the lock holder just committed is seen.
  select r.body into v_body from tracking_cache.responses r
  where r.workspace_id = p_workspace_id and r.version = v_version and r.key = v_key;
  if v_body is null then
    v_body := tracking.video_catalog_json(p_workspace_id)::text;
    perform tracking.shared_read_store(p_workspace_id, v_version, v_key, v_body);
  end if;
  return v_body::json;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_catalog_since"("p_workspace_id" "uuid", "p_generation" bigint, "p_since" "xid8") RETURNS json
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  -- In a stable function every statement reads this one snapshot.
  v_next xid8 := pg_snapshot_xmin(pg_current_snapshot());
  v_gen bigint := (select g.gen from tracking_cache.lens_generation g);
  -- A since past every transaction id this database has handed out (after a
  -- point-in-time restore or a failover, ids can go backwards): read in full.
  v_full boolean := p_since is null or p_generation is distinct from v_gen
    or p_since > pg_snapshot_xmax(pg_current_snapshot());
  v_ids uuid[];
  v_read uuid[];
begin
  if not v_full then
    with m as (
      select m.kind, m.id from tracking_cache.catalog_marks m
      where m.workspace_id = p_workspace_id and m.xact >= p_since
    )
    select
      coalesce(array_agg(distinct x.id) filter (where not x.read), '{}'),
      coalesce(array_agg(distinct x.id), '{}')
    into v_ids, v_read
    from (
      select m.id, m.kind = 'read' as read from m where m.kind in ('video', 'read')
      union all
      select v.id, false from m join tracking.videos v on v.account_id = m.id
      where m.kind = 'account'
      union all
      select ci.video_id, false from m join tracking.collection_items ci on ci.collection_id = m.id
      where m.kind = 'collection'
      union all
      select v.id, false from m
      join tracking.collection_accounts ca on ca.collection_id = m.id
      join tracking.videos v on v.account_id = ca.account_id
      where m.kind = 'collection'
    ) x;
  end if;
  return json_build_object(
    'generation', v_gen,
    'since', v_next::text,
    'full', v_full,
    'rows', (
      select coalesce(json_agg(c order by c.id), '[]'::json)
      from (
        select
          v.id, v.platform, v.account_id, a.handle, v.url, v.caption, v.uploaded_at,
          v.duration_seconds, v.sound, v.tracking_mode, v.is_removed, v.is_private, v.is_hidden,
          v.first_seen_at, tracking.video_collection_ids(v.id) as collection_ids,
          v.thumbnail_source_url, v.thumbnail_path
        from tracking.videos v
        left join tracking.creator_accounts a on a.id = v.account_id
        where v.workspace_id = p_workspace_id and (v_full or v.id = any(v_ids))
      ) c
    ),
    'removed', case when v_full then '[]'::json else (
      select coalesce(json_agg(x.id order by x.id), '[]'::json)
      from unnest(v_ids) x(id)
      where not exists (select 1 from tracking.videos v where v.id = x.id and v.workspace_id = p_workspace_id)
    ) end,
    'reads', tracking.video_reads_of(p_workspace_id, case when v_full then null else v_read end),
    -- The snapshot every statement here read: the reads above are
    -- exactly the ones it sees, so a check can read the database as of it,
    -- and the data version that snapshot sees, so the check knows the reads
    -- are the current version's and not an older body's.
    'snapshot', pg_current_snapshot()::text,
    'version', tracking.data_version()::text
  );
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_collection_ids"("p_video_id" "uuid") RETURNS "uuid"[]
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(array_agg(distinct x.id order by x.id), '{}')
  from (
    select ci.collection_id as id
    from tracking.collection_items ci
    join tracking.collections c on c.id = ci.collection_id and c.deleted_at is null
    where ci.video_id = p_video_id and ci.removed_at is null
    union
    select ca.collection_id
    from tracking.videos v
    join tracking.collection_accounts ca on ca.account_id = v.account_id and ca.removed_at is null
    join tracking.collections c on c.id = ca.collection_id and c.deleted_at is null
    where v.id = p_video_id
  ) x
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_own_reads"("p_workspace_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(jsonb_object_agg(v.id, r.at), '{}'::jsonb)
  from tracking.videos v
  cross join lateral (
    select s.captured_at as at
    from tracking.video_snapshots s
    where s.video_id = v.id
      and s.source in ('public', 'scrapecreators', 'ig_graph', 'tiktok_display')
    order by s.captured_at desc
    limit 1
  ) r
  where v.workspace_id = p_workspace_id
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_reads_of"("p_workspace_id" "uuid", "p_ids" "uuid"[]) RETURNS json
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select coalesce(json_object_agg(
    x.id,
    case when x.anyr is null then null
         when x.own is not distinct from x.anyr then to_json(x.own)
         else json_build_array(x.own, x.anyr) end
    order by x.id
  ), '{}'::json)
  from (
    select v.id, r.own_at as own, r.any_at as anyr
    from tracking.videos v
    left join tracking_cache.video_reads r on r.video_id = v.id
    where v.workspace_id = p_workspace_id and (p_ids is null or v.id = any(p_ids))
  ) x
  where x.anyr is not null or p_ids is not null
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_reads_recompute"("p_ids" "uuid"[]) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  delete from tracking_cache.video_reads where video_id = any(p_ids);
  insert into tracking_cache.video_reads (video_id, workspace_id, own_at, any_at)
  select s.video_id, min(s.workspace_id::text)::uuid,
    max(s.captured_at) filter (where tracking.own_read_source(s.source)), max(s.captured_at)
  from tracking.video_snapshots s
  where s.video_id = any(p_ids)
  group by s.video_id
  order by 1;
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_reads_truncate"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  delete from tracking_cache.video_reads;
  update tracking_cache.lens_generation set gen = gen + 1;
  return null;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS TABLE("video_id" "uuid", "at_day" "date", "day" "date", "method" "text", "views" bigint, "likes" bigint, "comments" bigint, "shares" bigint, "saves" bigint, "views_ig_only" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select p.video_id, p.at_day, r.day, r.method, r.views, r.likes, r.comments, r.shares, r.saves, r.views_ig_only
  from unnest(p_video_ids, p_days) as p(video_id, at_day)
  cross join lateral (
    select d.day, d.method, d.views, d.likes, d.comments, d.shares, d.saves, d.views_ig_only
    from tracking.video_daily d
    join tracking.videos vv on vv.id = d.video_id
    where d.video_id = p.video_id and d.workspace_id = p_workspace_id and d.day <= p.at_day
      and (vv.uploaded_at is null or d.day >= (vv.uploaded_at at time zone 'utc')::date)
    order by d.day desc
    limit 1
  ) r
$$;

CREATE OR REPLACE FUNCTION "tracking"."video_rows_at_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version bigint := tracking.data_version();
  v_key text := tracking.rows_at_key(p_video_ids, p_days);
  v_body text;
begin
  -- Never waits here (a waiting call holds one of PostgREST's few
  -- connections): while another caller computes, answer null and let the
  -- API ask again.
  if not pg_try_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || v_version || '|' || v_key, 66)) then
    return null;
  end if;
  select r.body into v_body from tracking_cache.responses r
  where r.workspace_id = p_workspace_id and r.version = v_version and r.key = v_key;
  if v_body is null then
    select coalesce(json_agg(t), '[]'::json)::text into v_body
    from tracking.video_rows_at(p_workspace_id, p_video_ids, p_days) t;
    perform tracking.shared_read_store(p_workspace_id, v_version, v_key, v_body);
  end if;
  return v_body::json;
end
$$;

CREATE OR REPLACE FUNCTION "tracking"."videos_without_own_read"("p_workspace_id" "uuid", "p_platform" "tracking"."platform") RETURNS TABLE("video_id" "uuid")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select v.id
  from tracking.videos v
  where v.workspace_id = p_workspace_id
    and v.platform = p_platform
    and not v.is_removed
    and not exists (
      select 1 from tracking.video_snapshots s
      where s.video_id = v.id
        and s.source in ('public', 'scrapecreators', 'ig_graph', 'tiktok_display')
        and s.views is not null
    )
$$;

-- Tables and views
CREATE TABLE IF NOT EXISTS "public"."workspace_members" (
    "workspace_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role" "public"."workspace_role" DEFAULT 'member'::"public"."workspace_role" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

CREATE TABLE IF NOT EXISTS "public"."workspaces" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "created_by" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "onboarding_completed_at" timestamp with time zone,
    "logo_url" "text",
    "timezone" "text" DEFAULT 'UTC'::"text" NOT NULL
);

CREATE TABLE IF NOT EXISTS "tracking"."account_snapshots" (
    "id" bigint NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "account_id" "uuid" NOT NULL,
    "captured_at" timestamp with time zone NOT NULL,
    "source" "tracking"."data_source" NOT NULL,
    "followers" bigint,
    "following" bigint,
    "post_count" bigint,
    "likes_total" bigint,
    "inserted_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "tracking"."account_snapshots" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "tracking"."account_snapshots_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "tracking"."collection_accounts" (
    "workspace_id" "uuid" NOT NULL,
    "collection_id" "uuid" NOT NULL,
    "account_id" "uuid" NOT NULL,
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "removed_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "tracking"."collection_items" (
    "workspace_id" "uuid" NOT NULL,
    "collection_id" "uuid" NOT NULL,
    "video_id" "uuid" NOT NULL,
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "removed_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "tracking"."collections" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "deleted_at" timestamp with time zone,
    CONSTRAINT "collections_name_check" CHECK (("btrim"("name") <> ''::"text")),
    CONSTRAINT "collections_name_format" CHECK (("name" ~ '^[A-Za-z0-9_-]([A-Za-z0-9 _-]*[A-Za-z0-9_-])?$'::"text"))
);

CREATE TABLE IF NOT EXISTS "tracking"."creator_accounts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "creator_id" "uuid",
    "platform" "tracking"."platform" NOT NULL,
    "handle" "text" NOT NULL,
    "external_id" "text",
    "source" "tracking"."data_source" DEFAULT 'public'::"tracking"."data_source" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "tracking_started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "crosspost_profile_id" "text",
    "crosspost_profile_url" "text",
    "crosspost_checked_at" timestamp with time zone,
    "views_basis" "text" DEFAULT 'unverified'::"text" NOT NULL,
    "views_basis_note" "text",
    "paused_reason" "text",
    CONSTRAINT "creator_accounts_handle_check" CHECK (("btrim"("handle") <> ''::"text")),
    CONSTRAINT "creator_accounts_paused_reason_check" CHECK (("paused_reason" = 'cap'::"text")),
    CONSTRAINT "creator_accounts_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'paused'::"text", 'archived'::"text"]))),
    CONSTRAINT "creator_accounts_views_basis_check" CHECK (("views_basis" = ANY (ARRAY['combined'::"text", 'instagram_only'::"text", 'unverified'::"text"])))
);

CREATE TABLE IF NOT EXISTS "tracking"."creator_groups" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "currency" "text" DEFAULT 'USD'::"text" NOT NULL,
    "posted_on_or_after" "date",
    "bonus_window_days" integer DEFAULT 30 NOT NULL,
    "milestones" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "creator_groups_bonus_window_days_check" CHECK ((("bonus_window_days" >= 1) AND ("bonus_window_days" <= 365))),
    CONSTRAINT "creator_groups_currency_check" CHECK (("currency" ~ '^[A-Z]{3}$'::"text")),
    CONSTRAINT "creator_groups_milestones_check" CHECK ((("jsonb_typeof"("milestones") = 'array'::"text") AND ("jsonb_array_length"("milestones") <= 9))),
    CONSTRAINT "creator_groups_name_check" CHECK (("btrim"("name") <> ''::"text"))
);

CREATE TABLE IF NOT EXISTS "tracking"."creators" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "pay_terms" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "group_id" "uuid",
    "offboarded_at" timestamp with time zone,
    CONSTRAINT "creators_name_check" CHECK (("btrim"("name") <> ''::"text")),
    CONSTRAINT "creators_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'paused'::"text", 'archived'::"text"])))
);

CREATE TABLE IF NOT EXISTS "tracking"."data_changes" (
    "xact" "xid8" NOT NULL,
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "weight" bigint DEFAULT 1 NOT NULL,
    CONSTRAINT "data_changes_weight_check" CHECK (("weight" > 0))
);

CREATE TABLE IF NOT EXISTS "tracking"."video_daily" (
    "workspace_id" "uuid" NOT NULL,
    "video_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "snapshot_id" bigint,
    "captured_at" timestamp with time zone,
    "views" bigint,
    "likes" bigint,
    "comments" bigint,
    "shares" bigint,
    "saves" bigint,
    "views_gained" bigint,
    "likes_gained" bigint,
    "comments_gained" bigint,
    "shares_gained" bigint,
    "saves_gained" bigint,
    "computed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "method" "text" DEFAULT 'snapshot'::"text" NOT NULL,
    "views_ig_only" bigint,
    CONSTRAINT "video_daily_method_check" CHECK (("method" = ANY (ARRAY['snapshot'::"text", 'backfill'::"text", 'interpolated'::"text", 'carried'::"text"]))),
    CONSTRAINT "video_daily_source_snapshot" CHECK ((("method" = 'interpolated'::"text") OR (("snapshot_id" IS NOT NULL) AND ("captured_at" IS NOT NULL))))
);

CREATE TABLE IF NOT EXISTS "tracking"."videos" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "account_id" "uuid",
    "platform" "tracking"."platform" NOT NULL,
    "external_id" "text" NOT NULL,
    "url" "text" NOT NULL,
    "uploaded_at" timestamp with time zone,
    "caption" "text",
    "duration_seconds" numeric,
    "sound" "text",
    "is_removed" boolean DEFAULT false NOT NULL,
    "is_private" boolean DEFAULT false NOT NULL,
    "is_hidden" boolean DEFAULT false NOT NULL,
    "first_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tracking_mode" "text" DEFAULT 'account'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "thumbnail_source_url" "text",
    "thumbnail_path" "text",
    "thumbnail_cached_at" timestamp with time zone,
    "crosspost_external_id" "text",
    "crosspost_checked_at" timestamp with time zone,
    "public_miss_reason" "text",
    "public_miss_at" timestamp with time zone,
    "vendor_upload_day" "date",
    "not_found_count" smallint DEFAULT 0 NOT NULL,
    "not_found_at" timestamp with time zone,
    "restricted_reason" "text",
    "restricted_at" timestamp with time zone,
    "restricted_checked_at" timestamp with time zone,
    CONSTRAINT "videos_tracking_mode_check" CHECK (("tracking_mode" = ANY (ARRAY['account'::"text", 'single'::"text"])))
);

CREATE OR REPLACE VIEW "tracking"."org_daily" WITH ("security_invoker"='true') AS
 SELECT "d"."workspace_id",
    "d"."day",
    "v"."platform",
    "count"(*) AS "videos",
    "sum"("d"."views") AS "views",
    "sum"("d"."views_gained") AS "views_gained",
    "sum"("d"."likes_gained") AS "likes_gained",
    "sum"("d"."comments_gained") AS "comments_gained"
   FROM ("tracking"."video_daily" "d"
     JOIN "tracking"."videos" "v" ON (("v"."id" = "d"."video_id")))
  WHERE (("v"."uploaded_at" IS NULL) OR ("d"."day" >= (("v"."uploaded_at" AT TIME ZONE 'utc'::"text"))::"date"))
  GROUP BY "d"."workspace_id", "d"."day", "v"."platform";

CREATE TABLE IF NOT EXISTS "tracking"."org_views_series" (
    "workspace_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "granularity" "text" NOT NULL,
    "source" "tracking"."data_source" DEFAULT 'imported'::"tracking"."data_source" NOT NULL,
    "views_gained" bigint NOT NULL,
    "likes_gained" bigint NOT NULL,
    "comments_gained" bigint NOT NULL,
    "shares_gained" bigint NOT NULL,
    "saves_gained" bigint NOT NULL,
    "posts" integer NOT NULL,
    "cum_views" bigint NOT NULL,
    "inserted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "org_views_series_granularity_check" CHECK (("granularity" = ANY (ARRAY['daily'::"text", 'weekly'::"text"])))
);

CREATE TABLE IF NOT EXISTS "tracking"."payout_lines" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "period_id" "uuid" NOT NULL,
    "creator_id" "uuid" NOT NULL,
    "video_id" "uuid",
    "kind" "text" NOT NULL,
    "views" bigint,
    "rate_cents" numeric,
    "amount_cents" bigint NOT NULL,
    "memo" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "payout_lines_kind_check" CHECK (("kind" = ANY (ARRAY['base'::"text", 'bonus_tier'::"text", 'cpm'::"text", 'top_video_bonus'::"text", 'adjustment'::"text"])))
);

CREATE TABLE IF NOT EXISTS "tracking"."payout_periods" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "starts_on" "date" NOT NULL,
    "ends_on" "date" NOT NULL,
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "payout_periods_check" CHECK (("ends_on" >= "starts_on")),
    CONSTRAINT "payout_periods_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'final'::"text", 'paid'::"text"])))
);

CREATE TABLE IF NOT EXISTS "tracking"."snapshot_exclusions" (
    "snapshot_id" bigint NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "reason" "text" NOT NULL,
    "excluded_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

CREATE TABLE IF NOT EXISTS "tracking"."sync_runs" (
    "id" bigint NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "job" "text" NOT NULL,
    "source" "tracking"."data_source",
    "status" "text" DEFAULT 'running'::"text" NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "heartbeat_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "finished_at" timestamp with time zone,
    "accounts_seen" integer DEFAULT 0 NOT NULL,
    "videos_seen" integer DEFAULT 0 NOT NULL,
    "snapshots_written" integer DEFAULT 0 NOT NULL,
    "error_count" integer DEFAULT 0 NOT NULL,
    "errors" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "credits_used" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "sync_runs_status_check" CHECK (("status" = ANY (ARRAY['running'::"text", 'ok'::"text", 'partial'::"text", 'failed'::"text"])))
);

ALTER TABLE "tracking"."sync_runs" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "tracking"."sync_runs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE "tracking"."video_snapshots" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "tracking"."video_snapshots_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE UNLOGGED TABLE "tracking_cache"."catalog_base" (
    "workspace_id" "uuid" NOT NULL,
    "generation" bigint NOT NULL,
    "stored_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "body" "text" NOT NULL
);

CREATE TABLE IF NOT EXISTS "tracking_cache"."catalog_marks" (
    "workspace_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "id" "uuid" NOT NULL,
    "xact" "xid8" NOT NULL,
    CONSTRAINT "catalog_marks_kind_check" CHECK (("kind" = ANY (ARRAY['video'::"text", 'account'::"text", 'collection'::"text", 'read'::"text"])))
);

CREATE TABLE IF NOT EXISTS "tracking_cache"."collector_runs" (
    "run_id" "uuid" NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "beat_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "finished_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "tracking_cache"."deferred_marks" (
    "xact" "xid8" NOT NULL,
    "run_id" "uuid" NOT NULL,
    "first_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

CREATE UNLOGGED TABLE "tracking_cache"."lens_dirty" (
    "video_id" "uuid" NOT NULL,
    "gen" bigint DEFAULT 1 NOT NULL
);

CREATE TABLE IF NOT EXISTS "tracking_cache"."lens_generation" (
    "one" boolean DEFAULT true NOT NULL,
    "gen" bigint NOT NULL,
    CONSTRAINT "lens_generation_one_check" CHECK ("one")
);

CREATE UNLOGGED TABLE "tracking_cache"."lens_rows" (
    "video_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "method" "text",
    "views" bigint,
    "likes" bigint,
    "comments" bigint,
    "shares" bigint,
    "saves" bigint
);

CREATE UNLOGGED TABLE "tracking_cache"."lens_videos" (
    "video_id" "uuid" NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "gen" bigint NOT NULL,
    "has_offset" boolean NOT NULL,
    "stored_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

CREATE TABLE IF NOT EXISTS "tracking_cache"."responses" (
    "workspace_id" "uuid" NOT NULL,
    "version" bigint NOT NULL,
    "key" "text" NOT NULL,
    "body" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

CREATE TABLE IF NOT EXISTS "tracking_cache"."video_reads" (
    "video_id" "uuid" NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "own_at" timestamp with time zone,
    "any_at" timestamp with time zone NOT NULL
);

-- Defaults, keys and constraints
ALTER TABLE ONLY "public"."workspace_members"
    ADD CONSTRAINT "workspace_members_pkey" PRIMARY KEY ("workspace_id", "user_id");

ALTER TABLE ONLY "public"."workspaces"
    ADD CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."account_snapshots"
    ADD CONSTRAINT "account_snapshots_account_id_captured_at_source_key" UNIQUE ("account_id", "captured_at", "source");

ALTER TABLE ONLY "tracking"."account_snapshots"
    ADD CONSTRAINT "account_snapshots_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."collection_accounts"
    ADD CONSTRAINT "collection_accounts_pkey" PRIMARY KEY ("collection_id", "account_id");

ALTER TABLE ONLY "tracking"."collection_items"
    ADD CONSTRAINT "collection_items_pkey" PRIMARY KEY ("collection_id", "video_id");

ALTER TABLE ONLY "tracking"."collections"
    ADD CONSTRAINT "collections_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."collections"
    ADD CONSTRAINT "collections_workspace_id_id_key" UNIQUE ("workspace_id", "id");

ALTER TABLE ONLY "tracking"."creator_accounts"
    ADD CONSTRAINT "creator_accounts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."creator_accounts"
    ADD CONSTRAINT "creator_accounts_workspace_id_id_key" UNIQUE ("workspace_id", "id");

ALTER TABLE ONLY "tracking"."creator_groups"
    ADD CONSTRAINT "creator_groups_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."creator_groups"
    ADD CONSTRAINT "creator_groups_workspace_id_id_key" UNIQUE ("workspace_id", "id");

ALTER TABLE ONLY "tracking"."creators"
    ADD CONSTRAINT "creators_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."creators"
    ADD CONSTRAINT "creators_workspace_id_id_key" UNIQUE ("workspace_id", "id");

ALTER TABLE ONLY "tracking"."data_changes"
    ADD CONSTRAINT "data_changes_pkey" PRIMARY KEY ("xact");

ALTER TABLE ONLY "tracking"."org_views_series"
    ADD CONSTRAINT "org_views_series_pkey" PRIMARY KEY ("workspace_id", "day", "granularity", "source");

ALTER TABLE ONLY "tracking"."payout_lines"
    ADD CONSTRAINT "payout_lines_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."payout_periods"
    ADD CONSTRAINT "payout_periods_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."payout_periods"
    ADD CONSTRAINT "payout_periods_workspace_id_id_key" UNIQUE ("workspace_id", "id");

ALTER TABLE ONLY "tracking"."payout_periods"
    ADD CONSTRAINT "payout_periods_workspace_id_starts_on_ends_on_key" UNIQUE ("workspace_id", "starts_on", "ends_on");

ALTER TABLE ONLY "tracking"."snapshot_exclusions"
    ADD CONSTRAINT "snapshot_exclusions_pkey" PRIMARY KEY ("snapshot_id");

ALTER TABLE ONLY "tracking"."sync_runs"
    ADD CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."video_daily"
    ADD CONSTRAINT "video_daily_pkey" PRIMARY KEY ("video_id", "day");

ALTER TABLE ONLY "tracking"."video_snapshots"
    ADD CONSTRAINT "video_snapshots_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."video_snapshots"
    ADD CONSTRAINT "video_snapshots_video_id_captured_at_source_key" UNIQUE ("video_id", "captured_at", "source");

ALTER TABLE ONLY "tracking"."videos"
    ADD CONSTRAINT "videos_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "tracking"."videos"
    ADD CONSTRAINT "videos_workspace_id_id_key" UNIQUE ("workspace_id", "id");

ALTER TABLE ONLY "tracking"."videos"
    ADD CONSTRAINT "videos_workspace_id_platform_external_id_key" UNIQUE ("workspace_id", "platform", "external_id");

ALTER TABLE ONLY "tracking_cache"."catalog_base"
    ADD CONSTRAINT "catalog_base_pkey" PRIMARY KEY ("workspace_id");

ALTER TABLE ONLY "tracking_cache"."catalog_marks"
    ADD CONSTRAINT "catalog_marks_pkey" PRIMARY KEY ("workspace_id", "kind", "id");

ALTER TABLE ONLY "tracking_cache"."collector_runs"
    ADD CONSTRAINT "collector_runs_pkey" PRIMARY KEY ("run_id");

ALTER TABLE ONLY "tracking_cache"."deferred_marks"
    ADD CONSTRAINT "deferred_marks_pkey" PRIMARY KEY ("xact");

ALTER TABLE ONLY "tracking_cache"."lens_dirty"
    ADD CONSTRAINT "lens_dirty_pkey" PRIMARY KEY ("video_id");

ALTER TABLE ONLY "tracking_cache"."lens_generation"
    ADD CONSTRAINT "lens_generation_pkey" PRIMARY KEY ("one");

ALTER TABLE ONLY "tracking_cache"."lens_rows"
    ADD CONSTRAINT "lens_rows_pkey" PRIMARY KEY ("video_id", "day");

ALTER TABLE ONLY "tracking_cache"."lens_videos"
    ADD CONSTRAINT "lens_videos_pkey" PRIMARY KEY ("video_id");

ALTER TABLE ONLY "tracking_cache"."responses"
    ADD CONSTRAINT "responses_pkey" PRIMARY KEY ("workspace_id", "version", "key");

ALTER TABLE ONLY "tracking_cache"."video_reads"
    ADD CONSTRAINT "video_reads_pkey" PRIMARY KEY ("video_id");

-- Indexes
CREATE INDEX "workspace_members_user_id_idx" ON "public"."workspace_members" USING "btree" ("user_id");

CREATE INDEX "collection_accounts_account_idx" ON "tracking"."collection_accounts" USING "btree" ("account_id");

CREATE INDEX "collection_items_video_idx" ON "tracking"."collection_items" USING "btree" ("video_id");

CREATE UNIQUE INDEX "collections_live_name_key" ON "tracking"."collections" USING "btree" ("workspace_id", "lower"("name")) WHERE ("deleted_at" IS NULL);

CREATE INDEX "creator_accounts_creator_id_idx" ON "tracking"."creator_accounts" USING "btree" ("creator_id");

CREATE UNIQUE INDEX "creator_accounts_external_id_key" ON "tracking"."creator_accounts" USING "btree" ("workspace_id", "platform", "external_id") WHERE ("external_id" IS NOT NULL);

CREATE UNIQUE INDEX "creator_accounts_handle_key" ON "tracking"."creator_accounts" USING "btree" ("workspace_id", "platform", "lower"("handle"));

CREATE UNIQUE INDEX "creator_groups_name_key" ON "tracking"."creator_groups" USING "btree" ("workspace_id", "lower"("name"));

CREATE INDEX "creators_group_id_idx" ON "tracking"."creators" USING "btree" ("group_id");

CREATE INDEX "payout_lines_period_id_creator_id_idx" ON "tracking"."payout_lines" USING "btree" ("period_id", "creator_id");

CREATE INDEX "sync_runs_workspace_id_job_started_at_idx" ON "tracking"."sync_runs" USING "btree" ("workspace_id", "job", "started_at" DESC);

CREATE INDEX "video_daily_workspace_id_day_idx" ON "tracking"."video_daily" USING "btree" ("workspace_id", "day");

CREATE INDEX "video_snapshots_import_latest_idx" ON "tracking"."video_snapshots" USING "btree" ("video_id", "captured_at" DESC) WHERE (("source" = 'imported'::"tracking"."data_source") AND ("views" IS NOT NULL) AND ((("captured_at" AT TIME ZONE 'utc'::"text"))::time without time zone <> ALL (ARRAY['00:00:00'::time without time zone, '23:59:59.999'::time without time zone])));

CREATE INDEX "video_snapshots_video_id_captured_at_idx" ON "tracking"."video_snapshots" USING "btree" ("video_id", "captured_at");

CREATE INDEX "videos_account_id_uploaded_at_idx" ON "tracking"."videos" USING "btree" ("account_id", "uploaded_at" DESC);

CREATE INDEX "videos_thumbnail_pending_idx" ON "tracking"."videos" USING "btree" ("workspace_id") WHERE (("thumbnail_source_url" IS NOT NULL) AND ("thumbnail_path" IS NULL));

CREATE INDEX "catalog_marks_xact_idx" ON "tracking_cache"."catalog_marks" USING "btree" ("workspace_id", "xact");

CREATE INDEX "deferred_marks_run_idx" ON "tracking_cache"."deferred_marks" USING "btree" ("run_id");

-- Triggers
CREATE OR REPLACE TRIGGER "workspace_members_guard" BEFORE DELETE OR UPDATE ON "public"."workspace_members" FOR EACH ROW EXECUTE FUNCTION "public"."workspace_members_guard"();

CREATE OR REPLACE TRIGGER "workspaces_add_owner_member" AFTER INSERT ON "public"."workspaces" FOR EACH ROW EXECUTE FUNCTION "public"."workspaces_add_owner_member"();

CREATE OR REPLACE TRIGGER "workspaces_check_timezone" BEFORE INSERT OR UPDATE OF "timezone" ON "public"."workspaces" FOR EACH ROW EXECUTE FUNCTION "public"."workspaces_check_timezone"();

CREATE OR REPLACE TRIGGER "workspaces_guard_provider_update" BEFORE UPDATE ON "public"."workspaces" FOR EACH ROW EXECUTE FUNCTION "public"."guard_server_managed_columns"('created_by', 'id');

CREATE OR REPLACE TRIGGER "workspaces_set_created_by" BEFORE INSERT ON "public"."workspaces" FOR EACH ROW EXECUTE FUNCTION "public"."workspaces_set_created_by"();

CREATE OR REPLACE TRIGGER "account_snapshots_no_delete" BEFORE DELETE ON "tracking"."account_snapshots" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "account_snapshots_no_truncate" BEFORE TRUNCATE ON "tracking"."account_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "account_snapshots_no_update" BEFORE UPDATE ON "tracking"."account_snapshots" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_update"();

CREATE OR REPLACE TRIGGER "catalog_mark_delete" AFTER DELETE ON "tracking"."collection_accounts" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collection_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_delete";

CREATE OR REPLACE TRIGGER "catalog_mark_delete" AFTER DELETE ON "tracking"."collection_items" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collection_items" ENABLE ALWAYS TRIGGER "catalog_mark_delete";

CREATE OR REPLACE TRIGGER "catalog_mark_delete" AFTER DELETE ON "tracking"."collections" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collections" ENABLE ALWAYS TRIGGER "catalog_mark_delete";

CREATE OR REPLACE TRIGGER "catalog_mark_delete" AFTER DELETE ON "tracking"."creator_accounts" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."creator_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_delete";

CREATE OR REPLACE TRIGGER "catalog_mark_delete" AFTER DELETE ON "tracking"."video_snapshots" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_reads"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "catalog_mark_delete";

CREATE OR REPLACE TRIGGER "catalog_mark_delete" AFTER DELETE ON "tracking"."videos" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "catalog_mark_delete";

CREATE OR REPLACE TRIGGER "catalog_mark_insert" AFTER INSERT ON "tracking"."collection_accounts" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collection_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_insert";

CREATE OR REPLACE TRIGGER "catalog_mark_insert" AFTER INSERT ON "tracking"."collection_items" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collection_items" ENABLE ALWAYS TRIGGER "catalog_mark_insert";

CREATE OR REPLACE TRIGGER "catalog_mark_insert" AFTER INSERT ON "tracking"."collections" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collections" ENABLE ALWAYS TRIGGER "catalog_mark_insert";

CREATE OR REPLACE TRIGGER "catalog_mark_insert" AFTER INSERT ON "tracking"."creator_accounts" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."creator_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_insert";

CREATE OR REPLACE TRIGGER "catalog_mark_insert" AFTER INSERT ON "tracking"."video_snapshots" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_reads"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "catalog_mark_insert";

CREATE OR REPLACE TRIGGER "catalog_mark_insert" AFTER INSERT ON "tracking"."videos" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "catalog_mark_insert";

CREATE OR REPLACE TRIGGER "catalog_mark_truncate" AFTER TRUNCATE ON "tracking"."collection_accounts" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."collection_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_truncate";

CREATE OR REPLACE TRIGGER "catalog_mark_truncate" AFTER TRUNCATE ON "tracking"."collection_items" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."collection_items" ENABLE ALWAYS TRIGGER "catalog_mark_truncate";

CREATE OR REPLACE TRIGGER "catalog_mark_truncate" AFTER TRUNCATE ON "tracking"."collections" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."collections" ENABLE ALWAYS TRIGGER "catalog_mark_truncate";

CREATE OR REPLACE TRIGGER "catalog_mark_truncate" AFTER TRUNCATE ON "tracking"."creator_accounts" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."creator_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_truncate";

CREATE OR REPLACE TRIGGER "catalog_mark_truncate" AFTER TRUNCATE ON "tracking"."video_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."video_reads_truncate"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "catalog_mark_truncate";

CREATE OR REPLACE TRIGGER "catalog_mark_truncate" AFTER TRUNCATE ON "tracking"."videos" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "catalog_mark_truncate";

CREATE OR REPLACE TRIGGER "catalog_mark_update" AFTER UPDATE ON "tracking"."collection_accounts" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collection_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_update";

CREATE OR REPLACE TRIGGER "catalog_mark_update" AFTER UPDATE ON "tracking"."collection_items" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collection_items" ENABLE ALWAYS TRIGGER "catalog_mark_update";

CREATE OR REPLACE TRIGGER "catalog_mark_update" AFTER UPDATE ON "tracking"."collections" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."collections" ENABLE ALWAYS TRIGGER "catalog_mark_update";

CREATE OR REPLACE TRIGGER "catalog_mark_update" AFTER UPDATE ON "tracking"."creator_accounts" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."creator_accounts" ENABLE ALWAYS TRIGGER "catalog_mark_update";

CREATE OR REPLACE TRIGGER "catalog_mark_update" AFTER UPDATE ON "tracking"."video_snapshots" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_reads"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "catalog_mark_update";

CREATE OR REPLACE TRIGGER "catalog_mark_update" AFTER UPDATE ON "tracking"."videos" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."catalog_mark_rows"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "catalog_mark_update";

-- A signed-in session never rewrites what a collection row is: its id, its
-- workspace, or the collection, video or account it links. Removing and
-- re-adding goes through removed_at.
CREATE OR REPLACE TRIGGER "collection_accounts_key_columns" BEFORE UPDATE ON "tracking"."collection_accounts" FOR EACH ROW EXECUTE FUNCTION "public"."guard_server_managed_columns"('workspace_id', 'collection_id', 'account_id');

CREATE OR REPLACE TRIGGER "collection_accounts_no_delete" BEFORE DELETE ON "tracking"."collection_accounts" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "collection_accounts_no_truncate" BEFORE TRUNCATE ON "tracking"."collection_accounts" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "collection_items_key_columns" BEFORE UPDATE ON "tracking"."collection_items" FOR EACH ROW EXECUTE FUNCTION "public"."guard_server_managed_columns"('workspace_id', 'collection_id', 'video_id');

CREATE OR REPLACE TRIGGER "collection_items_no_delete" BEFORE DELETE ON "tracking"."collection_items" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "collection_items_no_truncate" BEFORE TRUNCATE ON "tracking"."collection_items" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "collections_key_columns" BEFORE UPDATE ON "tracking"."collections" FOR EACH ROW EXECUTE FUNCTION "public"."guard_server_managed_columns"('id', 'workspace_id');

CREATE OR REPLACE TRIGGER "collections_no_delete" BEFORE DELETE ON "tracking"."collections" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "collections_no_truncate" BEFORE TRUNCATE ON "tracking"."collections" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "collections_touch" BEFORE UPDATE ON "tracking"."collections" FOR EACH ROW EXECUTE FUNCTION "tracking"."touch_updated_at"();

CREATE OR REPLACE TRIGGER "creator_accounts_collector_columns" BEFORE INSERT OR UPDATE ON "tracking"."creator_accounts" FOR EACH ROW EXECUTE FUNCTION "tracking"."guard_account_collector_columns"();

CREATE OR REPLACE TRIGGER "creator_accounts_no_delete" BEFORE DELETE ON "tracking"."creator_accounts" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "creator_accounts_no_truncate" BEFORE TRUNCATE ON "tracking"."creator_accounts" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "creator_accounts_touch" BEFORE UPDATE ON "tracking"."creator_accounts" FOR EACH ROW EXECUTE FUNCTION "tracking"."touch_updated_at"();

CREATE OR REPLACE TRIGGER "creator_accounts_within_active_cap" BEFORE INSERT OR UPDATE ON "tracking"."creator_accounts" FOR EACH ROW EXECUTE FUNCTION "tracking"."cap_active_accounts"();

CREATE OR REPLACE TRIGGER "creator_groups_touch" BEFORE UPDATE ON "tracking"."creator_groups" FOR EACH ROW EXECUTE FUNCTION "tracking"."touch_updated_at"();

CREATE OR REPLACE TRIGGER "creators_membership_guard" BEFORE INSERT OR UPDATE ON "tracking"."creators" FOR EACH ROW EXECUTE FUNCTION "tracking"."guard_creator_membership"();

CREATE OR REPLACE TRIGGER "creators_no_delete" BEFORE DELETE ON "tracking"."creators" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "creators_no_truncate" BEFORE TRUNCATE ON "tracking"."creators" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "creators_touch" BEFORE UPDATE ON "tracking"."creators" FOR EACH ROW EXECUTE FUNCTION "tracking"."touch_updated_at"();

CREATE OR REPLACE TRIGGER "data_changes_no_truncate" BEFORE TRUNCATE ON "tracking"."data_changes" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "guard_video_thumbnails" BEFORE INSERT OR UPDATE ON "tracking"."videos" FOR EACH ROW EXECUTE FUNCTION "tracking"."guard_video_thumbnails"();

CREATE OR REPLACE TRIGGER "lens_mark_delete" AFTER DELETE ON "tracking"."snapshot_exclusions" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_old"();

ALTER TABLE "tracking"."snapshot_exclusions" ENABLE ALWAYS TRIGGER "lens_mark_delete";

CREATE OR REPLACE TRIGGER "lens_mark_delete" AFTER DELETE ON "tracking"."video_daily" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_old"();

ALTER TABLE "tracking"."video_daily" ENABLE ALWAYS TRIGGER "lens_mark_delete";

CREATE OR REPLACE TRIGGER "lens_mark_delete" AFTER DELETE ON "tracking"."video_snapshots" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_old"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "lens_mark_delete";

CREATE OR REPLACE TRIGGER "lens_mark_delete" AFTER DELETE ON "tracking"."videos" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_old"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "lens_mark_delete";

CREATE OR REPLACE TRIGGER "lens_mark_insert" AFTER INSERT ON "tracking"."snapshot_exclusions" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_new"();

ALTER TABLE "tracking"."snapshot_exclusions" ENABLE ALWAYS TRIGGER "lens_mark_insert";

CREATE OR REPLACE TRIGGER "lens_mark_insert" AFTER INSERT ON "tracking"."video_daily" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_new"();

ALTER TABLE "tracking"."video_daily" ENABLE ALWAYS TRIGGER "lens_mark_insert";

CREATE OR REPLACE TRIGGER "lens_mark_insert" AFTER INSERT ON "tracking"."video_snapshots" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_new"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "lens_mark_insert";

CREATE OR REPLACE TRIGGER "lens_mark_insert" AFTER INSERT ON "tracking"."videos" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_new"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "lens_mark_insert";

CREATE OR REPLACE TRIGGER "lens_mark_truncate" AFTER TRUNCATE ON "tracking"."snapshot_exclusions" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."snapshot_exclusions" ENABLE ALWAYS TRIGGER "lens_mark_truncate";

CREATE OR REPLACE TRIGGER "lens_mark_truncate" AFTER TRUNCATE ON "tracking"."video_daily" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."video_daily" ENABLE ALWAYS TRIGGER "lens_mark_truncate";

CREATE OR REPLACE TRIGGER "lens_mark_truncate" AFTER TRUNCATE ON "tracking"."video_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "lens_mark_truncate";

CREATE OR REPLACE TRIGGER "lens_mark_truncate" AFTER TRUNCATE ON "tracking"."videos" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_all"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "lens_mark_truncate";

CREATE OR REPLACE TRIGGER "lens_mark_update" AFTER UPDATE ON "tracking"."snapshot_exclusions" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_updated"();

ALTER TABLE "tracking"."snapshot_exclusions" ENABLE ALWAYS TRIGGER "lens_mark_update";

CREATE OR REPLACE TRIGGER "lens_mark_update" AFTER UPDATE ON "tracking"."video_daily" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_updated"();

ALTER TABLE "tracking"."video_daily" ENABLE ALWAYS TRIGGER "lens_mark_update";

CREATE OR REPLACE TRIGGER "lens_mark_update" AFTER UPDATE ON "tracking"."video_snapshots" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_updated"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "lens_mark_update";

CREATE OR REPLACE TRIGGER "lens_mark_update" AFTER UPDATE ON "tracking"."videos" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."lens_mark_updated"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "lens_mark_update";

CREATE OR REPLACE TRIGGER "note_count_delete" AFTER DELETE ON "tracking"."videos" REFERENCING OLD TABLE AS "old_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_count_change"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "note_count_delete";

CREATE OR REPLACE TRIGGER "note_count_insert" AFTER INSERT ON "tracking"."videos" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_count_change"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "note_count_insert";

CREATE OR REPLACE TRIGGER "note_count_update" AFTER UPDATE ON "tracking"."videos" REFERENCING OLD TABLE AS "old_rows" NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_count_change"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "note_count_update";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."account_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."account_snapshots" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."collection_accounts" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."collection_accounts" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."collection_items" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."collection_items" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."collections" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."collections" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."creator_accounts" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."creator_accounts" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."creator_groups" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."creator_groups" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."creators" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."creators" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."org_views_series" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."org_views_series" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."payout_lines" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."payout_lines" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."payout_periods" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."payout_periods" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."snapshot_exclusions" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."snapshot_exclusions" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."sync_runs" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."sync_runs" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."video_daily" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."video_daily" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."video_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."video_snapshots" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "note_data_change" AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON "tracking"."videos" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."note_data_change"();

ALTER TABLE "tracking"."videos" ENABLE ALWAYS TRIGGER "note_data_change";

CREATE OR REPLACE TRIGGER "org_views_series_no_delete" BEFORE DELETE ON "tracking"."org_views_series" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "org_views_series_no_truncate" BEFORE TRUNCATE ON "tracking"."org_views_series" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "payout_lines_no_delete" BEFORE DELETE ON "tracking"."payout_lines" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "payout_lines_no_truncate" BEFORE TRUNCATE ON "tracking"."payout_lines" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "payout_periods_no_delete" BEFORE DELETE ON "tracking"."payout_periods" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "payout_periods_no_truncate" BEFORE TRUNCATE ON "tracking"."payout_periods" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "snapshot_exclusions_no_delete" BEFORE DELETE ON "tracking"."snapshot_exclusions" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "snapshot_exclusions_no_truncate" BEFORE TRUNCATE ON "tracking"."snapshot_exclusions" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "snapshot_exclusions_no_update" BEFORE UPDATE ON "tracking"."snapshot_exclusions" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_update"();

CREATE OR REPLACE TRIGGER "snapshot_exclusions_workspace" BEFORE INSERT ON "tracking"."snapshot_exclusions" FOR EACH ROW EXECUTE FUNCTION "tracking"."snapshot_exclusion_workspace"();

CREATE OR REPLACE TRIGGER "snapshot_read_checks" AFTER INSERT ON "tracking"."video_snapshots" REFERENCING NEW TABLE AS "new_rows" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."snapshot_read_checks"();

CREATE OR REPLACE TRIGGER "sync_runs_no_delete" BEFORE DELETE ON "tracking"."sync_runs" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "sync_runs_no_truncate" BEFORE TRUNCATE ON "tracking"."sync_runs" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "video_daily_no_delete" BEFORE DELETE ON "tracking"."video_daily" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "video_daily_no_truncate" BEFORE TRUNCATE ON "tracking"."video_daily" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "video_snapshots_no_delete" BEFORE DELETE ON "tracking"."video_snapshots" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "video_snapshots_no_truncate" BEFORE TRUNCATE ON "tracking"."video_snapshots" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "video_snapshots_no_update" BEFORE UPDATE ON "tracking"."video_snapshots" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_update"();

CREATE OR REPLACE TRIGGER "videos_collector_columns" BEFORE INSERT OR UPDATE ON "tracking"."videos" FOR EACH ROW EXECUTE FUNCTION "tracking"."guard_video_collector_columns"();

CREATE OR REPLACE TRIGGER "videos_no_delete" BEFORE DELETE ON "tracking"."videos" FOR EACH ROW EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "videos_no_truncate" BEFORE TRUNCATE ON "tracking"."videos" FOR EACH STATEMENT EXECUTE FUNCTION "tracking"."forbid_delete"();

CREATE OR REPLACE TRIGGER "videos_touch" BEFORE UPDATE ON "tracking"."videos" FOR EACH ROW EXECUTE FUNCTION "tracking"."touch_updated_at"();

ALTER TABLE ONLY "public"."workspace_members"
    ADD CONSTRAINT "workspace_members_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "tracking"."account_snapshots"
    ADD CONSTRAINT "account_snapshots_workspace_id_account_id_fkey" FOREIGN KEY ("workspace_id", "account_id") REFERENCES "tracking"."creator_accounts"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."collection_accounts"
    ADD CONSTRAINT "collection_accounts_workspace_id_account_id_fkey" FOREIGN KEY ("workspace_id", "account_id") REFERENCES "tracking"."creator_accounts"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."collection_accounts"
    ADD CONSTRAINT "collection_accounts_workspace_id_collection_id_fkey" FOREIGN KEY ("workspace_id", "collection_id") REFERENCES "tracking"."collections"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."collection_items"
    ADD CONSTRAINT "collection_items_workspace_id_collection_id_fkey" FOREIGN KEY ("workspace_id", "collection_id") REFERENCES "tracking"."collections"("workspace_id", "id") ON DELETE CASCADE;

ALTER TABLE ONLY "tracking"."collection_items"
    ADD CONSTRAINT "collection_items_workspace_id_video_id_fkey" FOREIGN KEY ("workspace_id", "video_id") REFERENCES "tracking"."videos"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."collections"
    ADD CONSTRAINT "collections_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."creator_accounts"
    ADD CONSTRAINT "creator_accounts_workspace_id_creator_id_fkey" FOREIGN KEY ("workspace_id", "creator_id") REFERENCES "tracking"."creators"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."creator_accounts"
    ADD CONSTRAINT "creator_accounts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."creator_groups"
    ADD CONSTRAINT "creator_groups_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."creators"
    ADD CONSTRAINT "creators_group_fk" FOREIGN KEY ("workspace_id", "group_id") REFERENCES "tracking"."creator_groups"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."creators"
    ADD CONSTRAINT "creators_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."org_views_series"
    ADD CONSTRAINT "org_views_series_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."payout_lines"
    ADD CONSTRAINT "payout_lines_workspace_id_creator_id_fkey" FOREIGN KEY ("workspace_id", "creator_id") REFERENCES "tracking"."creators"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."payout_lines"
    ADD CONSTRAINT "payout_lines_workspace_id_period_id_fkey" FOREIGN KEY ("workspace_id", "period_id") REFERENCES "tracking"."payout_periods"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."payout_lines"
    ADD CONSTRAINT "payout_lines_workspace_id_video_id_fkey" FOREIGN KEY ("workspace_id", "video_id") REFERENCES "tracking"."videos"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."payout_periods"
    ADD CONSTRAINT "payout_periods_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."snapshot_exclusions"
    ADD CONSTRAINT "snapshot_exclusions_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "tracking"."video_snapshots"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."sync_runs"
    ADD CONSTRAINT "sync_runs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."video_daily"
    ADD CONSTRAINT "video_daily_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "tracking"."video_snapshots"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."video_daily"
    ADD CONSTRAINT "video_daily_workspace_id_video_id_fkey" FOREIGN KEY ("workspace_id", "video_id") REFERENCES "tracking"."videos"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."video_snapshots"
    ADD CONSTRAINT "video_snapshots_workspace_id_video_id_fkey" FOREIGN KEY ("workspace_id", "video_id") REFERENCES "tracking"."videos"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."videos"
    ADD CONSTRAINT "videos_workspace_id_account_id_fkey" FOREIGN KEY ("workspace_id", "account_id") REFERENCES "tracking"."creator_accounts"("workspace_id", "id") ON DELETE RESTRICT;

ALTER TABLE ONLY "tracking"."videos"
    ADD CONSTRAINT "videos_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE RESTRICT;

-- Row-level security
CREATE POLICY "authenticated can create workspace" ON "public"."workspaces" FOR INSERT TO "authenticated" WITH CHECK (("created_by" = "auth"."uid"()));

CREATE POLICY "members can view their members" ON "public"."workspace_members" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members can view workspace" ON "public"."workspaces" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("id"));

CREATE POLICY "owners can delete members" ON "public"."workspace_members" FOR DELETE TO "authenticated" USING ("public"."is_workspace_owner"("workspace_id"));

CREATE POLICY "owners can delete workspace" ON "public"."workspaces" FOR DELETE TO "authenticated" USING ("public"."is_workspace_owner"("id"));

CREATE POLICY "owners can update members" ON "public"."workspace_members" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_owner"("workspace_id")) WITH CHECK ("public"."is_workspace_owner"("workspace_id"));

CREATE POLICY "owners can update workspace" ON "public"."workspaces" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_owner"("id"));

ALTER TABLE "public"."workspace_members" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."workspaces" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."account_snapshots" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."collection_accounts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."collection_items" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."collections" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."creator_accounts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."creator_groups" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."creators" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."data_changes" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members insert collection_accounts" ON "tracking"."collection_accounts" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_workspace_writer"("workspace_id"));

CREATE POLICY "members insert collection_items" ON "tracking"."collection_items" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_workspace_writer"("workspace_id"));

CREATE POLICY "members insert collections" ON "tracking"."collections" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_workspace_writer"("workspace_id"));

-- The roster and who an account pays are the owner's: only an owner adds or
-- edits a creator (name, pay_terms, notes) or links an account to a creator.
-- Members track videos and accounts and stop accounts through the API, which
-- writes with the service role; no signed-in user writes a video.
CREATE POLICY "owners insert creators" ON "tracking"."creators" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_workspace_owner"("workspace_id"));

CREATE POLICY "members read account_snapshots" ON "tracking"."account_snapshots" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read collection_accounts" ON "tracking"."collection_accounts" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read collection_items" ON "tracking"."collection_items" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read collections" ON "tracking"."collections" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read creator_accounts" ON "tracking"."creator_accounts" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read creator_groups" ON "tracking"."creator_groups" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read creators" ON "tracking"."creators" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read org_views_series" ON "tracking"."org_views_series" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read payout_lines" ON "tracking"."payout_lines" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read payout_periods" ON "tracking"."payout_periods" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read snapshot_exclusions" ON "tracking"."snapshot_exclusions" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read sync_runs" ON "tracking"."sync_runs" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read video_daily" ON "tracking"."video_daily" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read video_snapshots" ON "tracking"."video_snapshots" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members read videos" ON "tracking"."videos" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));

CREATE POLICY "members update collection_accounts" ON "tracking"."collection_accounts" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_writer"("workspace_id")) WITH CHECK ("public"."is_workspace_writer"("workspace_id"));

CREATE POLICY "members update collection_items" ON "tracking"."collection_items" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_writer"("workspace_id")) WITH CHECK ("public"."is_workspace_writer"("workspace_id"));

CREATE POLICY "members update collections" ON "tracking"."collections" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_writer"("workspace_id")) WITH CHECK ("public"."is_workspace_writer"("workspace_id"));

CREATE POLICY "owners update creator_accounts" ON "tracking"."creator_accounts" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_owner"("workspace_id")) WITH CHECK ("public"."is_workspace_owner"("workspace_id"));

CREATE POLICY "owners update creators" ON "tracking"."creators" FOR UPDATE TO "authenticated" USING ("public"."is_workspace_owner"("workspace_id")) WITH CHECK ("public"."is_workspace_owner"("workspace_id"));

ALTER TABLE "tracking"."org_views_series" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."payout_lines" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."payout_periods" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."snapshot_exclusions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."sync_runs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."video_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."video_snapshots" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking"."videos" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."catalog_base" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."catalog_marks" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."collector_runs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."deferred_marks" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."lens_dirty" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."lens_generation" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."lens_rows" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."lens_videos" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."responses" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "tracking_cache"."video_reads" ENABLE ROW LEVEL SECURITY;

-- Privileges. Objects created in public pick up Supabase's default grants
-- (everything to anon, authenticated and service_role). Clear those first,
-- so the grants below are exactly the ones this schema intends: anon holds no
-- table privilege, and a signed-in user holds a write privilege only where a
-- policy lets some role use it. Row-level security then decides which rows.
REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM "anon", "authenticated", "service_role";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM "anon", "authenticated", "service_role";
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "public" FROM "anon", "authenticated", "service_role";
REVOKE ALL ON ALL PROCEDURES IN SCHEMA "public" FROM "anon", "authenticated", "service_role";

-- A table or sequence a later migration adds to public starts closed to anon
-- and signed-in users too; that migration grants what its policies need.
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM "anon", "authenticated";

-- Functions start closed too. Postgres lets PUBLIC run every new function,
-- and that default can only be removed for all of the owner's schemas at
-- once: any function this owner creates later, anywhere, runs for no one but
-- its owner until a GRANT names who else may.
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- tracking_cache and tracking.data_changes are for the database's own
-- functions only: no role but the owner holds a privilege on them.
REVOKE ALL ON SCHEMA "tracking_cache" FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA "tracking_cache" FROM PUBLIC;
REVOKE ALL ON TABLE "tracking"."data_changes" FROM PUBLIC;

GRANT USAGE ON SCHEMA "tracking" TO "authenticated";
GRANT USAGE ON SCHEMA "tracking" TO "service_role";

-- No function or procedure in the app's schemas runs for PUBLIC, trigger
-- functions included (a trigger fires without its caller holding EXECUTE).
-- The grants below name every role that calls one.
REVOKE ALL ON ALL ROUTINES IN SCHEMA "public", "tracking", "tracking_cache" FROM PUBLIC;

REVOKE ALL ON FUNCTION "public"."create_workspace_with_owner"("p_workspace_name" "text", "p_load_demo_data" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_workspace_with_owner"("p_workspace_name" "text", "p_load_demo_data" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_workspace_with_owner"("p_workspace_name" "text", "p_load_demo_data" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."guard_server_managed_columns"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."guard_server_managed_columns"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_workspace_member"("_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_workspace_member"("_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."is_workspace_member"("_workspace_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."is_workspace_owner"("_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_workspace_owner"("_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."is_workspace_owner"("_workspace_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."is_workspace_writer"("_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_workspace_writer"("_workspace_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_workspace_writer"("_workspace_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."workspace_members_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."workspace_members_guard"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."workspaces_add_owner_member"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."workspaces_add_owner_member"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."workspaces_check_timezone"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."workspaces_check_timezone"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."workspaces_set_created_by"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."workspaces_set_created_by"() TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."account_catalog"("p_workspace_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."account_catalog"("p_workspace_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."account_catalog"("p_workspace_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."api_cache_get"("p_workspace_id" "uuid", "p_key" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."api_cache_get"("p_workspace_id" "uuid", "p_key" "text") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."api_cache_lookup"("p_workspace_id" "uuid", "p_key" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."api_cache_lookup"("p_workspace_id" "uuid", "p_key" "text") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."api_cache_put"("p_workspace_id" "uuid", "p_version" bigint, "p_key" "text", "p_body" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."api_cache_put"("p_workspace_id" "uuid", "p_version" bigint, "p_key" "text", "p_body" "text") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."beat_run"("p_run" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."beat_run"("p_run" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."begin_run"("p_run" "uuid", "p_dead" "uuid", "p_unregistered_dead" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."begin_run"("p_run" "uuid", "p_dead" "uuid", "p_unregistered_dead" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."catalog_mark_reads"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."catalog_mark_rows"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."clear_restricted"("p_video_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."clear_restricted"("p_video_ids" "uuid"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."compact_data_changes"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."daily_totals_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."daily_totals_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."data_version"() FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."data_version"() TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."day30_reads_due"("p_workspace_id" "uuid", "p_platform" "tracking"."platform", "p_day" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."day30_reads_due"("p_workspace_id" "uuid", "p_platform" "tracking"."platform", "p_day" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."deferring_run"() FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."deferring_run"() TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."deferring_run"() TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."delete_collection"("p_collection_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."delete_collection"("p_collection_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."delete_collection"("p_collection_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."end_dead_run_marks"("p_keep" "uuid", "p_legacy" boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."end_run_marks"("p_run" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."end_run_marks"("p_run" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."finish_run"("p_run" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."finish_run"("p_run" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."forbid_delete"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."forbid_update"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_daily_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_daily_totals_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_daily_totals_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_fresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_fresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_fresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_mark_all"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_mark_new"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_mark_old"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_mark_updated"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_offsets"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_offsets"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_offsets"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_rebased"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_rebased"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_rebased"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_rebased_any"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_rebased_any"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_rebased_any"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_rebased_stored"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_rebased_stored"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_rebased_stored"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_refresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_refresh"("p_workspace_id" "uuid", "p_video_ids" "uuid"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_refresh_batch"("p_limit" integer) FROM PUBLIC;

REVOKE ALL ON PROCEDURE "tracking"."lens_refresh_due"(IN "p_batches" integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_rows_at_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_rows_at_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."lens_store_reader"("p_workspace_id" "uuid") FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."lens_stored_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."lens_stored_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."lens_stored_totals"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."note_count_change"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."note_data_change"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."note_not_found"("p_video_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."note_not_found"("p_video_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."note_restricted"("p_video_id" "uuid", "p_reason" "text", "p_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."note_restricted"("p_video_id" "uuid", "p_reason" "text", "p_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."note_schema_change"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."note_schema_drop"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."own_read_source"("p_source" "tracking"."data_source") FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."payout_read_context"("p_video_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."payout_read_context"("p_video_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."payout_read_context"("p_video_id" "uuid") TO "service_role";

GRANT SELECT ON TABLE "tracking"."video_snapshots" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."video_snapshots" TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."payout_reads"("p_video_id" "uuid", "p_is_ig" boolean, "p_basis" "text", "p_xid" "text", "p_xchecked" timestamp with time zone, "p_prefer_import" boolean, "p_run_from" timestamp with time zone, "p_run_xacts" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."payout_reads"("p_video_id" "uuid", "p_is_ig" boolean, "p_basis" "text", "p_xid" "text", "p_xchecked" timestamp with time zone, "p_prefer_import" boolean, "p_run_from" timestamp with time zone, "p_run_xacts" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."payout_reads"("p_video_id" "uuid", "p_is_ig" boolean, "p_basis" "text", "p_xid" "text", "p_xchecked" timestamp with time zone, "p_prefer_import" boolean, "p_run_from" timestamp with time zone, "p_run_xacts" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."payout_views_at"("p_video_ids" "uuid"[], "p_days" "date"[], "p_today" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."payout_views_at"("p_video_ids" "uuid"[], "p_days" "date"[], "p_today" "date") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."payout_views_at"("p_video_ids" "uuid"[], "p_days" "date"[], "p_today" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."pending_run_writes"() FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."pending_run_writes"() TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."pending_run_writes"() TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."prune_api_cache"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."removed_videos_probe_due"("p_workspace_id" "uuid", "p_platform" "tracking"."platform") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."removed_videos_probe_due"("p_workspace_id" "uuid", "p_platform" "tracking"."platform") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."rollup_video_daily"("p_video_id" "uuid", "p_today" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."rollup_video_daily"("p_video_id" "uuid", "p_today" "date") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."rollup_workspace_daily"("p_workspace_id" "uuid", "p_today" "date", "p_video_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."rollup_workspace_daily"("p_workspace_id" "uuid", "p_today" "date", "p_video_ids" "uuid"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."rounded_read_superseded"("p_video_id" "uuid", "p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint, "p_before" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."rounded_read_superseded"("p_video_id" "uuid", "p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint, "p_before" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."rows_at_key"("p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."run_base_version"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."run_cache_prefix"("p_at" timestamp with time zone) FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."run_marks_pending"() FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."run_marks_pending"() TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."save_creator"("p_workspace_id" "uuid", "p_creator_id" "uuid", "p_name" "text", "p_group_id" "uuid", "p_account_ids" "uuid"[], "p_offboard" boolean, "p_move_accounts" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."save_creator"("p_workspace_id" "uuid", "p_creator_id" "uuid", "p_name" "text", "p_group_id" "uuid", "p_account_ids" "uuid"[], "p_offboard" boolean, "p_move_accounts" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."shared_read_store"("p_workspace_id" "uuid", "p_version" bigint, "p_key" "text", "p_body" "text") FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."snapshot_read_checks"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."sweep_deferred_marks"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."tiktok_read_rounded"("p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."tiktok_read_rounded"("p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."tiktok_read_rounded"("p_platform" "tracking"."platform", "p_source" "tracking"."data_source", "p_views" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."touch_updated_at"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."tracked_workspaces"() FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."tracked_workspaces"() TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_catalog"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_catalog"("p_workspace_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."video_catalog"("p_workspace_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_catalog_base"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_catalog_base"("p_workspace_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_catalog_json"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_catalog_json"("p_workspace_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_catalog_page"("p_workspace_id" "uuid", "p_after" "uuid", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_catalog_page"("p_workspace_id" "uuid", "p_after" "uuid", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."video_catalog_page"("p_workspace_id" "uuid", "p_after" "uuid", "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_catalog_shared"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_catalog_shared"("p_workspace_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_catalog_since"("p_workspace_id" "uuid", "p_generation" bigint, "p_since" "xid8") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_catalog_since"("p_workspace_id" "uuid", "p_generation" bigint, "p_since" "xid8") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_collection_ids"("p_video_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_collection_ids"("p_video_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."video_collection_ids"("p_video_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_own_reads"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_own_reads"("p_workspace_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."video_own_reads"("p_workspace_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_reads_of"("p_workspace_id" "uuid", "p_ids" "uuid"[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."video_reads_recompute"("p_ids" "uuid"[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."video_reads_truncate"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "tracking"."video_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "authenticated";
GRANT ALL ON FUNCTION "tracking"."video_rows_at"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."video_rows_at_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."video_rows_at_shared"("p_workspace_id" "uuid", "p_video_ids" "uuid"[], "p_days" "date"[]) TO "service_role";

REVOKE ALL ON FUNCTION "tracking"."videos_without_own_read"("p_workspace_id" "uuid", "p_platform" "tracking"."platform") FROM PUBLIC;
GRANT ALL ON FUNCTION "tracking"."videos_without_own_read"("p_workspace_id" "uuid", "p_platform" "tracking"."platform") TO "service_role";

-- Table privileges for signed-in users match their policies: a member reads,
-- an owner updates and deletes (rows are added by the API and the workspace
-- triggers). anon holds nothing on any table.
GRANT SELECT,UPDATE,DELETE ON TABLE "public"."workspace_members" TO "authenticated";
GRANT ALL ON TABLE "public"."workspace_members" TO "service_role";

GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE "public"."workspaces" TO "authenticated";
GRANT ALL ON TABLE "public"."workspaces" TO "service_role";

GRANT SELECT ON TABLE "tracking"."account_snapshots" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."account_snapshots" TO "service_role";

GRANT SELECT,USAGE ON SEQUENCE "tracking"."account_snapshots_id_seq" TO "service_role";

GRANT SELECT,INSERT,UPDATE ON TABLE "tracking"."collection_accounts" TO "authenticated";
GRANT SELECT,INSERT,UPDATE ON TABLE "tracking"."collection_accounts" TO "service_role";

GRANT SELECT,INSERT,UPDATE ON TABLE "tracking"."collection_items" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."collection_items" TO "service_role";

GRANT SELECT,INSERT,UPDATE ON TABLE "tracking"."collections" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."collections" TO "service_role";

GRANT SELECT,UPDATE ON TABLE "tracking"."creator_accounts" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."creator_accounts" TO "service_role";

GRANT SELECT ON TABLE "tracking"."creator_groups" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."creator_groups" TO "service_role";

GRANT SELECT,INSERT,UPDATE ON TABLE "tracking"."creators" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."creators" TO "service_role";

GRANT SELECT ON TABLE "tracking"."video_daily" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."video_daily" TO "service_role";

-- Signed-in users read videos and never write them; see
-- tracking.guard_video_collector_columns.
GRANT SELECT ON TABLE "tracking"."videos" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."videos" TO "service_role";

GRANT SELECT ON TABLE "tracking"."org_daily" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."org_daily" TO "service_role";

GRANT SELECT,INSERT,UPDATE ON TABLE "tracking"."org_views_series" TO "service_role";
GRANT SELECT ON TABLE "tracking"."org_views_series" TO "authenticated";

GRANT SELECT ON TABLE "tracking"."payout_lines" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."payout_lines" TO "service_role";

GRANT SELECT ON TABLE "tracking"."payout_periods" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."payout_periods" TO "service_role";

GRANT SELECT ON TABLE "tracking"."snapshot_exclusions" TO "authenticated";
GRANT SELECT,INSERT ON TABLE "tracking"."snapshot_exclusions" TO "service_role";

GRANT SELECT ON TABLE "tracking"."sync_runs" TO "authenticated";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "tracking"."sync_runs" TO "service_role";

GRANT SELECT,USAGE ON SEQUENCE "tracking"."sync_runs_id_seq" TO "service_role";

GRANT SELECT,USAGE ON SEQUENCE "tracking"."video_snapshots_id_seq" TO "service_role";

-- Schema-change marks. A DDL change in the tracking schema bumps the data
-- version and the lens generation, so cached API answers computed by the old
-- SQL are never served under the new. Without the right to create event
-- triggers, a later migration that changes how a read answers must insert its
-- own row into tracking.data_changes.
DO $$
BEGIN
  DROP EVENT TRIGGER IF EXISTS "tracking_note_schema_change";
  CREATE EVENT TRIGGER "tracking_note_schema_change" ON ddl_command_end
    EXECUTE FUNCTION "tracking"."note_schema_change"();
  DROP EVENT TRIGGER IF EXISTS "tracking_note_schema_drop";
  CREATE EVENT TRIGGER "tracking_note_schema_drop" ON sql_drop
    EXECUTE FUNCTION "tracking"."note_schema_drop"();
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'tracking schema event triggers not created: %', SQLERRM;
END
$$;

-- Reference row: the lens store's single generation counter.
INSERT INTO "tracking_cache"."lens_generation" ("gen") VALUES (1) ON CONFLICT DO NOTHING;

-- Storage: video covers copied by the collector. Private; the API hands out
-- short-lived signed links with the service role, so no storage policies.
INSERT INTO "storage"."buckets" ("id", "name", "public")
VALUES ('video-thumbnails', 'video-thumbnails', false)
ON CONFLICT ("id") DO NOTHING;

-- Maintenance jobs. Each runs SQL only; none calls out of the database.
-- cron.schedule replaces a job of the same name, so this is safe to re-run.
SELECT "cron"."schedule"('tracking-compact-data-changes', '17 * * * *', 'select tracking.compact_data_changes()');
SELECT "cron"."schedule"('tracking-prune-api-cache', '23 * * * *', 'select tracking.prune_api_cache()');
SELECT "cron"."schedule"('tracking-lens-refresh', '*/5 * * * *', 'call tracking.lens_refresh_due()');
SELECT "cron"."schedule"('tracking-sweep-run-marks', '*/5 * * * *', 'select tracking.sweep_deferred_marks()');
