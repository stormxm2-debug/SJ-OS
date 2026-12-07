-- 총무비서(back-office) 권한 (2026-12-07 대표 지시)
--  1) 매니저 연락처: 대표·관리자·총무만 등록/수정, 삭제는 대표·관리자만.
--     엑셀 일괄 교체 RPC(replace_company_contacts)는 실행 권한이 빠져 있어 누구도 저장 못 하던 문제 수정.
--  2) 자료실 공유 자료: 총무도 업로드 가능. 삭제는 대표 승인 — 총무는 '삭제 요청'만 남긴다.

-- 1) 매니저 연락처 -----------------------------------------------------------
drop policy if exists company_contacts_insert_staff on public.company_contacts;
drop policy if exists company_contacts_update_staff on public.company_contacts;
drop policy if exists company_contacts_delete_staff on public.company_contacts;

create policy company_contacts_insert_staff on public.company_contacts
  for insert with check (public.is_owner_or_admin() or public.is_backoffice());
create policy company_contacts_update_staff on public.company_contacts
  for update using (public.is_owner_or_admin() or public.is_backoffice())
  with check (public.is_owner_or_admin() or public.is_backoffice());
create policy company_contacts_delete_staff on public.company_contacts
  for delete using (public.is_owner_or_admin());

-- 엑셀 일괄 교체: 대표·관리자·총무 (전체 교체라 DEFINER로 실행, 역할은 함수 안에서 확인)
create or replace function public.replace_company_contacts(p_rows jsonb)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not (public.is_owner_or_admin() or public.is_backoffice()) then
    raise exception 'permission denied: 대표·관리자·총무만 연락처를 바꿀 수 있습니다';
  end if;
  delete from public.company_contacts where true;
  insert into public.company_contacts
    (category, insurer, manager_name, title, phone, office_phone, email, memo, sort_order, updated_by, updated_at)
  select
    coalesce(nullif(r->>'category',''), 'sonbo'),
    coalesce(r->>'insurer', ''),
    coalesce(r->>'manager_name', ''),
    coalesce(nullif(r->>'title',''), '매니저'),
    coalesce(r->>'phone', ''),
    nullif(r->>'office_phone',''),
    nullif(r->>'email',''),
    nullif(r->>'memo',''),
    coalesce((r->>'sort_order')::int, 0),
    auth.uid(),
    now()
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) as r;
end;
$$;
revoke all on function public.replace_company_contacts(jsonb) from public, anon;
grant execute on function public.replace_company_contacts(jsonb) to authenticated;

-- 2) 자료실 공유 자료 ---------------------------------------------------------
alter table public.shared_files
  add column if not exists delete_requested_at timestamptz,
  add column if not exists delete_requested_by uuid,
  add column if not exists delete_requested_name text;

drop policy if exists shared_files_insert on public.shared_files;
create policy shared_files_insert on public.shared_files
  for insert with check (
    owner_id = auth.uid()
    and (scope = 'personal' or (scope = 'company' and (public.is_owner_or_admin() or public.is_backoffice())))
  );

drop policy if exists shared_files_obj_insert_company on storage.objects;
create policy shared_files_obj_insert_company on storage.objects
  for insert with check (
    bucket_id = 'shared-files'
    and (storage.foldername(name))[1] = 'company'
    and (public.is_owner_or_admin() or public.is_backoffice())
  );

-- 총무: 공유 자료 삭제 요청 / 대표·관리자: 요청 반려
create or replace function public.request_shared_file_delete(p_id uuid, p_cancel boolean default false)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if p_cancel then
    if not (public.is_owner_or_admin() or public.is_backoffice()) then
      raise exception 'permission denied';
    end if;
    update public.shared_files
       set delete_requested_at = null, delete_requested_by = null, delete_requested_name = null
     where id = p_id and scope = 'company';
    return;
  end if;
  if not public.is_backoffice() then
    raise exception 'permission denied';
  end if;
  update public.shared_files
     set delete_requested_at = now(),
         delete_requested_by = auth.uid(),
         delete_requested_name = (select name from public.profiles where id = auth.uid())
   where id = p_id and scope = 'company' and deleted_at is null;
end;
$$;
revoke all on function public.request_shared_file_delete(uuid, boolean) from public, anon;
grant execute on function public.request_shared_file_delete(uuid, boolean) to authenticated;
