begin;

alter table public.trainees
  add column if not exists trainee_id uuid;

update public.trainees
set trainee_id = gen_random_uuid()
where trainee_id is null;

alter table public.trainees
  alter column trainee_id set default gen_random_uuid(),
  alter column trainee_id set not null;

create unique index if not exists trainees_trainee_id_uidx
  on public.trainees (trainee_id);

alter table public.results_log
  add column if not exists trainee_id uuid;

update public.results_log as result
set trainee_id = trainee.trainee_id
from public.trainees as trainee
where result.trainee_id is null
  and result.national_id = trainee.national_id;

alter table public.results_log
  alter column national_id drop not null;

create index if not exists results_log_trainee_date_idx
  on public.results_log (trainee_id, session_date desc);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'results_log_trainee_id_fkey'
      and conrelid = 'public.results_log'::regclass
  ) then
    alter table public.results_log
      add constraint results_log_trainee_id_fkey
      foreign key (trainee_id)
      references public.trainees (trainee_id)
      on delete set null;
  end if;
end
$$;

create table if not exists public.app_login_attempts (
  bucket_hash text primary key,
  window_started timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0)
);

create index if not exists app_login_attempts_window_idx
  on public.app_login_attempts (window_started);

alter table public.app_login_attempts enable row level security;
revoke all on public.app_login_attempts from anon, authenticated;

create or replace function public.consume_app_login_attempt(
  p_bucket_hash text,
  p_window_seconds integer,
  p_max_attempts integer
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_attempts integer;
  v_now timestamptz := now();
  window_duration interval := make_interval(secs => greatest(1, p_window_seconds));
begin
  insert into public.app_login_attempts (bucket_hash, window_started, attempts)
  values (p_bucket_hash, v_now, 1)
  on conflict (bucket_hash) do update
  set attempts = case
        when app_login_attempts.window_started <= v_now - window_duration then 1
        else app_login_attempts.attempts + 1
      end,
      window_started = case
        when app_login_attempts.window_started <= v_now - window_duration then v_now
        else app_login_attempts.window_started
      end
  returning attempts into current_attempts;

  return current_attempts <= greatest(1, p_max_attempts);
end;
$$;

revoke all on function public.consume_app_login_attempt(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_app_login_attempt(text, integer, integer) to service_role;

alter table public.staff enable row level security;
alter table public.batch_rooms enable row level security;
alter table public.trainees enable row level security;
alter table public.custom_scenarios enable row level security;
alter table public.results_log enable row level security;

revoke all on public.staff, public.batch_rooms, public.trainees,
  public.custom_scenarios, public.results_log
from anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.staff, public.batch_rooms,
  public.trainees, public.custom_scenarios, public.results_log
to service_role;
grant usage, select, update on all sequences in schema public to service_role;

commit;
