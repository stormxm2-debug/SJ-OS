-- 회사 공용 멘트(대본) 저장 — 대표/관리자만 수정, 전 직원 열람.
-- key 별 단일 행. 현재 용도: 'consultation' = DB 고객에게 "가입 후 관리 제도" 설명 멘트.
create table if not exists public.company_scripts (
  key         text primary key,
  content     text not null default '',
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);

alter table public.company_scripts enable row level security;

do $$ begin
  drop policy if exists company_scripts_select on public.company_scripts;
  create policy company_scripts_select on public.company_scripts
    for select to authenticated using (true);
  drop policy if exists company_scripts_insert on public.company_scripts;
  create policy company_scripts_insert on public.company_scripts
    for insert to authenticated with check (is_owner_or_admin());
  drop policy if exists company_scripts_update on public.company_scripts;
  create policy company_scripts_update on public.company_scripts
    for update to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
  drop policy if exists company_scripts_delete on public.company_scripts;
  create policy company_scripts_delete on public.company_scripts
    for delete to authenticated using (is_owner_or_admin());
end $$;
