begin;

alter table public.staff
  add column if not exists login_email text;

create unique index if not exists staff_login_email_lower_uidx
  on public.staff (lower(login_email))
  where login_email is not null and btrim(login_email) <> '';

alter table public.batch_rooms
  add column if not exists timer_seconds integer not null default 120;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.batch_rooms'::regclass
      and conname = 'batch_rooms_timer_seconds_check'
  ) then
    alter table public.batch_rooms
      add constraint batch_rooms_timer_seconds_check
      check (timer_seconds in (60, 120, 180, 300));
  end if;
end
$$;

create table if not exists public.room_daily_tests (
  room_code text not null references public.batch_rooms(room_code) on delete cascade,
  test_date date not null,
  scenario_id text not null,
  language text not null check (language in ('AR', 'EN')),
  timer_seconds integer not null default 120 check (timer_seconds in (60, 120, 180, 300)),
  rules jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (room_code, test_date)
);

alter table public.scenario_sessions
  add column if not exists room_test_date date,
  add column if not exists test_language text,
  add column if not exists rules_snapshot jsonb not null default '{}'::jsonb;

alter table public.scenario_turns
  add column if not exists timed_out boolean not null default false;

alter table public.results_log
  add column if not exists timed_out_turns integer not null default 0,
  add column if not exists test_language text,
  add column if not exists room_test_date date,
  add column if not exists rules_snapshot jsonb not null default '{}'::jsonb;

create or replace function public.delete_managed_user(
  p_user_type text,
  p_target_id text
) returns void
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if p_user_type = 'trainee' then
    update public.results_log
      set trainee_id = null, national_id = null, full_name = 'Deleted user'
      where trainee_id = p_target_id::uuid;
    delete from public.trainees where trainee_id = p_target_id::uuid;
    if not found then
      raise exception using errcode = 'P0002', message = 'Trainee account not found.';
    end if;
  elsif p_user_type = 'staff' then
    update public.batch_rooms
      set trainer_id = null, trainer_name = 'Unassigned'
      where trainer_id = p_target_id;
    update public.trainees
      set trainer_id = null, trainer_name = 'Unassigned'
      where trainer_id = p_target_id;
    update public.results_log set trainer_id = null where trainer_id = p_target_id;
    update public.room_daily_tests set updated_by = null where updated_by = p_target_id;
    delete from public.staff where staff_id = p_target_id;
    if not found then
      raise exception using errcode = 'P0002', message = 'Staff account not found.';
    end if;
  else
    raise exception using errcode = '22023', message = 'Invalid user type.';
  end if;
end;
$$;

alter table public.room_daily_tests enable row level security;
revoke all on public.room_daily_tests from public, anon, authenticated;
grant select, insert, update, delete on public.room_daily_tests to service_role;

alter table public.staff enable row level security;
alter table public.batch_rooms enable row level security;
alter table public.trainees enable row level security;
alter table public.scenario_sessions enable row level security;
alter table public.scenario_turns enable row level security;
alter table public.results_log enable row level security;

revoke all on public.staff, public.batch_rooms, public.trainees,
  public.scenario_sessions, public.scenario_turns, public.results_log
from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.staff, public.batch_rooms, public.trainees,
  public.scenario_sessions, public.scenario_turns, public.results_log to service_role;
revoke all on function public.delete_managed_user(text, text) from public, anon, authenticated;
grant execute on function public.delete_managed_user(text, text) to service_role;
grant usage, select, update on all sequences in schema public to service_role;

commit;
