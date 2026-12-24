-- SJ INVEST — 심평원 고객 업로드 링크 실시간 알림
--
-- 고객이 보낸 링크(?hira-upload=1)에서 STEP 1 동의를 체크하면 health-upload-public 이
-- health_record_requests 링크 행을 status='consented'·consent_at 로 UPDATE 하고,
-- PDF 업로드를 마치면 provider='upload' 행을 INSERT 한다.
-- 설계사 화면(HiraConsentLiveToast·HealthUploadPanel)이 그 변화를 supabase_realtime 으로
-- 즉시 받도록 테이블을 publication 에 넣는다. 새 테이블·새 컬럼·정책 변경 없음.
-- (RLS: 본인 staff_id 행 또는 owner/admin 만 select 가능 — realtime 도 같은 RLS 를 따른다.)
-- 등록되지 않아도 화면은 폴링 폴백(8초)으로 동작한다.

do $$
begin
  begin alter publication supabase_realtime add table public.health_record_requests;
  exception when duplicate_object then null;
  end;
end $$;
