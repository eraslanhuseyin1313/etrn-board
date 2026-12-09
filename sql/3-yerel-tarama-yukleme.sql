-- Recruit Board: let team members save scans from the site ("Tarama dosyasını yükle" button).
-- Until now only the GitHub Action's service key could write these tables.
-- Paste all of this into Supabase SQL Editor and press Run. Safe to run more than once.

drop policy if exists team_write on public.kingdom_scans;
create policy team_write on public.kingdom_scans for insert to authenticated with check (public.is_member());
drop policy if exists team_update on public.kingdom_scans;
create policy team_update on public.kingdom_scans for update to authenticated using (public.is_member()) with check (public.is_member());
grant insert, update on public.kingdom_scans to authenticated;

drop policy if exists team_write on public.player_history;
create policy team_write on public.player_history for insert to authenticated with check (public.is_member());
drop policy if exists team_update on public.player_history;
create policy team_update on public.player_history for update to authenticated using (public.is_member()) with check (public.is_member());
drop policy if exists team_delete on public.player_history;
create policy team_delete on public.player_history for delete to authenticated using (public.is_member());
grant insert, update, delete on public.player_history to authenticated;

drop policy if exists team_write on public.scrape_runs;
create policy team_write on public.scrape_runs for insert to authenticated with check (public.is_member());
grant insert on public.scrape_runs to authenticated;
grant usage, select on all sequences in schema public to authenticated;

drop policy if exists team_write on public.discord_posted;
create policy team_write on public.discord_posted for insert to authenticated with check (public.is_member());
drop policy if exists team_update on public.discord_posted;
create policy team_update on public.discord_posted for update to authenticated using (public.is_member()) with check (public.is_member());
grant insert, update on public.discord_posted to authenticated;

select 'Yerel tarama yükleme izinleri kuruldu / Local scan upload enabled' as result;
