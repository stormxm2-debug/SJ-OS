-- 총무가 고객등록 요청을 '확인함'으로 표시 → 요청한 FC·팀장이 '총무 확인 · 처리중'으로 본다.
-- (상태값 requested/done/rejected 는 그대로 두고, 확인 시각만 따로 기록한다.)
alter table public.customer_registrations
  add column if not exists checked_at timestamptz,
  add column if not exists checked_by uuid references public.profiles(id) on delete set null;
