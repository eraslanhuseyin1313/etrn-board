-- Recruit Board: new features (history, assignment, saved filters, Discord).
-- Paste all of this into Supabase SQL Editor and press Run. Safe to run more than once.

-- 1) Nightly history: one row per kingdom per scan day, compact player numbers.
--    rows = [[player_id, power, total merits, units killed, units dead, units healed, enemy merits], ...]
create table if not exists public.player_history (
  kingdom int not null,
  day date not null,
  rows jsonb not null,
  primary key (kingdom, day)
);
alter table public.player_history enable row level security;
drop policy if exists team_read on public.player_history;
create policy team_read on public.player_history for select to authenticated using (public.is_member());
grant select on public.player_history to authenticated;

-- One player's history, used by the chart in the player panel.
create or replace function public.player_series(k int, pid text)
returns table(day date, r jsonb)
language sql stable set search_path = public as $$
  select h.day, e
  from public.player_history h, jsonb_array_elements(h.rows) e
  where h.kingdom = k and e->>0 = pid
  order by h.day
$$;
revoke execute on function public.player_series(int, text) from public, anon;
grant execute on function public.player_series(int, text) to authenticated;

-- How many days the "gain" numbers in kingdom_scans cover (7 once a week of history exists).
alter table public.kingdom_scans add column if not exists gain_days int;

-- 2) Assignment and status date on player marks.
alter table public.player_marks add column if not exists assignee text default '';
alter table public.player_marks add column if not exists status_at timestamptz;
update public.player_marks set status_at = updated_at where status <> '' and status_at is null;

-- 3) Saved filters, shared with the whole team.
create table if not exists public.saved_filters (
  id bigserial primary key,
  name text not null,
  filters jsonb not null,
  created_by text,
  created_at timestamptz default now()
);
alter table public.saved_filters enable row level security;
drop policy if exists team_all on public.saved_filters;
create policy team_all on public.saved_filters for all to authenticated using (public.is_member()) with check (public.is_member());
grant select, insert, update, delete on public.saved_filters to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- 4) Players already posted to Discord (so the same player is not posted every night).
create table if not exists public.discord_posted (
  pkey text primary key,
  posted_at timestamptz default now()
);
alter table public.discord_posted enable row level security;
drop policy if exists team_read on public.discord_posted;
create policy team_read on public.discord_posted for select to authenticated using (public.is_member());
grant select on public.discord_posted to authenticated;

-- 5) Team settings (the Discord webhook link is pasted on the site).
create table if not exists public.app_settings (
  key text primary key,
  value text,
  updated_by text,
  updated_at timestamptz default now()
);
alter table public.app_settings enable row level security;
drop policy if exists team_all on public.app_settings;
create policy team_all on public.app_settings for all to authenticated using (public.is_member()) with check (public.is_member());
grant select, insert, update, delete on public.app_settings to authenticated;

grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

select 'Yeni özellikler kuruldu / New features installed' as result;
