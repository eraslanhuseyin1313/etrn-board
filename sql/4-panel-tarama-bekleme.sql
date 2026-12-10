-- Recruit Board: waiting area for scans taken in the Claude app's browser pane.
-- The pane's scan script sends each kingdom here with a one-time upload token (no login in the pane),
-- then the site's "Bekleyen taramayı işle" button saves them properly and empties this table.
-- Paste all of this into Supabase SQL Editor and press Run. Safe to run more than once.

create table if not exists public.scan_staging (
  run_id text not null,
  kingdom int not null,
  payload jsonb not null,
  created_at timestamptz default now(),
  primary key (run_id, kingdom)
);
alter table public.scan_staging enable row level security;
drop policy if exists team_read on public.scan_staging;
create policy team_read on public.scan_staging for select to authenticated using (public.is_member());
drop policy if exists team_delete on public.scan_staging;
create policy team_delete on public.scan_staging for delete to authenticated using (public.is_member());
grant select, delete on public.scan_staging to authenticated;

-- The token lives in app_settings under key 'upload_token' as "<token>|<expiry ISO time>".
-- Claude sets it at the start of a pane scan and clears it at the end.
create or replace function public.stage_scan(p_token text, p_run text, p_kingdom int, p_payload jsonb)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v text; t text; exp timestamptz;
begin
  select value into v from app_settings where key = 'upload_token';
  if v is null or position('|' in v) = 0 then raise exception 'no upload token set'; end if;
  t := split_part(v, '|', 1);
  exp := split_part(v, '|', 2)::timestamptz;
  if length(t) < 24 or p_token is distinct from t or now() > exp then raise exception 'bad or expired upload token'; end if;
  if p_payload is null or jsonb_typeof(p_payload->'rows') <> 'array' or pg_column_size(p_payload) > 2000000 then raise exception 'bad payload'; end if;
  insert into scan_staging(run_id, kingdom, payload) values (p_run, p_kingdom, p_payload)
  on conflict (run_id, kingdom) do update set payload = excluded.payload, created_at = now();
  return true;
end $$;
revoke execute on function public.stage_scan(text, text, int, jsonb) from public;
grant execute on function public.stage_scan(text, text, int, jsonb) to anon, authenticated;
grant all on public.scan_staging to service_role;

select 'Panel tarama bekleme alanı kuruldu / Pane scan staging installed' as result;
