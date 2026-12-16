-- 일정에 이름만 직접 입력한 고객의 연락처 (고객관리에 없는 고객)
alter table public.schedule_events add column if not exists manual_customer_phone text;
comment on column public.schedule_events.manual_customer_phone is '고객관리에 없는 고객을 이름으로 직접 입력한 일정의 연락처';
