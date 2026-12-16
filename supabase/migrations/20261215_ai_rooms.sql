-- AI 협업방 — 대표가 명령을 넣으면 AI 팀(팀장·조사·분석·작성·검토)이 나눠 처리하고, 대화가 방마다 남는다.
-- 대표·관리자 본인 것만 읽고 쓸 수 있다.

create table if not exists public.ai_rooms (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_room_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.ai_rooms(id) on delete cascade,
  owner_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  -- 'user' 또는 팀원 키(lead·research·analyst·writer·reviewer)
  author text not null,
  content text not null,
  meta jsonb,
  created_at timestamptz not null default now()
);

create index if not exists ai_rooms_owner_updated_idx on public.ai_rooms (owner_id, updated_at desc);
create index if not exists ai_room_messages_room_created_idx on public.ai_room_messages (room_id, created_at);
create index if not exists ai_room_messages_owner_created_idx on public.ai_room_messages (owner_id, created_at desc);

alter table public.ai_rooms enable row level security;
alter table public.ai_room_messages enable row level security;

drop policy if exists ai_rooms_own on public.ai_rooms;
create policy ai_rooms_own on public.ai_rooms
  for all
  using (owner_id = auth.uid() and public.is_owner_or_admin())
  with check (owner_id = auth.uid() and public.is_owner_or_admin());

drop policy if exists ai_room_messages_own on public.ai_room_messages;
create policy ai_room_messages_own on public.ai_room_messages
  for all
  using (owner_id = auth.uid() and public.is_owner_or_admin())
  with check (owner_id = auth.uid() and public.is_owner_or_admin());
