-- DB 콜 시도(1차·2차·3차 부재) 기록 — 3차까지 연결 안 되면 다른 FC와 교환을 권한다.
alter table public.leads add column if not exists call_attempts integer not null default 0;
alter table public.leads add column if not exists last_attempt_at timestamptz;
