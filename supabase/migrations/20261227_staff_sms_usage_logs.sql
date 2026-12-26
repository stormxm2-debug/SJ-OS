-- SJ INVEST — 회원별 SMS/LMS 발송 사용량·월 예상 비용 원장 (staff_sms_usage_logs)
--
-- 목적: send-hira-link-sms 엣지 함수가 솔라피 발송에 성공한 1건마다 1행을 남긴다.
--   → 관리 → 문자 사용량 화면에서 회원(직원)별 이번 달 SMS/LMS 건수·예상 금액·마지막 발송일을 본다.
--
-- ── 저장 원칙 (개인정보 최소) ─────────────────────────────────────────────────────
--   · masked_phone 은 ONLY 마스킹된 번호(010-****-1234). 번호 원문·토큰·고객 이름은 저장하지 않는다.
--     CHECK 제약이 원문 번호(01012345678 · 010-1234-5678)나 다른 모양을 아예 거부한다.
--   · provider_message_id 는 솔라피 접수 번호(messageId 또는 groupId)만.
--   · unit_cost 는 **보낸 시점의 단가 스냅샷(원)** 이다. 기본 SMS 20원 / LMS 50원(추정치)이고,
--     Edge Function 시크릿 SOLAPI_SMS_UNIT_COST · SOLAPI_LMS_UNIT_COST 로 바꿀 수 있다.
--     실제 청구는 솔라피 정산 내역 기준이며, 이 표의 금액은 참고치(예상)일 뿐이다.
--
-- ── 권한 (RLS) ───────────────────────────────────────────────────────────────────
--   · 재직 직원(is_active_staff)은 자기 행(staff_id = auth.uid())만 SELECT.
--   · 대표·관리자(is_owner_or_admin) 또는 총무비서(is_backoffice)는 전 직원 행 SELECT.
--   · 클라이언트 INSERT/UPDATE/DELETE 정책 없음 + authenticated/anon 권한 회수.
--     → 쓰기는 service_role 을 쓰는 엣지 함수(send-hira-link-sms)만.
--
-- ── 적용 ─────────────────────────────────────────────────────────────────────────
--   ⚠ 이 파일은 운영 DB 에 자동 실행되지 않는다(마이그레이션 자동 배포에서 제외됨).
--     병합 전에 대표가 Supabase SQL 편집기에서 이 파일 전체를 1회 실행해 확인한다. 멱등 — 다시 실행해도 안전하다.
--     미적용이어도 문자 발송·화면은 그대로 동작하고(엣지 함수는 경고 로그만, 화면은 '표 미적용' 배너),
--     날짜별 테스트·집계는 20261227_staff_sms_usage_logs.sql 필요.

create table if not exists public.staff_sms_usage_logs (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.profiles(id) on delete cascade,
  -- 보낸 링크 종류: hyphen_auth(심평원 간편인증) / pdf_upload(심평원 PDF 업로드)
  kind text not null check (kind in ('hyphen_auth', 'pdf_upload')),
  msg_type text not null check (msg_type in ('SMS', 'LMS')),
  -- 보낸 시점의 단가 스냅샷(원). 기본 추정치 SMS 20원 / LMS 50원, env 로 덮어쓰기 가능.
  unit_cost integer not null default 0 check (unit_cost >= 0 and unit_cost <= 1000000),
  -- ONLY 마스킹 번호: 010-****-1234. 원문 번호·토큰·고객 이름 금지.
  masked_phone text not null check (masked_phone ~ '^[0-9]{3}-\*{4}-[0-9]{4}$'),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) between 1 and 128),
  created_at timestamptz not null default now()
);

create index if not exists staff_sms_usage_logs_staff_created_idx
  on public.staff_sms_usage_logs (staff_id, created_at desc);
create index if not exists staff_sms_usage_logs_created_idx
  on public.staff_sms_usage_logs (created_at desc);

alter table public.staff_sms_usage_logs enable row level security;

-- 클라이언트는 SELECT 만. INSERT/UPDATE/DELETE 는 service_role(엣지 함수)만.
revoke all on table public.staff_sms_usage_logs from anon, authenticated;
grant select on table public.staff_sms_usage_logs to authenticated;
grant all on table public.staff_sms_usage_logs to service_role;

drop policy if exists staff_sms_usage_logs_select on public.staff_sms_usage_logs;
create policy staff_sms_usage_logs_select on public.staff_sms_usage_logs
  for select to authenticated
  using (
    (public.is_active_staff() and staff_id = auth.uid())
    or public.is_owner_or_admin()
    or public.is_backoffice()
  );
