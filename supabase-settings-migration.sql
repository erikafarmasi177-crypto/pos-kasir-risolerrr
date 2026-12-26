alter table public.pos_state
  add column if not exists settings jsonb not null default '{}'::jsonb;

create table if not exists public.pos_usernames (
  username text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.pos_usernames enable row level security;
revoke all on public.pos_usernames from anon, authenticated, public;
grant all on public.pos_usernames to service_role;
