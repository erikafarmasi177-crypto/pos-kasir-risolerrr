create table if not exists public.pos_state (
  id integer primary key check (id = 1),
  products jsonb not null,
  history jsonb not null,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.pos_state
  add column if not exists settings jsonb not null default '{}'::jsonb;

alter table public.pos_state enable row level security;

revoke all on public.pos_state from anon, public;
revoke insert, update, delete on public.pos_state from authenticated;
grant select on public.pos_state to authenticated;
grant update (products, settings) on public.pos_state to authenticated;

drop policy if exists "Authenticated POS users can access shared state" on public.pos_state;
create policy "Authenticated POS users can access shared state"
  on public.pos_state
  for all
  to authenticated
  using (true)
  with check (true);

create or replace function public.pos_touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := greatest(now(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;

drop trigger if exists pos_state_touch_updated_at on public.pos_state;
create trigger pos_state_touch_updated_at
before update on public.pos_state
for each row execute function public.pos_touch_updated_at();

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

create table if not exists public.pos_usernames (
  username text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.pos_usernames enable row level security;
revoke all on public.pos_usernames from anon, authenticated, public;
grant all on public.pos_usernames to service_role;
