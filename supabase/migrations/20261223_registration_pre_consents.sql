-- KB손해보험 고객등록 서명 — 직원 휴대폰(SJ 앱)에서 받은 고객 서명을 PC 워커가 바로 이어서 쓰도록 잠시 보관한다.
--  - 동의 내용은 직원이 KB 동의서 PDF 를 직접 보여주고, 앱에서는 서명(과 동의하지 않은 항목)만 받는다.
--  - customer_registrations 는 실시간 방송(replica identity full) 대상이라, 서명은 반드시 별도 표에만 둔다.
--  - 저장: 요청을 올린 담당자 또는 대표/관리자/총무(대기 상태이고 아직 팩스 전일 때). 저장한 사람·시각은 서버가 정한다.
--  - 서명 조회·삭제: 대표/관리자/총무만. 담당자는 '받았는지·팩스 접수됐는지'만 함수로 확인한다.
--  - 팩스가 접수되거나(consent_faxed_at) 요청이 완료·반려되면 트리거가 서명을 지운다.
-- 적용 상태: 2026-12-23 대표 승인 후 운영 DB 에 적용함. 다른 회사 DB 에는 앱 배포보다 먼저 적용한다.

-- 동의서 팩스 접수 시각 — 있으면 'KB 승인 대기' (상태값 requested/done/rejected 는 그대로).
alter table public.customer_registrations add column if not exists consent_faxed_at timestamptz;

create table if not exists public.registration_pre_consents (
  registration_id uuid primary key references public.customer_registrations(id) on delete cascade,
  staff_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  signer_name text not null check (char_length(btrim(signer_name)) between 1 and 50),
  -- 동의서의 동의함 순서(1쪽 위 → 3쪽 아래) 1~9 중 고객이 동의한 번호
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
grant insert (registration_id, signer_name, agreed_items, signature_png)
  on table public.registration_pre_consents to authenticated;

drop policy if exists reg_pre_consent_insert on public.registration_pre_consents;
create policy reg_pre_consent_insert on public.registration_pre_consents
  for insert to authenticated
  with check (
    staff_id = auth.uid()
    and exists (
      select 1 from public.customer_registrations r
      where r.id = registration_pre_consents.registration_id
        and r.status = 'requested'
        and r.consent_faxed_at is null
        and (r.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
    )
  );

drop policy if exists reg_pre_consent_select on public.registration_pre_consents;
create policy reg_pre_consent_select on public.registration_pre_consents
  for select to authenticated using (public.is_owner_or_admin() or public.is_backoffice());

drop policy if exists reg_pre_consent_delete on public.registration_pre_consents;
create policy reg_pre_consent_delete on public.registration_pre_consents
  for delete to authenticated using (public.is_owner_or_admin() or public.is_backoffice());

-- 서명 받은 시각·팩스 접수 시각만 돌려준다(이름·서명은 돌려주지 않는다).
create or replace function public.registration_pre_consent_status(p_ids uuid[])
returns table (registration_id uuid, signed_at timestamptz, faxed_at timestamptz)
language sql stable security definer set search_path to 'public'
as $$
  select r.id, c.signed_at, r.consent_faxed_at
  from public.customer_registrations r
  left join public.registration_pre_consents c on c.registration_id = r.id
  where r.id = any (p_ids)
    and (r.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
$$;
revoke all on function public.registration_pre_consent_status(uuid[]) from public, anon;
grant execute on function public.registration_pre_consent_status(uuid[]) to authenticated;

-- 팩스 접수·완료·반려된 요청에는 서명을 남기지 않는다.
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
  after update of status, consent_faxed_at on public.customer_registrations
  for each row when (new.status <> 'requested' or new.consent_faxed_at is not null)
  execute function public.purge_registration_pre_consent();
