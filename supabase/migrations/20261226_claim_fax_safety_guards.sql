-- 자동청구 팩스(send-claim-fax · claim_fax_targets) 안전 가드 — 2026-12-26 5팀 판정 2순위.
--
--  1) 결과불명 상태('unknown') 허용 — 시간 초과·네트워크 오류·솔라피 5xx 로 발송 여부를 확인하지 못한 상태.
--     다시 보내면 이중 접수가 될 수 있어 총무 수신 확인 전에는 재발송하지 않는다.
--  2) idempotency request_id — 한 번의 발송 요청(requestId)이 어떤 대상을 'sending' 으로 점유했는지 기록.
--     발송 점유는 status 조건부 UPDATE 라 같은 대상에 두 요청이 동시에 와도 한 번만 'sending' 이 된다.
--  3) 총무 수신 여부 확인 완료(receipt_confirmed_at · receipt_confirmed_by) — 결과불명 재발송 잠금을 푸는 체크.
--  4) RPC confirm_claim_fax_receipt(p_target_id) — 제출 소유자·대표/관리자·총무(back-office)만 체크할 수 있다.
--
-- ⚠ 이 SQL 이 아직 적용되지 않은 DB 에서도 앱·엣지 함수는 동작한다:
--   새 컬럼(42703/PGRST204)이나 'unknown' CHECK(23514) 오류가 나면 엣지 함수가 결과불명을
--   failed + '[결과불명] ' 표식으로 저장한다(화면은 그 표식도 결과불명으로 읽는다).
--   단, 총무 수신 확인 체크 저장(RPC)과 결과불명 재발송 해제는 이 SQL 이 적용된 뒤에만 저장된다(안전한 방향으로 잠김 유지).
--
-- 적용: Supabase Dashboard > SQL Editor 에서 이 파일을 실행(자동 마이그레이션은 파일명 정리 전까지 꺼져 있음).

alter table public.claim_fax_targets add column if not exists request_id text;
alter table public.claim_fax_targets add column if not exists receipt_confirmed_at timestamptz;
alter table public.claim_fax_targets
  add column if not exists receipt_confirmed_by uuid references public.profiles(id) on delete set null;

create index if not exists claim_fax_targets_request_idx on public.claim_fax_targets (request_id);

-- status CHECK: 결과불명('unknown') 추가
alter table public.claim_fax_targets drop constraint if exists claim_fax_targets_status_check;
alter table public.claim_fax_targets
  add constraint claim_fax_targets_status_check
  check (status in ('queued', 'sending', 'sent', 'failed', 'unknown'));

-- 총무 수신 여부 확인 완료 체크.
--  - 상태(status)는 바꾸지 않는다 — '결과불명' 이라는 사실은 그대로 두고 확인 시각·확인자만 남긴다.
--  - 호출자: 제출 소유자(그 FC) · 대표/관리자 · 총무(back-office)만.
create or replace function public.confirm_claim_fax_receipt(p_target_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ok boolean;
begin
  select exists (
    select 1
    from public.claim_fax_targets t
    join public.claim_fax_submissions s on s.id = t.submission_id
    where t.id = p_target_id
      and (s.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
  ) into v_ok;
  if not v_ok then
    raise exception '수신 확인을 저장할 권한이 없습니다.' using errcode = '42501';
  end if;

  update public.claim_fax_targets
     set receipt_confirmed_at = coalesce(receipt_confirmed_at, now()),
         receipt_confirmed_by = coalesce(receipt_confirmed_by, auth.uid())
   where id = p_target_id;
  return true;
end
$$;

revoke all on function public.confirm_claim_fax_receipt(uuid) from public, anon;
grant execute on function public.confirm_claim_fax_receipt(uuid) to authenticated;
