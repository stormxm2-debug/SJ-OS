-- DB(리드)에서 '상담 잡기'로 만든 일정에 그 DB 고객을 연결 (2026-12-09) — 일정에서 DB 고객 정보를 그대로 보여 주기 위해.
alter table public.schedule_events add column if not exists lead_id uuid references public.leads(id) on delete set null;
create index if not exists schedule_events_lead_idx on public.schedule_events(lead_id) where lead_id is not null;
