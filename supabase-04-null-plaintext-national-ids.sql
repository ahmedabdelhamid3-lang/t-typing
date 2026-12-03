-- 04 RUN LAST, only after the National ID backfill (README step 6). It refuses to run while any trainee
-- still has a plaintext ID without a hash, so nobody is locked out. Safe to re-run.
begin;

do $$
begin
  if exists (select 1 from public.trainees where national_id is not null and national_id_hash is null) then
    raise exception 'Some trainees still have no national_id_hash. Run the "Hash legacy National IDs" action first.';
  end if;
end
$$;

update public.trainees set national_id = null where national_id is not null;
update public.results_log set national_id = null where national_id is not null;

commit;
