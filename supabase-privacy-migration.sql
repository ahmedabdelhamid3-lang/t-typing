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
