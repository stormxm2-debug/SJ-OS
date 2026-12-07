-- 보장분석 정리를 서버에 저장 (2026-12-08) — 예전엔 기기(localStorage)에만 있어 PC·폰·직원 간 공유가 안 됐다.
-- id 는 앱이 만든 문자열 id 그대로 쓴다 (기기에 있던 자료를 그대로 올리기 위해).
create table if not exists public.coverage_analyses (
  id text primary key,
  owner_staff_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  customer_name text not null default '',
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists coverage_analyses_owner_idx on public.coverage_analyses(owner_staff_id, updated_at desc);
alter table public.coverage_analyses enable row level security;

-- 본인 자료: 읽기·쓰기 / 대표·관리자: 읽기
create policy coverage_analyses_select on public.coverage_analyses
  for select using (owner_staff_id = auth.uid() or public.is_owner_or_admin());
create policy coverage_analyses_insert on public.coverage_analyses
  for insert with check (owner_staff_id = auth.uid() and public.is_active_staff());
create policy coverage_analyses_update on public.coverage_analyses
  for update using (owner_staff_id = auth.uid()) with check (owner_staff_id = auth.uid());
create policy coverage_analyses_delete on public.coverage_analyses
  for delete using (owner_staff_id = auth.uid() or public.is_owner_or_admin());
