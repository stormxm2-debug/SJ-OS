-- SJ INVEST — 팩스 승인 후 고객등록(registerOnly) 부분 완료 · 중복 등록 방지
--
--   · 여러 보험사가 함께 있는 요청(예: KB손해보험 + 삼성화재)에서 KB만 registerOnly 로 등록을 마치면
--     요청 전체를 '완료'로 바꿀 수 없다.
--   · 지금까지는 메모만 남겼기 때문에, 워커를 다시 켜거나 다른 PC 가 이어받으면 같은 요청을
--     '고객등록 진행'으로 다시 집어 KB에 같은 고객을 **중복 등록**할 수 있었다.
--   · kb_registered_at 을 남겨 "이 요청의 KB 등록은 끝났다"를 기록한다.
--       · 워커: kb_registered_at 이 있으면 그 요청을 다시 진행하지 않는다(보류).
--       · 화면: [KB 승인됨 · 고객등록 진행] 버튼 대신 '✓ KB 고객등록 완료' 배지를 보여 준다.
--       · 고객 카드(registered_insurers)에는 KB를 바로 병합하고, 남은 보험사는 관리자가 별도 처리 후 [완료].
--   · 멱등 — 다시 실행해도 안전하다. 20261225_kb_register_requested_at.sql 을 먼저 적용한 DB 를 전제로 한다.
-- ⚠ 이 파일은 운영 DB 에 자동 실행되지 않는다. 대표가 Supabase SQL 편집기에서 1회 실행한다.

-- 같은 요청에 다른 보험사가 남아 있을 때 이 보험사만 등록 완료로 표시한 시각.
alter table public.customer_registrations add column if not exists kb_registered_at timestamptz;

-- 부분 완료: 이 보험사만 등록 완료로 기록하고 요청은 '대기' 그대로 둔다.
--   · 이 보험사를 customers.registered_insurers 에 중복 없이 병합(완료 RPC 와 같은 규칙).
--   · register_requested_at 을 지워(소비해) 워커가 다시 진행 요청으로 집지 않게 한다.
--   · 요청자 본인(staff_id = auth.uid()) 또는 대표·관리자·총무(service_role 포함)만. 바뀐 요청이 있으면 true.
create or replace function public.registration_worker_mark_partial_done(
  p_registration_id uuid,
  p_note text default null,
  p_insurer_name text default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_customer_id uuid;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_insurer text := nullif(btrim(coalesce(p_insurer_name, '')), '');
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'registration_worker_mark_partial_done: 재직 직원 계정만 고객등록 요청을 바꿀 수 있습니다.'
      using errcode = '42501';
  end if;

  select r.customer_id into v_customer_id
  from public.customer_registrations r
  where r.id = p_registration_id
    and r.status = 'requested'
    and (
      v_service
      or r.staff_id = v_uid
      or public.is_owner_or_admin()
      or public.is_backoffice()
    )
  for update;

  if v_customer_id is null then
    return false;
  end if;

  update public.customer_registrations r
     set kb_registered_at = coalesce(r.kb_registered_at, now()),
         register_requested_at = null,
         note = coalesce(v_note, r.note)
   where r.id = p_registration_id;

  if v_insurer is not null then
    update public.customers c
       set registered_insurers = (
             select array_agg(x order by first_ord)
             from (
               select x, min(ord) as first_ord
               from unnest(coalesce(c.registered_insurers, '{}'::text[]) || v_insurer)
                    with ordinality as t(x, ord)
               group by x
             ) s
           ),
           updated_at = now()
     where c.id = v_customer_id;
  end if;

  return true;
end;
$$;

revoke all on function public.registration_worker_mark_partial_done(uuid, text, text) from public, anon;
grant execute on function public.registration_worker_mark_partial_done(uuid, text, text) to authenticated, service_role;

-- 진행 상태 조회 RPC 에 kb_registered_at 추가(부분 완료 배지용). 반환 컬럼이 바뀌므로 먼저 지우고 다시 만든다.
drop function if exists public.registration_pre_consent_status(uuid[]);
create function public.registration_pre_consent_status(p_ids uuid[])
returns table (
  registration_id uuid,
  signed_at timestamptz,
  faxed_at timestamptz,
  register_requested_at timestamptz,
  kb_registered_at timestamptz
)
language sql stable security definer set search_path to 'public'
as $$
  select r.id, c.signed_at, r.consent_faxed_at, r.register_requested_at, r.kb_registered_at
  from public.customer_registrations r
  left join public.registration_pre_consents c on c.registration_id = r.id
  where r.id = any (p_ids)
    and (r.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
$$;
revoke all on function public.registration_pre_consent_status(uuid[]) from public, anon;
grant execute on function public.registration_pre_consent_status(uuid[]) to authenticated;
