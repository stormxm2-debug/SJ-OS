-- SJ INVEST — KB손해보험 팩스 승인 후 고객등록(registerOnly) 요청
--
--   · 승인 대기(consent_faxed_at) 요청 카드에서 [KB 승인됨 · 고객등록 진행] 을 누르면
--     register_requested_at 을 기록한다. 화면은 이 값을 '고객등록 진행 대기 중' 배지로 보여 준다.
--   · PC 워커는 register_requested_at 이 있는 요청만 동의서 PDF·팩스 발송을 생략하고
--     login → otp → 고객등록 화면 → 고객정보 입력 → (사람 확인 Enter) → 최종 제출 을 실행한다.
--   · 회원별 격리: 이 파일의 RPC 는 재직 직원만 호출할 수 있고,
--     요청자 본인(staff_id = auth.uid()) 또는 대표·관리자·총무(service_role 포함)만 그 요청을 바꿀 수 있다.
--     다른 회원의 요청은 false 를 돌려주고 아무것도 바꾸지 않는다.
--
-- 전제: 20261223_registration_pre_consents.sql · 20261224_kb_worker_per_staff.sql 이 적용된 DB.
-- 적용: Supabase SQL 편집기에서 이 파일 전체를 1회 실행한다. **멱등** — 다시 실행해도 안전하다.
-- ⚠ 이 파일은 운영 DB 에 자동 실행되지 않는다. 병합 후 대표가 직접 1회 실행한다.

-- 고객등록 진행 요청 시각 — 있으면 '고객등록 진행 대기 중'(상태값 requested/done/rejected 는 그대로).
alter table public.customer_registrations add column if not exists register_requested_at timestamptz;

-- 승인 대기 요청에 '고객등록 진행' 표시를 남긴다(register_requested_at).
--  · status='requested' 이고 팩스 접수(consent_faxed_at)가 끝난 요청만.
--  · 이미 표시가 있으면 시각을 바꾸지 않는다(coalesce — 다시 요청/취소로 덮어쓰지 못하게).
--  · 요청자 본인 또는 대표·관리자·총무(service_role 포함)만. 바뀐 요청이 있으면 true.
create or replace function public.registration_worker_mark_register_requested(p_registration_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'registration_worker_mark_register_requested: 재직 직원 계정만 고객등록 요청을 바꿀 수 있습니다.'
      using errcode = '42501';
  end if;

  update public.customer_registrations r
     set register_requested_at = coalesce(r.register_requested_at, now())
   where r.id = p_registration_id
     and r.status = 'requested'
     and r.consent_faxed_at is not null
     and (
       v_service
       or r.staff_id = v_uid
       or public.is_owner_or_admin()
       or public.is_backoffice()
     );
  return found;
end;
$$;

revoke all on function public.registration_worker_mark_register_requested(uuid) from public, anon;
grant execute on function public.registration_worker_mark_register_requested(uuid) to authenticated, service_role;

-- 진행 상태 조회 RPC 에 register_requested_at 추가('고객등록 진행 대기 중' 배지용).
-- 반환 컬럼이 바뀌므로 먼저 지우고 다시 만든다 — 이 파일을 다시 실행해도 안전하다.
drop function if exists public.registration_pre_consent_status(uuid[]);
create function public.registration_pre_consent_status(p_ids uuid[])
returns table (
  registration_id uuid,
  signed_at timestamptz,
  faxed_at timestamptz,
  register_requested_at timestamptz
)
language sql stable security definer set search_path to 'public'
as $$
  select r.id, c.signed_at, r.consent_faxed_at, r.register_requested_at
  from public.customer_registrations r
  left join public.registration_pre_consents c on c.registration_id = r.id
  where r.id = any (p_ids)
    and (r.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
$$;
revoke all on function public.registration_pre_consent_status(uuid[]) from public, anon;
grant execute on function public.registration_pre_consent_status(uuid[]) to authenticated;
