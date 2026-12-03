begin;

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

revoke all on function public.consume_app_login_attempt(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_app_login_attempt(text, integer, integer)
  to service_role;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.staff, public.batch_rooms,
  public.trainees, public.custom_scenarios, public.results_log
to service_role;
grant usage, select, update on all sequences in schema public to service_role;

commit;
