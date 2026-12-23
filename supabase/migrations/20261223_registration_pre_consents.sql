-- KB손해보험 고객등록 사전 동의 — 등록 요청 때 고객이 SJ 앱에서 직접 남긴 항목별 동의·이름·서명.
--  - customer_registrations 는 실시간 방송(replica identity full) 대상이라, 서명은 반드시 이 별도 표에만 둔다.
--  - 저장: 그 요청을 올린 담당자 본인만(대기 상태일 때). 저장한 사람·시각은 서버가 정한다.
--  - 서명 조회·삭제: 대표/관리자/총무(동의서를 채우고 팩스를 보내는 사람)만. 담당자는 '받았는지'만 함수로 확인한다.
--  - 삭제: 팩스 접수 후 앱/워커가 지우고, 요청이 완료·반려로 바뀌면 트리거가 남은 행을 지운다.
-- 운영 DB(Supabase)에는 이 파일을 직접 적용하지 않았다 — 대표 승인 후 적용한다.

create table if not exists public.registration_pre_consents (
  registration_id uuid primary key references public.customer_registrations(id) on delete cascade,
  staff_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  signer_name text not null check (char_length(btrim(signer_name)) between 1 and 50),
  form_version text not null check (char_length(form_version) between 1 and 40),
  agreed_items smallint[] not null check (
    cardinality(agreed_items) between 1 and 9
    and agreed_items <@ array[1, 2, 3, 4, 5, 6, 7, 8, 9]::smallint[]
  ),
  signature_png text not null check (
    signature_png like 'data:image/png;base64,%' and char_length(signature_png) <= 400000
  ),
  signed_at timestamptz not null default now()
);

alter table public.registration_pre_consents enable row level security;

revoke all on table public.registration_pre_consents from anon, authenticated;
grant select, delete on table public.registration_pre_consents to authenticated;
-- staff_id·signed_at 은 넣을 수 없다(기본값으로만 채워진다).
grant insert (registration_id, signer_name, form_version, agreed_items, signature_png)
  on table public.registration_pre_consents to authenticated;

drop policy if exists reg_pre_consent_insert on public.registration_pre_consents;
create policy reg_pre_consent_insert on public.registration_pre_consents
  for insert to authenticated
  with check (
    staff_id = auth.uid()
    and exists (
      select 1 from public.customer_registrations r
      where r.id = registration_pre_consents.registration_id
        and r.staff_id = auth.uid()
        and r.status = 'requested'
    )
  );

drop policy if exists reg_pre_consent_select on public.registration_pre_consents;
create policy reg_pre_consent_select on public.registration_pre_consents
  for select to authenticated using (public.is_owner_or_admin() or public.is_backoffice());

drop policy if exists reg_pre_consent_delete on public.registration_pre_consents;
create policy reg_pre_consent_delete on public.registration_pre_consents
  for delete to authenticated using (public.is_owner_or_admin() or public.is_backoffice());

-- 서명을 받았는지와 시각만 돌려준다(이름·서명은 돌려주지 않는다).
create or replace function public.registration_pre_consent_status(p_ids uuid[])
returns table (registration_id uuid, signed_at timestamptz)
language sql stable security definer set search_path to 'public'
as $$
  select c.registration_id, c.signed_at
  from public.registration_pre_consents c
  where c.registration_id = any (p_ids)
    and (c.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
$$;
revoke all on function public.registration_pre_consent_status(uuid[]) from public, anon;
grant execute on function public.registration_pre_consent_status(uuid[]) to authenticated;

-- 완료·반려된 요청에는 서명을 남기지 않는다.
create or replace function public.purge_registration_pre_consent()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
begin
  delete from public.registration_pre_consents where registration_id = new.id;
  return null;
end
$$;
revoke all on function public.purge_registration_pre_consent() from public, anon, authenticated;

drop trigger if exists customer_registrations_purge_pre_consent on public.customer_registrations;
create trigger customer_registrations_purge_pre_consent
  after update of status on public.customer_registrations
  for each row when (new.status <> 'requested')
  execute function public.purge_registration_pre_consent();
