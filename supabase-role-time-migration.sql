begin;

create sequence if not exists public.app_user_number_seq;

alter table public.staff
  add column if not exists user_number bigint,
  add column if not exists access_restricted boolean not null default false;

alter table public.trainees
  add column if not exists user_number bigint,
  add column if not exists access_restricted boolean not null default false,
  add column if not exists work_email text not null default '',
  add column if not exists phone_number text not null default '',
  add column if not exists talabat_email text not null default '',
  add column if not exists last_talabat_reminder_at timestamptz;

update public.staff set access_restricted = false where access_restricted is null;
update public.trainees set access_restricted = false where access_restricted is null;

with existing_max as (
  select greatest(
    coalesce((select max(user_number) from public.staff), 0),
    coalesce((select max(user_number) from public.trainees), 0)
  ) as value
),
numbered as (
  select staff.staff_id, existing_max.value +
    row_number() over (order by staff.created_at nulls first, staff.staff_id) as user_number
  from public.staff as staff
  cross join existing_max
  where staff.user_number is null
)
update public.staff as staff
set user_number = numbered.user_number
from numbered
where staff.staff_id = numbered.staff_id;

with existing_max as (
  select greatest(
    coalesce((select max(user_number) from public.staff), 0),
    coalesce((select max(user_number) from public.trainees), 0)
  ) as value
),
numbered as (
  select trainee.trainee_id, existing_max.value +
    row_number() over (order by trainee.joined_at nulls first, trainee.trainee_id) as user_number
  from public.trainees as trainee
  cross join existing_max
  where trainee.user_number is null
)
update public.trainees as trainee
set user_number = numbered.user_number
from numbered
where trainee.trainee_id = numbered.trainee_id;

alter table public.staff
  alter column user_number set default nextval('public.app_user_number_seq'),
  alter column user_number set not null;
alter table public.trainees
  alter column user_number set default nextval('public.app_user_number_seq'),
  alter column user_number set not null;

create unique index if not exists staff_user_number_uidx on public.staff (user_number);
create unique index if not exists trainees_user_number_uidx on public.trainees (user_number);

do $$
begin
  if exists (
    select 1 from public.staff
    where staff_code is not null
    group by staff_code
    having count(*) > 1
  ) then
    raise exception 'Resolve duplicate staff login codes before applying this migration.';
  end if;
end
$$;

create unique index if not exists staff_staff_code_uidx on public.staff (staff_code);

create or replace function public.assign_app_user_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext('public.set_app_user_number'));
  loop
    if new.user_number is null then
      new.user_number := nextval('public.app_user_number_seq');
    end if;
    if not exists (select 1 from public.staff where user_number = new.user_number)
       and not exists (select 1 from public.trainees where user_number = new.user_number) then
      return new;
    end if;
    new.user_number := nextval('public.app_user_number_seq');
  end loop;
end;
$$;

drop trigger if exists staff_assign_app_user_number on public.staff;
create trigger staff_assign_app_user_number
before insert on public.staff
for each row execute function public.assign_app_user_number();

drop trigger if exists trainees_assign_app_user_number on public.trainees;
create trigger trainees_assign_app_user_number
before insert on public.trainees
for each row execute function public.assign_app_user_number();

revoke all on function public.assign_app_user_number()
  from public, anon, authenticated;

select setval(
  'public.app_user_number_seq',
  greatest(
    coalesce((select max(user_number) from public.staff), 0),
    coalesce((select max(user_number) from public.trainees), 0),
    1
  ),
  greatest(
    coalesce((select max(user_number) from public.staff), 0),
    coalesce((select max(user_number) from public.trainees), 0)
  ) > 0
);

do $$
declare
  role_constraint record;
begin
  for role_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.staff'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%'
      and pg_get_constraintdef(oid) ilike '%admin%'
      and pg_get_constraintdef(oid) ilike '%trainer%'
      and pg_get_constraintdef(oid) not ilike '%site_manager%'
  loop
    execute format('alter table public.staff drop constraint %I', role_constraint.conname);
  end loop;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.staff'::regclass and conname = 'staff_role_allowed_check'
  ) then
    alter table public.staff
      add constraint staff_role_allowed_check
      check (role in ('admin', 'site_manager', 'trainer'));
  end if;
