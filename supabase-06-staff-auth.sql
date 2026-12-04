-- 05 STAFF AUTH: profile fields (status/site/scope/title/login_mode), lower-cased e-mails, and a server-private
-- credentials table. Idempotent, one transaction. Run after 03 hardening, before deploying the matching function.
begin;

alter table public.staff
  add column if not exists status text not null default 'Active',
  add column if not exists site text,
  add column if not exists scope text not null default 'site',
  add column if not exists title text,
  add column if not exists login_mode text not null default 'both';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'staff_login_mode_check') then
    alter table public.staff add constraint staff_login_mode_check check (login_mode in ('workspace', 'password', 'both'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'staff_scope_check') then
    alter table public.staff add constraint staff_scope_check check (scope in ('site', 'all'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'staff_status_check') then
    alter table public.staff add constraint staff_status_check check (status in ('Active', 'Inactive'));
  end if;
end $$;

-- Existing rows: status follows the old active flag; existing admins keep all-site scope.
update public.staff set status = case when active then 'Active' else 'Inactive' end
  where status is distinct from case when active then 'Active' else 'Inactive' end;
update public.staff set scope = 'all' where role = 'admin' and scope <> 'all';

-- E-mails are stored lower-case. Refuse to continue if two accounts would collide, instead of guessing.
do $$
begin
  if exists (
    select lower(btrim(login_email)) from public.staff
    where login_email is not null group by 1 having count(*) > 1
  ) then
    raise exception 'Two staff accounts share an e-mail that differs only by case. Resolve them, then re-run.';
  end if;
end $$;
update public.staff set login_email = lower(btrim(login_email))
  where login_email is not null and login_email <> lower(btrim(login_email));
create unique index if not exists staff_login_email_lower_uidx on public.staff (lower(login_email)) where login_email is not null;

-- Keep status and active in step, and e-mail normalised, whichever one a writer touches.
create or replace function public.staff_sync_profile() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.login_email is not null then new.login_email := lower(btrim(new.login_email)); end if;
  if tg_op = 'INSERT' then
    if new.status = 'Active' and new.active = false then new.status := 'Inactive'; end if;
    if new.status = 'Inactive' then new.active := false; end if;
  else
    if new.status is distinct from old.status then
      new.active := (new.status = 'Active');
    elsif new.active is distinct from old.active then
      new.status := case when new.active then 'Active' else 'Inactive' end;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists staff_sync_profile on public.staff;
create trigger staff_sync_profile before insert or update on public.staff
  for each row execute function public.staff_sync_profile();

-- Server-private credentials. Never selected into profile responses; keyed by staff_id so profile edits and e-mail
-- changes cannot overwrite it.
create table if not exists public.staff_credentials (
  staff_id text primary key references public.staff(staff_id) on delete cascade,
  password_hash text,
  must_change boolean not null default false,
  initial_consumed boolean not null default false,
  credential_version integer not null default 1,
  reset_hash text,
  reset_expires_at timestamptz,
  reset_attempts integer not null default 0,
  password_changed_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.staff_credentials enable row level security;
revoke all on public.staff_credentials from anon, authenticated;
grant select, insert, update, delete on public.staff_credentials to service_role;

commit;
