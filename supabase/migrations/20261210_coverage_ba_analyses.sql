-- 보장분석 이전이후 저장 (2026-12-10) — 제안서 업로드 자동분석 결과를 고객에 저장해 다시 열람/수정.
create table if not exists public.coverage_ba_analyses (
  id text primary key,
  owner_staff_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text not null default '',
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists coverage_ba_owner_idx on public.coverage_ba_analyses(owner_staff_id, updated_at desc);
create index if not exists coverage_ba_customer_idx on public.coverage_ba_analyses(customer_id, updated_at desc);
alter table public.coverage_ba_analyses enable row level security;

do $$ begin
  drop policy if exists coverage_ba_select on public.coverage_ba_analyses;
  create policy coverage_ba_select on public.coverage_ba_analyses
    for select using (owner_staff_id = auth.uid() or public.is_owner_or_admin());
  drop policy if exists coverage_ba_insert on public.coverage_ba_analyses;
  create policy coverage_ba_insert on public.coverage_ba_analyses
    for insert with check (owner_staff_id = auth.uid() and public.is_active_staff());
  drop policy if exists coverage_ba_update on public.coverage_ba_analyses;
  create policy coverage_ba_update on public.coverage_ba_analyses
    for update using (owner_staff_id = auth.uid()) with check (owner_staff_id = auth.uid());
  drop policy if exists coverage_ba_delete on public.coverage_ba_analyses;
  create policy coverage_ba_delete on public.coverage_ba_analyses
    for delete using (owner_staff_id = auth.uid() or public.is_owner_or_admin());
end $$;
