-- 보험사별 공식 보험금 청구서 양식(PDF) 라이브러리.
-- 총무·관리자가 보험사마다 공식 양식 PDF를 한 번 등록하면, FC가 그 양식에 고객 정보를 채워 쓴다.
-- template: 한 번 배치한 항목 위치(fieldKey/page/xf/yf/sizePt)를 기억해 다음부터 자동 배치.

create table if not exists public.insurer_claim_forms (
  id uuid primary key default gen_random_uuid(),
  insurer text not null unique,
  storage_path text not null,
  file_name text,
  template jsonb not null default '[]'::jsonb,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.insurer_claim_forms enable row level security;

drop policy if exists insurer_claim_forms_select on public.insurer_claim_forms;
create policy insurer_claim_forms_select on public.insurer_claim_forms
  for select to authenticated using (true);

-- 양식 등록·교체·삭제는 대표·관리자·총무만
drop policy if exists insurer_claim_forms_insert on public.insurer_claim_forms;
create policy insurer_claim_forms_insert on public.insurer_claim_forms
  for insert to authenticated with check (public.is_owner_or_admin() or public.is_backoffice());

drop policy if exists insurer_claim_forms_delete on public.insurer_claim_forms;
create policy insurer_claim_forms_delete on public.insurer_claim_forms
  for delete to authenticated using (public.is_owner_or_admin() or public.is_backoffice());

-- 자동 배치 위치(template) 저장은 실제로 양식을 채우는 재직 직원 누구나
drop policy if exists insurer_claim_forms_update on public.insurer_claim_forms;
create policy insurer_claim_forms_update on public.insurer_claim_forms
  for update to authenticated using (public.is_active_staff()) with check (public.is_active_staff());

insert into storage.buckets (id, name, public)
values ('claim-forms', 'claim-forms', false)
on conflict (id) do nothing;

drop policy if exists claim_forms_read on storage.objects;
create policy claim_forms_read on storage.objects
  for select to authenticated using (bucket_id = 'claim-forms');

drop policy if exists claim_forms_write on storage.objects;
create policy claim_forms_write on storage.objects
  for all to authenticated
  using (bucket_id = 'claim-forms' and (public.is_owner_or_admin() or public.is_backoffice()))
  with check (bucket_id = 'claim-forms' and (public.is_owner_or_admin() or public.is_backoffice()));
