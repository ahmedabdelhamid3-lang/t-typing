begin;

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
  loop
    execute format('alter table public.staff drop constraint %I', role_constraint.conname);
  end loop;
end
$$;

alter table public.staff
  add constraint staff_role_allowed_check
  check (role in ('admin', 'co_admin', 'site_manager', 'trainer', 'hr'));

alter table public.batch_rooms
  add column if not exists room_type text not null default 'training';

update public.batch_rooms
set room_type = 'training'
where room_type is null;

alter table public.batch_rooms
  alter column room_type set default 'training',
  alter column room_type set not null;

alter table public.batch_rooms
  drop constraint if exists batch_rooms_room_type_check;

alter table public.batch_rooms
  add constraint batch_rooms_room_type_check
  check (room_type in ('training', 'interview'));

create index if not exists batch_rooms_type_trainer_created_idx
  on public.batch_rooms (room_type, trainer_id, created_at desc);

commit;