end
$$;

alter table public.results_log
  add column if not exists typing_errors integer not null default 0,
  add column if not exists duration_seconds integer not null default 0,
  add column if not exists timer_minutes integer not null default 0;

alter table public.results_log
  add column if not exists scenario_session_id uuid,
  add column if not exists completed_turns integer not null default 0,
  add column if not exists verification_status text not null default 'unknown',
  add column if not exists anomalous_reason text;

create table if not exists public.scenario_sessions (
  session_id uuid primary key default gen_random_uuid(),
  trainee_id uuid not null references public.trainees(trainee_id) on delete cascade,
  scenario_id text not null,
  department text not null,
  duration_seconds integer not null check (duration_seconds in (60, 120, 180, 300)),
  started_at timestamptz,
  expires_at timestamptz,
  completed_turns integer not null default 0 check (completed_turns between 0 and 4),
  status text not null default 'created' check (status in ('created', 'active', 'completed', 'expired', 'abandoned', 'anomalous')),
  outcome text,
  anomalous_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists scenario_sessions_active_trainee_uidx
  on public.scenario_sessions (trainee_id, scenario_id)
  where status in ('created', 'active');
create index if not exists scenario_sessions_trainee_created_idx
  on public.scenario_sessions (trainee_id, created_at desc);

create or replace function public.set_app_user_number(
  p_user_type text,
  p_user_id text,
  p_user_number bigint
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_max bigint;
  trainee_uuid uuid;
begin
  if p_user_number is null or p_user_number < 1 then
    raise exception 'User number must be positive.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('public.set_app_user_number'));

  if p_user_type = 'staff' then
    if not exists (select 1 from public.staff where staff_id = p_user_id) then
      raise exception 'Staff account not found.' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.staff where user_number = p_user_number and staff_id <> p_user_id)
       or exists (select 1 from public.trainees where user_number = p_user_number) then
      raise exception 'User number is already assigned.' using errcode = '23505';
    end if;
    update public.staff set user_number = p_user_number where staff_id = p_user_id;
  elsif p_user_type = 'trainee' then
    begin
      trainee_uuid := p_user_id::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid trainee identifier.' using errcode = '22023';
    end;
    if not exists (select 1 from public.trainees where trainee_id = trainee_uuid) then
      raise exception 'Trainee account not found.' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.trainees where user_number = p_user_number and trainee_id <> trainee_uuid)
       or exists (select 1 from public.staff where user_number = p_user_number) then
      raise exception 'User number is already assigned.' using errcode = '23505';
    end if;
    update public.trainees set user_number = p_user_number where trainee_id = trainee_uuid;
  else
    raise exception 'Invalid user type.' using errcode = '22023';
  end if;

  select greatest(
    p_user_number,
    coalesce((select max(user_number) from public.staff), 0),
    coalesce((select max(user_number) from public.trainees), 0)
  ) into current_max;
  perform setval('public.app_user_number_seq', current_max, true);
  return p_user_number;
end;
$$;

revoke all on function public.set_app_user_number(text, text, bigint)
  from public, anon, authenticated;
grant execute on function public.set_app_user_number(text, text, bigint)
  to service_role;

alter table public.staff enable row level security;
alter table public.batch_rooms enable row level security;
alter table public.trainees enable row level security;
alter table public.custom_scenarios enable row level security;
alter table public.results_log enable row level security;
alter table public.app_login_attempts enable row level security;
alter table public.scenario_sessions enable row level security;

revoke all on public.staff, public.batch_rooms, public.trainees,
  public.custom_scenarios, public.results_log, public.app_login_attempts
from anon, authenticated;
revoke all on public.scenario_sessions from anon, authenticated;
revoke all on sequence public.app_user_number_seq from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.staff, public.batch_rooms,
  public.trainees, public.custom_scenarios, public.results_log,
  public.app_login_attempts, public.scenario_sessions
to service_role;
grant usage, select, update on all sequences in schema public to service_role;

commit;
