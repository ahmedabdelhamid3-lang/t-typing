-- 00 BASE SCHEMA (reconstructed from the app code; every statement is "if not exists" so it is safe on the
-- existing project and creates a working database on a brand-new one).
-- Run order: 00 base -> edge-api -> role-time -> 03 hardening -> deploy the function -> (later) 04 null-plaintext.
begin;

create extension if not exists pgcrypto;

-- Anything created later in this schema is closed to the public API roles by default.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

create table if not exists public.staff (
  staff_id text primary key,
  staff_code text,
  name text not null,
  role text not null default 'trainer',
  department text not null default 'Customer Care',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.batch_rooms (
  room_code text primary key,
  team_name text not null,
  department text not null default 'Customer Care',
  trainer_id text,
  trainer_name text,
  target_wpm integer,              -- legacy, no longer used by the app
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.trainees (
  trainee_id uuid primary key default gen_random_uuid(),
  national_id text,                -- legacy plaintext; replaced by national_id_hash (see 03 / 04)
  full_name text not null,
  room_code text,
  team_name text,
  department text,
  trainer_id text,
  trainer_name text,
  target_wpm integer,              -- legacy
  active boolean not null default true,
  joined_at timestamptz not null default now()
);

create table if not exists public.custom_scenarios (
  id text primary key,
  dept text not null,
  channel text not null,
  lang text not null,
  driver text not null,
  partner text not null default '',
  greeting text not null,
  turns jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.results_log (
  id uuid primary key default gen_random_uuid(),
  session_date date not null default current_date,
  created_at timestamptz not null default now(),
  national_id text,                -- legacy
  full_name text,
  room_code text,
  team_name text,
  department text,
  trainer_id text,
  scenario_id text,
  wpm numeric not null default 0,  -- legacy, always 0 now
  accuracy numeric not null default 0,
  score numeric not null default 0
);

alter table public.staff enable row level security;
alter table public.batch_rooms enable row level security;
alter table public.trainees enable row level security;
alter table public.custom_scenarios enable row level security;
alter table public.results_log enable row level security;

revoke all on public.staff, public.batch_rooms, public.trainees, public.custom_scenarios, public.results_log
  from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.staff, public.batch_rooms, public.trainees,
  public.custom_scenarios, public.results_log to service_role;

commit;
