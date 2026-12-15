-- 만남 기록 — 고객을 만난 뒤 '어떤 상담을 했는지'를 일정에 남긴다.
-- 약속 메모(memo)와 따로 저장해서, 기록을 써도 처음 약속 메모가 지워지지 않는다.
-- 추가만 하는 변경(기존 데이터는 그대로).

alter table public.schedule_events
  add column if not exists result_note text,
  add column if not exists next_action text,
  add column if not exists reaction text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'schedule_events_reaction_check') then
    alter table public.schedule_events
      add constraint schedule_events_reaction_check check (reaction is null or reaction in ('high', 'mid', 'low'));
  end if;
end $$;

comment on column public.schedule_events.result_note is '만남 기록 — 어떤 상담을 했는지';
comment on column public.schedule_events.next_action is '다음 할 일';
comment on column public.schedule_events.reaction is '고객 반응: high/mid/low';

-- DB(리드)를 고객으로 전환하면 그 고객을 가리킨다 → 이전 만남 기록이 고객에게 이어진다.
alter table public.leads
  add column if not exists customer_id uuid references public.customers(id) on delete set null;

create index if not exists schedule_events_lead_id_idx on public.schedule_events (lead_id) where lead_id is not null;
