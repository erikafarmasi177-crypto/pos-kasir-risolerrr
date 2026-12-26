create table if not exists public.pos_state (
  id integer primary key check (id = 1),
  products jsonb not null,
  history jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.pos_state enable row level security;

revoke all on public.pos_state from anon, public;
grant select, insert, update on public.pos_state to authenticated;

drop policy if exists "Authenticated POS users can access shared state" on public.pos_state;
create policy "Authenticated POS users can access shared state"
  on public.pos_state
  for all
  to authenticated
  using (true)
  with check (true);

insert into public.pos_state (id, products, history)
values (
  1,
  '[
    {"id":1,"nama":"Risol Mayo Beef","harga":8000,"stok":25},
    {"id":2,"nama":"Risol Ayam Pedas","harga":7000,"stok":25},
    {"id":3,"nama":"Matcha Cheese","harga":7500,"stok":20},
    {"id":4,"nama":"Cokelat Cheese","harga":7000,"stok":20},
    {"id":5,"nama":"Cokelat Banana","harga":6500,"stok":20}
  ]'::jsonb,
  '[]'::jsonb
)
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'pos_state'
  ) then
    alter publication supabase_realtime add table public.pos_state;
  end if;
end
$$;
