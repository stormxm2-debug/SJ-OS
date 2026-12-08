-- 거절 대응 RP 연습 기록 (2026-12-08). 거절 멘트 목록 자체는 company_scripts(key='objections')에 JSON으로 저장.
-- 직원별·멘트별 외움 여부와 RP 최고 점수. 본인 읽기·쓰기, 대표·관리자 읽기.
create table if not exists public.objection_practice (
  staff_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  item_key text not null,
  memorized boolean not null default false,
  best_score int,
  tries int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (staff_id, item_key)
);
alter table public.objection_practice enable row level security;
create policy objection_practice_select on public.objection_practice
  for select using (staff_id = auth.uid() or public.is_owner_or_admin());
create policy objection_practice_insert on public.objection_practice
  for insert with check (staff_id = auth.uid() and public.is_active_staff());
create policy objection_practice_update on public.objection_practice
  for update using (staff_id = auth.uid()) with check (staff_id = auth.uid());
create policy objection_practice_delete on public.objection_practice
  for delete using (staff_id = auth.uid());
