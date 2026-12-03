-- 03 HARDENING. Idempotent; run after 00 base, edge-api and role-time. Safe to re-run.
begin;

---------------------------------------------------------------------------------------------------
-- National ID at rest: peppered HMAC hash column. The pepper lives only in the Edge Function secret
-- NATIONAL_ID_PEPPER, so the hash is computed by the function (README: "Hash legacy National IDs").
---------------------------------------------------------------------------------------------------
alter table public.trainees add column if not exists national_id_hash text;
create unique index if not exists trainees_national_id_hash_uidx
  on public.trainees (national_id_hash) where national_id_hash is not null;

-- If national_id was the primary key in an older database, move the key to trainee_id so it can be nulled.
do $$
declare
  pk_name text;
  pk_cols text;
begin
  select c.conname, string_agg(a.attname, ',' order by a.attnum)
    into pk_name, pk_cols
  from pg_constraint c
  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
  where c.conrelid = 'public.trainees'::regclass and c.contype = 'p'
  group by c.conname;
  if pk_cols = 'national_id' then
    execute format('alter table public.trainees drop constraint %I cascade', pk_name);
    alter table public.trainees add primary key (trainee_id);
  end if;
end
$$;

alter table public.trainees alter column national_id drop not null;
alter table public.results_log alter column national_id drop not null;

-- Legacy WPM columns: keep the data, stop requiring it.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'batch_rooms' and column_name = 'target_wpm') then
    alter table public.batch_rooms alter column target_wpm drop not null;
    alter table public.batch_rooms alter column target_wpm drop default;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'trainees' and column_name = 'target_wpm') then
    alter table public.trainees alter column target_wpm drop not null;
    alter table public.trainees alter column target_wpm drop default;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'results_log' and column_name = 'wpm') then
    alter table public.results_log alter column wpm set default 0;
  end if;
end
$$;

-- Plaintext copies on result rows are redundant once trainee_id is filled.
update public.results_log set national_id = null where trainee_id is not null and national_id is not null;

---------------------------------------------------------------------------------------------------
-- Scenario sessions: one open session per trainee, per-turn evidence, finalisation timestamp.
---------------------------------------------------------------------------------------------------
alter table public.scenario_sessions add column if not exists finalized_at timestamptz;

-- Close duplicates before the stricter unique index (keep the newest open session per trainee).
with ranked as (
  select session_id,
         row_number() over (partition by trainee_id order by coalesce(started_at, created_at) desc, created_at desc) as rn
  from public.scenario_sessions
  where status in ('created', 'active')
)
update public.scenario_sessions s
set status = 'abandoned', outcome = 'abandoned',
    anomalous_reason = coalesce(s.anomalous_reason, 'Replaced by a newer session (migration)'),
    updated_at = now()
from ranked
where s.session_id = ranked.session_id and ranked.rn > 1;

drop index if exists public.scenario_sessions_active_trainee_uidx;
create unique index if not exists scenario_sessions_one_open_per_trainee_uidx
  on public.scenario_sessions (trainee_id) where status in ('created', 'active');

create table if not exists public.scenario_turns (
  session_id uuid not null references public.scenario_sessions(session_id) on delete cascade,
  turn_index integer not null check (turn_index between 1 and 4),
  submitted_at timestamptz not null,
  typed_text text not null,
  accuracy numeric not null default 0,
  edit_distance integer not null default 0,
  char_count integer not null default 0,
  elapsed_ms integer not null default 0,
  client_signals jsonb,
  primary key (session_id, turn_index)
);

---------------------------------------------------------------------------------------------------
-- results_log: exactly one row per session, explicit statuses.
---------------------------------------------------------------------------------------------------
-- Keep the oldest row for any session saved twice; the rest lose the session link.
with ranked as (
  select ctid as row_id,
         row_number() over (partition by scenario_session_id order by created_at, ctid) as rn
  from public.results_log
  where scenario_session_id is not null
)
update public.results_log r
set scenario_session_id = null
from ranked
where r.ctid = ranked.row_id and ranked.rn > 1;

create unique index if not exists results_log_scenario_session_uidx
  on public.results_log (scenario_session_id);

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.results_log'::regclass and conname = 'results_log_verification_status_check') then
    alter table public.results_log
      add constraint results_log_verification_status_check
      check (verification_status in ('verified', 'flagged', 'expired', 'anomalous', 'abandoned', 'unknown'));
  end if;
end
$$;

---------------------------------------------------------------------------------------------------
-- Rate limiting that counts FAILED attempts only.
---------------------------------------------------------------------------------------------------
create or replace function public.app_rate_limit_peek(
  p_bucket_hash text, p_window_seconds integer, p_max_failures integer
) returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select attempts < greatest(1, p_max_failures)
    from public.app_login_attempts
    where bucket_hash = p_bucket_hash
      and window_started > now() - make_interval(secs => greatest(1, p_window_seconds))
  ), true);
$$;

create or replace function public.app_rate_limit_fail(
  p_bucket_hash text, p_window_seconds integer
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_window interval := make_interval(secs => greatest(1, p_window_seconds));
begin
  insert into public.app_login_attempts (bucket_hash, window_started, attempts)
  values (p_bucket_hash, v_now, 1)
  on conflict (bucket_hash) do update
  set attempts = case when app_login_attempts.window_started <= v_now - v_window then 1 else app_login_attempts.attempts + 1 end,
      window_started = case when app_login_attempts.window_started <= v_now - v_window then v_now else app_login_attempts.window_started end;
  delete from public.app_login_attempts where window_started < v_now - interval '1 day';
end;
$$;

create or replace function public.app_rate_limit_reset(p_bucket_hash text) returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.app_login_attempts where bucket_hash = p_bucket_hash;
$$;

revoke all on function public.app_rate_limit_peek(text, integer, integer) from public, anon, authenticated;
revoke all on function public.app_rate_limit_fail(text, integer) from public, anon, authenticated;
revoke all on function public.app_rate_limit_reset(text) from public, anon, authenticated;
grant execute on function public.app_rate_limit_peek(text, integer, integer) to service_role;
grant execute on function public.app_rate_limit_fail(text, integer) to service_role;
grant execute on function public.app_rate_limit_reset(text) to service_role;

---------------------------------------------------------------------------------------------------
-- Privileges: RLS on, public API roles locked out, service_role only.
---------------------------------------------------------------------------------------------------
alter table public.scenario_turns enable row level security;
alter table public.scenario_sessions enable row level security;
alter table public.results_log enable row level security;

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.scenario_turns, public.scenario_sessions,
  public.results_log, public.trainees to service_role;
grant usage, select, update on all sequences in schema public to service_role;

commit;
