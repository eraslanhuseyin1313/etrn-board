-- Recruit Board: players who moved kingdom, found from player_history (kept for 60 days).
-- Paste into Supabase SQL Editor and press Run. Safe to run more than once. Only reads data.
-- Returns [[player_id, current kingdom, previous kingdom, first day seen in the current kingdom], ...]
-- as one json value, because the API returns at most 1000 rows. Team-only: row level security applies.
create or replace function public.recent_moves()
returns jsonb
language sql stable set search_path = public set work_mem = '64MB' as $$
  with seen as (
    select e->>0 id, h.kingdom k, min(h.day) f, max(h.day) l
    from public.player_history h, jsonb_array_elements(h.rows) e
    group by 1, 2),
  w as (
    select id, k, f, row_number() over o rn, lead(k) over o from_k
    from seen window o as (partition by id order by l desc, f desc))
  select coalesce(jsonb_agg(jsonb_build_array(id, k, from_k, f)), '[]'::jsonb)
  from w where rn = 1 and from_k is not null
$$;
revoke execute on function public.recent_moves() from public, anon;
grant execute on function public.recent_moves() to authenticated;
