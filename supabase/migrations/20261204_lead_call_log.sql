-- DB 카드: 1·2·3차 통화별 결과(재전화·부재·노관심·1차상담) 기록
alter table public.leads add column if not exists call_log jsonb;
