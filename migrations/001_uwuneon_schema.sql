-- Never edit this file once it has been run; a change is a new numbered file.
--
-- uwuNeon (neon.uwuapps.org) schema, in the shared uwuapps Supabase project.
-- Paste into the Supabase SQL editor and run. Safe to run again: everything
-- is "if not exists" or "or replace".
--
-- Only the functions in main-site/api use this, with the service role key.
-- Row level security is on with no policies, so other keys read nothing.
--
--   uwuneon_runs         a ranked level the server dealt and started the clock on
--   uwuneon_plays        every finished level a browser sent, already checked
--   uwuneon_replays      short replay links, /r/<id>
--   uwuneon_rate_limits  how often each caller has used an endpoint just now

/* ---- tables ---- */

-- One dealt level, made by /api/run/start.
create table if not exists uwuneon_runs (
  id uuid primary key default gen_random_uuid(),
  client_key text not null,
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard')),
  level int not null check (level between 1 and 99999),
  seed text not null check (seed ~ '^[EMH][1-9][0-9]{0,4}-[A-Z0-9]{4}-[A-Z0-9]{4}$'),
  time_limit_seconds int not null check (time_limit_seconds in (0, 30, 60, 120)),
  used boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists uwuneon_runs_created on uwuneon_runs (created_at);

-- One finished level. The browser makes the id, so a resend finds the first.
-- A ranked level was dealt by the server; an unranked one was played offline
-- and only fills the browser's chain.
create table if not exists uwuneon_plays (
  id uuid primary key,
  client_key text not null,
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard')),
  level int not null check (level between 1 and 99999),
  seed text not null check (seed ~ '^[EMH][1-9][0-9]{0,4}-[A-Z0-9]{4}-[A-Z0-9]{4}$'),
  time_limit_seconds int not null check (time_limit_seconds in (0, 30, 60, 120)),
  run_id uuid unique references uwuneon_runs (id) on delete set null,
  is_ranked boolean not null,
  score int not null check (score >= 0),
  duration_milliseconds int not null check (duration_milliseconds >= 0),
  log jsonb not null,
  -- The server's clock when the level was dealt, for a ranked level.
  started_at timestamptz,
  name text check (name is null or char_length(name) between 1 and 20),
  named_at timestamptz,
  created_at timestamptz not null default now(),
  check ((name is null) = (named_at is null)),
  -- Only ranked levels are ever named.
  check (name is null or is_ranked)
);

-- A browser finishes each level once.
create unique index if not exists uwuneon_plays_chain on uwuneon_plays (client_key, difficulty, level);
create index if not exists uwuneon_plays_name on uwuneon_plays (lower(name)) where name is not null;

-- A stored replay. The size limit is looser than the API's, because the
-- database writes JSON out with extra spaces.
create table if not exists uwuneon_replays (
  id text primary key check (id ~ '^[A-Za-z0-9]{8}$'),
  is_verified boolean not null default false,
  play_id uuid unique references uwuneon_plays (id) on delete set null,
  body jsonb not null check (octet_length(body::text) <= 524288),
  created_at timestamptz not null default now()
);

-- A counter for each caller and endpoint, over a fixed window of time.
create table if not exists uwuneon_rate_limits (
  bucket text primary key,
  window_start timestamptz not null,
  hit_count int not null
);

/* ---- boards: one row per name, ignoring capitals ---- */

-- Each name's best level. Of equal scores the earliest counts.
create or replace view uwuneon_leaderboard_best
with (security_invoker = true) as
select distinct on (lower(name)) name, score, named_at
from uwuneon_plays
where name is not null and is_ranked
order by lower(name), score desc, named_at asc;

-- Every named level added up. The name is shown as it was last written.
create or replace view uwuneon_leaderboard_total
with (security_invoker = true) as
select
  (array_agg(name order by named_at desc))[1] as name,
  sum(score)::bigint as total_score,
  count(*)::int as level_count,
  max(named_at) as last_named_at
from uwuneon_plays
where name is not null and is_ranked
group by lower(name);

-- Each name's highest level in each difficulty.
create or replace view uwuneon_leaderboard_level
with (security_invoker = true) as
select distinct on (difficulty, lower(name)) difficulty, name, level, named_at
from uwuneon_plays
where name is not null and is_ranked
order by difficulty, lower(name), level desc, named_at asc;

alter table uwuneon_runs enable row level security;
alter table uwuneon_plays enable row level security;
alter table uwuneon_replays enable row level security;
alter table uwuneon_rate_limits enable row level security;

/* ---- functions ---- */

-- Counts one use. True while the bucket is within its limit. One statement,
-- so two uses at once cannot both read the old count.
create or replace function uwuneon_hit(p_bucket text, p_window_seconds int, p_most_hits int)
returns boolean
language sql
volatile
set search_path = public, pg_temp
as $$
  insert into uwuneon_rate_limits as limits (bucket, window_start, hit_count)
  values (p_bucket, now(), 1)
  on conflict (bucket) do update set
    window_start = case
      when limits.window_start < now() - make_interval(secs => p_window_seconds) then now()
      else limits.window_start
    end,
    hit_count = case
      when limits.window_start < now() - make_interval(secs => p_window_seconds) then 1
      else limits.hit_count + 1
    end
  returning hit_count <= p_most_hits;
$$;

-- Stores a level the API has checked and scored. The checks that depend on
-- other rows are made here, under a lock.
--
--   ok           stored
--   duplicate    this browser already sent this id; nothing changes
--   notYours     the id belongs to another browser
--   runNotFound, runUsed, expired, mismatch   something wrong with the run
--   levelDone    the chain already has this level
--   levelAhead   the levels before this one are missing
create or replace function uwuneon_record(
  p_id uuid,
  p_client_key text,
  p_difficulty text,
  p_level int,
  p_seed text,
  p_time_limit_seconds int,
  p_run_id uuid,
  p_score int,
  p_duration_milliseconds int,
  p_log jsonb,
  p_lifetime_milliseconds int
)
returns table (status text, score int, is_ranked boolean)
language plpgsql
volatile
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  found_play uwuneon_plays%rowtype;
  found_run uwuneon_runs%rowtype;
  highest_level int;
begin
  -- One level at a time for each browser.
  perform pg_advisory_xact_lock(hashtext('uwuneon_record:' || p_client_key));

  -- Sent before.
  select * into found_play from uwuneon_plays plays where plays.id = p_id;
  if found then
    if found_play.client_key <> p_client_key then
      return query select 'notYours'::text, null::int, null::boolean;
    else
      return query select 'duplicate'::text, found_play.score, found_play.is_ranked;
    end if;
    return;
  end if;

  -- A ranked level must match the run it was dealt as.
  if p_run_id is not null then
    select * into found_run from uwuneon_runs runs
    where runs.id = p_run_id and runs.client_key = p_client_key
    for update;
    if not found then
      return query select 'runNotFound'::text, null::int, null::boolean;
      return;
    end if;
    if found_run.used then
      return query select 'runUsed'::text, null::int, null::boolean;
      return;
    end if;
    if found_run.created_at < now() - make_interval(secs => p_lifetime_milliseconds / 1000.0) then
      return query select 'expired'::text, null::int, null::boolean;
      return;
    end if;
    if found_run.seed <> p_seed or found_run.time_limit_seconds <> p_time_limit_seconds
      or found_run.difficulty <> p_difficulty or found_run.level <> p_level then
      return query select 'mismatch'::text, null::int, null::boolean;
      return;
    end if;
  end if;

  -- The chain takes the next level only.
  select coalesce(max(plays.level), 0) into highest_level
  from uwuneon_plays plays
  where plays.client_key = p_client_key and plays.difficulty = p_difficulty;

  if p_level <= highest_level then
    return query select 'levelDone'::text, null::int, null::boolean;
    return;
  end if;
  if p_level > highest_level + 1 then
    return query select 'levelAhead'::text, null::int, null::boolean;
    return;
  end if;

  if p_run_id is not null then
    update uwuneon_runs runs set used = true where runs.id = p_run_id;
  end if;

  insert into uwuneon_plays (
    id, client_key, difficulty, level, seed, time_limit_seconds, run_id, is_ranked,
    score, duration_milliseconds, log, started_at
  )
  values (
    p_id, p_client_key, p_difficulty, p_level, p_seed, p_time_limit_seconds, p_run_id, p_run_id is not null,
    p_score, p_duration_milliseconds, p_log, found_run.created_at
  );

  return query select 'ok'::text, p_score, p_run_id is not null;
end;
$$;

-- Where a name stands on the three boards. Ranks follow the order the API
-- lists the boards in.
create or replace function uwuneon_standing(p_name text, p_difficulty text)
returns table (
  best_score int,
  best_rank int,
  total_score bigint,
  level_count int,
  total_rank int,
  top_level int,
  top_level_rank int
)
language sql
stable
set search_path = public, pg_temp
as $$
  with best as (
    select name, score,
      row_number() over (order by score desc, named_at asc, name asc)::int as position
    from uwuneon_leaderboard_best
  ),
  total as (
    select name, total_score, level_count,
      row_number() over (order by total_score desc, level_count asc, last_named_at asc, name asc)::int as position
    from uwuneon_leaderboard_total
  ),
  top as (
    select name, level,
      row_number() over (order by level desc, named_at asc, name asc)::int as position
    from uwuneon_leaderboard_level
    where difficulty = p_difficulty
  )
  select best.score, best.position, total.total_score, total.level_count, total.position, top.level, top.position
  from best
  join total on lower(total.name) = lower(best.name)
  left join top on lower(top.name) = lower(best.name)
  where lower(best.name) = lower(p_name);
$$;

-- Puts a recorded level under a name and returns the name's standing.
--
--   ok, alreadyNamed (with the standing of the name it has),
--   notFound, unranked, overlap
create or replace function uwuneon_name(p_id uuid, p_client_key text, p_name text)
returns table (
  status text,
  name text,
  score int,
  best_score int,
  best_rank int,
  total_score bigint,
  level_count int,
  total_rank int,
  top_level int,
  top_level_rank int
)
language plpgsql
volatile
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  found_play uwuneon_plays%rowtype;
  result_status text := 'ok';
  shown_name text := p_name;
begin
  select * into found_play from uwuneon_plays plays
  where plays.id = p_id and plays.client_key = p_client_key
  for update;
  if not found then
    status := 'notFound';
    return next;
    return;
  end if;
  if not found_play.is_ranked then
    status := 'unranked';
    return next;
    return;
  end if;

  if found_play.name is not null then
    result_status := 'alreadyNamed';
    shown_name := found_play.name;
  else
    -- One name at a time, so two levels named together cannot both miss
    -- each other in the overlap check.
    perform pg_advisory_xact_lock(hashtext('uwuneon_name:' || lower(p_name)));

    -- Nobody plays two levels at once.
    if exists (
      select 1 from uwuneon_plays plays
      where plays.name is not null
        and lower(plays.name) = lower(p_name)
        and plays.id <> p_id
        and plays.started_at < found_play.started_at + make_interval(secs => found_play.duration_milliseconds / 1000.0)
        and plays.started_at + make_interval(secs => plays.duration_milliseconds / 1000.0) > found_play.started_at
    ) then
      status := 'overlap';
      return next;
      return;
    end if;

    update uwuneon_plays plays set name = p_name, named_at = clock_timestamp() where plays.id = p_id;
  end if;

  return query
    select result_status, shown_name, found_play.score, standing.best_score, standing.best_rank,
      standing.total_score, standing.level_count, standing.total_rank, standing.top_level, standing.top_level_rank
    from uwuneon_standing(shown_name, found_play.difficulty) standing;
end;
$$;

-- Housekeeping, called now and then: old runs nobody finished and old counters.
create or replace function uwuneon_prune()
returns void
language sql
volatile
set search_path = public, pg_temp
as $$
  delete from uwuneon_runs where not used and created_at < now() - interval '1 day';
  delete from uwuneon_rate_limits where window_start < now() - interval '1 day';
$$;

/* ---- who may use them: the service role only ---- */

revoke all on uwuneon_runs, uwuneon_plays, uwuneon_replays, uwuneon_rate_limits,
  uwuneon_leaderboard_best, uwuneon_leaderboard_total, uwuneon_leaderboard_level
  from public, anon, authenticated;
grant all on uwuneon_runs, uwuneon_plays, uwuneon_replays, uwuneon_rate_limits to service_role;
grant select on uwuneon_leaderboard_best, uwuneon_leaderboard_total, uwuneon_leaderboard_level to service_role;

revoke all on function
  uwuneon_hit(text, int, int),
  uwuneon_record(uuid, text, text, int, text, int, uuid, int, int, jsonb, int),
  uwuneon_standing(text, text),
  uwuneon_name(uuid, text, text),
  uwuneon_prune()
  from public, anon, authenticated;
grant execute on function
  uwuneon_hit(text, int, int),
  uwuneon_record(uuid, text, text, int, text, int, uuid, int, int, jsonb, int),
  uwuneon_standing(text, text),
  uwuneon_name(uuid, text, text),
  uwuneon_prune()
  to service_role;
