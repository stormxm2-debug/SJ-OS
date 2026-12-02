-- SJ마케팅 (가상 회사 만들기 도구) — SJ인베스트 앱 연결 (2026-12-02)
--
-- 구조: 실제 실행(Claude Code)은 대표 PC의 SJ마케팅 서버가 한다.
--   PC → Supabase: 회사 기록(sj_marketing_companies), 문서(sj_marketing_docs), PC 상태(sj_marketing_status)를 올린다.
--   앱 → Supabase: 관리자가 명령(sj_marketing_commands)을 넣으면 PC가 가져가 실행하고 결과를 적는다.
-- PC는 service_role 키로 쓴다(RLS를 거치지 않음). 앱에서는 대표·관리자(owner/admin)만 읽고, 명령만 넣을 수 있다.

create table if not exists public.sj_marketing_companies (
  id text primary key check (id ~ '^[a-z0-9-]{1,60}$'),
  name text not null default '',
  data jsonb not null default '{}'::jsonb,
  docs jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.sj_marketing_docs (
  company_id text not null references public.sj_marketing_companies(id) on delete cascade,
  path text not null check (length(path) between 1 and 300),
  content text not null default '',
  updated_at timestamptz not null default now(),
  primary key (company_id, path)
);

create table if not exists public.sj_marketing_commands (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('company', 'meeting', 'work', 'apply', 'digest', 'answer', 'stop')),
  payload jsonb not null default '{}'::jsonb check (length(payload::text) <= 8000),
  status text not null default 'queued' check (status in ('queued', 'taken', 'running', 'done', 'error', 'stopped')),
  job_id text,
  result text,
  cost numeric,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sj_marketing_commands_status_idx on public.sj_marketing_commands (status, created_at);

create table if not exists public.sj_marketing_status (
  id integer primary key default 1 check (id = 1),
  heartbeat timestamptz,
  info jsonb not null default '{}'::jsonb
);

alter table public.sj_marketing_companies enable row level security;
alter table public.sj_marketing_docs enable row level security;
alter table public.sj_marketing_commands enable row level security;
alter table public.sj_marketing_status enable row level security;

revoke all on public.sj_marketing_companies, public.sj_marketing_docs, public.sj_marketing_commands, public.sj_marketing_status from anon;
revoke all on public.sj_marketing_companies, public.sj_marketing_docs, public.sj_marketing_commands, public.sj_marketing_status from authenticated;
grant select on public.sj_marketing_companies, public.sj_marketing_docs, public.sj_marketing_status to authenticated;
grant select, insert on public.sj_marketing_commands to authenticated;

drop policy if exists sj_marketing_companies_admin_read on public.sj_marketing_companies;
create policy sj_marketing_companies_admin_read on public.sj_marketing_companies
  for select to authenticated using (public.is_owner_or_admin());

drop policy if exists sj_marketing_docs_admin_read on public.sj_marketing_docs;
create policy sj_marketing_docs_admin_read on public.sj_marketing_docs
  for select to authenticated using (public.is_owner_or_admin());

drop policy if exists sj_marketing_status_admin_read on public.sj_marketing_status;
create policy sj_marketing_status_admin_read on public.sj_marketing_status
  for select to authenticated using (public.is_owner_or_admin());

drop policy if exists sj_marketing_commands_admin_read on public.sj_marketing_commands;
create policy sj_marketing_commands_admin_read on public.sj_marketing_commands
  for select to authenticated using (public.is_owner_or_admin());

-- 관리자는 "대기" 상태의 새 명령만 넣을 수 있다 (상태·결과·비용은 PC만 적는다)
drop policy if exists sj_marketing_commands_admin_insert on public.sj_marketing_commands;
create policy sj_marketing_commands_admin_insert on public.sj_marketing_commands
  for insert to authenticated with check (
    public.is_owner_or_admin()
    and status = 'queued' and job_id is null and result is null and cost is null
    and created_by = auth.uid()
  );

-- 화면이 바로 바뀌도록 실시간 알림에 넣는다
do $$
begin
  begin alter publication supabase_realtime add table public.sj_marketing_companies; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.sj_marketing_commands; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.sj_marketing_status; exception when duplicate_object then null; end;
end $$;
