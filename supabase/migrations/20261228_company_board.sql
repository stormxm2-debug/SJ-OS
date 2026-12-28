-- 회사 상황판 — 명령이 '명령 → 역질문 → 계획서 → 대표 결재 → 진행 → 완료'로 흘러가는 과정을 저장하고,
-- 직원 업무 흐름(DB 배정 → 통화 → 고객등록 → 만남·상담 → 클로징 → 계약)을 한 화면에서 보게 한다.
--
-- ── 저장 구조 ───────────────────────────────────────────────────────────────────
--   · company_jobs        — AI 팀이 맡은 일 한 건(명령·질문·계획서·결과·지금 단계).
--   · company_job_events  — 단계가 바뀐 시각과 AI 호출 기록. 지난 흐름 되돌려 보기와 비용 계산에 쓴다.
--   · company_settings    — 자동 운영 켜기/끄기, 시각, 하루 비용 한도(한 줄짜리 표).
--   직원 흐름은 새로 저장하지 않는다. 이미 있는 표(leads·customer_registrations·schedule_events·
--   performance_entries)의 시각을 company_staff_flow()가 읽어서 돌려준다.
--   → 직원 업무 표에는 트리거를 걸지 않는다(상황판이 고장 나도 직원 저장에는 영향이 없게).
--
-- ── 권한 ────────────────────────────────────────────────────────────────────────
--   · 읽기: 대표·관리자만(RLS). 고객 이름은 서버에서 가려서 내보낸다.
--   · 쓰기: 엣지 함수 ai-room(service_role)만. 화면은 표에 직접 쓰지 못한다.
--
-- ── 예약 작업 ───────────────────────────────────────────────────────────────────
--   · sj-company-jobs      — 1분마다. 할 일이 있을 때만 ai-room 을 부른다(없으면 아무것도 안 함).
--   · sj-company-retention — 매일 새벽. 1년 지난 AI 팀 기록을 지운다.
--   x-cron-secret 은 Vault 'board_cron_secret' 재사용. anon 키는 공개값.
--
-- 멱등 — 다시 실행해도 안전하다.

-- ===== 1) 표 =====
create table if not exists public.company_jobs (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles(id) on delete cascade,
  -- ceo: 사람이 넣은 명령 · morning/evening: 자동 회의·보고
  source          text not null default 'ceo' check (source in ('ceo', 'morning', 'evening')),
  -- 자동 운영이 같은 날 두 번 돌지 않게 하는 열쇠 (예: 'morning:2026-12-29')
  run_key         text unique,
  command         text not null check (length(command) between 1 and 6000),
  title           text not null default '',
  -- make: 만들기·바꾸기(계획서 필요) · answer: 질문(바로 답) · report: 자동 회의·보고
  kind            text not null default 'make' check (kind in ('make', 'answer', 'report')),
  stage           text not null default 'intake'
                  check (stage in ('intake', 'asking', 'planning', 'approval', 'working', 'done', 'stopped', 'failed')),
  -- team: AI 팀이 끝까지 · dev: 앱 개발이라 개발 요청함으로
  track           text check (track in ('team', 'dev')),
  questions       jsonb not null default '[]'::jsonb,
  qa              jsonb not null default '[]'::jsonb,
  ask_round       integer not null default 0,
  plan            text,
  plan_version    integer not null default 0,
  steps           jsonb not null default '[]'::jsonb,
  result          text,
  current_agent   text,
  current_note    text,
  dev_request_id  uuid references public.dev_requests(id) on delete set null,
  error           text,
  failed_stage    text,
  -- 서버 진행 제어: 한 번에 한 곳에서만 진행하도록 빌려 쓰는 표시
  attempts        integer not null default 0,
  run_token       uuid,
  lease_until     timestamptz,
  wait_until      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists company_jobs_created_idx on public.company_jobs (created_at desc);
create index if not exists company_jobs_open_idx on public.company_jobs (stage, updated_at) where finished_at is null;
create index if not exists company_jobs_dev_request_idx on public.company_jobs (dev_request_id) where dev_request_id is not null;

create table if not exists public.company_job_events (
  id          bigint generated always as identity primary key,
  job_id      uuid not null references public.company_jobs(id) on delete cascade,
  at          timestamptz not null default clock_timestamp(),
  -- stage: 단계가 바뀜 · work: 팀원이 한 차례를 끝냄 · ai: 그 밖의 AI 호출(비용 기록)
  kind        text not null check (kind in ('stage', 'work', 'ai')),
  stage       text not null,
  agent       text,
  note        text,
  provider    text,
  cost_usd    numeric not null default 0,
  -- 외부 AI 는 금액을 알 수 없어 어림값으로 적는다
  estimated   boolean not null default false
);
create index if not exists company_job_events_job_idx on public.company_job_events (job_id, at);
create index if not exists company_job_events_at_idx on public.company_job_events (at desc);

create table if not exists public.company_settings (
  id               integer primary key default 1 check (id = 1),
  auto_enabled     boolean not null default true,
  morning_at       time not null default '08:30' check (morning_at <= time '21:00'),
  evening_at       time not null default '19:00' check (evening_at <= time '21:00'),
  daily_limit_usd  numeric not null default 3 check (daily_limit_usd between 0 and 100),
  updated_at       timestamptz not null default now()
);
insert into public.company_settings (id) values (1) on conflict (id) do nothing;

-- ===== 2) 권한 =====
alter table public.company_jobs enable row level security;
alter table public.company_job_events enable row level security;
alter table public.company_settings enable row level security;

revoke all on public.company_jobs, public.company_job_events, public.company_settings from anon, authenticated;
grant select on public.company_jobs, public.company_job_events, public.company_settings to authenticated;
grant all on public.company_jobs, public.company_job_events, public.company_settings to service_role;

drop policy if exists company_jobs_admin_read on public.company_jobs;
create policy company_jobs_admin_read on public.company_jobs
  for select to authenticated using (public.is_owner_or_admin());
drop policy if exists company_job_events_admin_read on public.company_job_events;
create policy company_job_events_admin_read on public.company_job_events
  for select to authenticated using (public.is_owner_or_admin());
drop policy if exists company_settings_admin_read on public.company_settings;
create policy company_settings_admin_read on public.company_settings
  for select to authenticated using (public.is_owner_or_admin());

-- ===== 3) 단계 기록 =====
create or replace function public.company_jobs_before()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if new.stage in ('done', 'stopped', 'failed') then
    new.finished_at := coalesce(new.finished_at, now());
  else
    new.finished_at := null;
  end if;
  return new;
end $$;
drop trigger if exists company_jobs_before on public.company_jobs;
create trigger company_jobs_before before insert or update on public.company_jobs
  for each row execute function public.company_jobs_before();

create or replace function public.company_jobs_log_stage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.stage is distinct from old.stage then
    insert into public.company_job_events (job_id, kind, stage, note)
    values (new.id, 'stage', new.stage, case when new.stage in ('failed', 'stopped') then left(new.error, 300) end);
  end if;
  return null;
end $$;
drop trigger if exists company_jobs_log_stage on public.company_jobs;
create trigger company_jobs_log_stage after insert or update of stage on public.company_jobs
  for each row execute function public.company_jobs_log_stage();

-- 개발 요청함에서 '진행·완료'를 누르면 상황판의 카드도 따라 움직인다.
-- 여기서 오류가 나도 개발 요청함 저장은 막지 않는다.
create or replace function public.company_jobs_follow_dev_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'DELETE' then
      update public.company_jobs set stage = 'stopped', error = '개발 요청이 삭제되어 멈췄습니다.', current_note = null
       where dev_request_id = old.id and stage = 'working';
    elsif new.status is distinct from old.status then
      if new.status = 'done' then
        update public.company_jobs set stage = 'done', result = coalesce(result, '개발 요청함에서 완료로 표시했습니다.'), current_note = null
         where dev_request_id = new.id and stage = 'working';
      else
        -- 완료를 되돌리면 카드도 다시 '진행'으로
        update public.company_jobs
           set stage = 'working',
               current_note = case when new.status = 'doing' then '개발 진행 중' else '개발 요청함에 등록됨 · 개발 대기' end
         where dev_request_id = new.id and stage in ('working', 'done');
      end if;
    end if;
  exception when others then
    raise warning 'company_jobs_follow_dev_request: %', sqlerrm;
  end;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists company_jobs_follow_dev_request on public.dev_requests;
create trigger company_jobs_follow_dev_request before update of status or delete on public.dev_requests
  for each row execute function public.company_jobs_follow_dev_request();

-- ===== 4) 직원 업무 흐름 읽기 =====
/* 고객 이름 가리기: 김철수 → 김○수, 김철 → 김○. 이름 칸에 같이 적힌 전화번호 등 숫자는 뺀다. */
create or replace function public.company_mask_name(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when n = '' then '이름 없음'
    when length(n) = 1 then '○'
    when length(n) = 2 then left(n, 1) || '○'
    else left(n, 1) || repeat('○', least(length(n) - 2, 4)) || right(n, 1)
  end
  from (select btrim(regexp_replace(coalesce(p, ''), '[0-9\-\+\(\)\.\s]+', '', 'g')) as n) x
$$;

/*
 * 기간 안의 직원 업무 흐름. 부르는 사람의 권한으로 읽고(RLS), 대표·관리자가 아니면 빈 결과.
 *  stage: db(배정) · call(통화) · register(고객등록) · meet(만남·상담) · closing(클로징) · contract(계약)
 *  일정(meet·closing)의 at 은 약속 시각이라 미래일 수 있다 — 화면에서 '예정'으로 나눠 보여 준다.
 */
create or replace function public.company_staff_flow(p_from timestamptz, p_to timestamptz)
returns table (at timestamptz, stage text, kind text, staff text, label text, amount numeric, ref_id uuid)
language sql
stable
security invoker
set search_path = public
as $$
  with span as (
    select p_from as f, least(p_to, p_from + interval '32 days') as t where public.is_owner_or_admin()
  ),
  calls as (
    select l.id, l.name, l.assigned_fc_name,
           case when e.value ->> 'at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}' then (e.value ->> 'at')::timestamptz end as at,
           coalesce(e.value ->> 'outcome', 'call') as outcome
      from public.leads l
      cross join lateral jsonb_array_elements(case when jsonb_typeof(l.call_log) = 'array' then l.call_log else '[]'::jsonb end) e
     where jsonb_typeof(e.value) = 'object'
    union all
    select l.id, l.name, l.assigned_fc_name, l.first_call_at, 'call'
      from public.leads l
     where l.first_call_at is not null
       and (l.call_log is null or jsonb_typeof(l.call_log) <> 'array' or l.call_log = '[]'::jsonb)
  )
  select * from (
    select l.assigned_at as at, 'db'::text as stage, 'assigned'::text as kind, coalesce(l.assigned_fc_name, '') as staff,
           public.company_mask_name(l.name) as label, null::numeric as amount, l.id as ref_id
      from public.leads l, span
     where l.assigned_fc_id is not null and l.assigned_at >= span.f and l.assigned_at < span.t
    union all
    select c.at, 'call', c.outcome, coalesce(c.assigned_fc_name, ''), public.company_mask_name(c.name), null, c.id
      from calls c, span
     where c.at >= span.f and c.at < span.t
    union all
    select r.requested_at, 'register', 'requested', coalesce(p.name, ''), public.company_mask_name(cu.name), null, r.id
      from public.customer_registrations r
      cross join span
      left join public.customers cu on cu.id = r.customer_id
      left join public.profiles p on p.id = r.staff_id
     where r.requested_at >= span.f and r.requested_at < span.t
    union all
    select r.processed_at, 'register', r.status, coalesce(p.name, ''), public.company_mask_name(cu.name), null, r.id
      from public.customer_registrations r
      cross join span
      left join public.customers cu on cu.id = r.customer_id
      left join public.profiles p on p.id = r.staff_id
     where r.status in ('done', 'rejected') and r.processed_at >= span.f and r.processed_at < span.t
    union all
    select s.starts_at,
           case when s.type in ('closing', 'contract') then 'closing' when s.type = 'delivery' then 'contract' else 'meet' end,
           s.type, coalesce(p.name, ''),
           public.company_mask_name(coalesce(cu.name, s.manual_customer_name)), null, s.id
      from public.schedule_events s
      cross join span
      left join public.customers cu on cu.id = s.customer_id
      left join public.profiles p on p.id = s.staff_id
     where s.starts_at >= span.f and s.starts_at < span.t
       and coalesce(s.status, 'planned') <> 'cancelled'
       and s.type not in ('personal', 'internal')
    union all
    select e.created_at, 'contract', 'sale', coalesce(p.name, ''), '', e.amount, e.id
      from public.performance_entries e
      cross join span
      left join public.profiles p on p.id = e.staff_id
     where e.created_at >= span.f and e.created_at < span.t
  ) x
  where x.at is not null
  order by x.at desc
  limit 2000
$$;

/* 지금 막혀 있는 일 — 24시간 넘게 배정 안 된 DB, 전화 안 한 DB, 처리 안 된 고객등록 */
create or replace function public.company_staff_stuck()
returns table (since timestamptz, stage text, kind text, staff text, label text, ref_id uuid)
language sql
stable
security invoker
set search_path = public
as $$
  select * from (
    select l.created_at as since, 'db'::text as stage, 'unassigned'::text as kind, ''::text as staff,
           public.company_mask_name(l.name) as label, l.id as ref_id
      from public.leads l
     where l.assigned_fc_id is null and coalesce(l.status, 'new') = 'new' and l.created_at < now() - interval '24 hours'
    union all
    select l.assigned_at, 'call', 'no-call', coalesce(l.assigned_fc_name, ''), public.company_mask_name(l.name), l.id
      from public.leads l
     where l.assigned_fc_id is not null and l.status = 'new' and l.first_call_at is null
       and l.assigned_at < now() - interval '24 hours'
    union all
    select r.requested_at, 'register', 'pending', coalesce(p.name, ''), public.company_mask_name(cu.name), r.id
      from public.customer_registrations r
      left join public.customers cu on cu.id = r.customer_id
      left join public.profiles p on p.id = r.staff_id
     where r.status = 'requested' and r.requested_at < now() - interval '24 hours'
  ) x
  where public.is_owner_or_admin()
  order by x.since
  limit 200
$$;

/* AI 팀에게 주는 회사 숫자 요약 — 합계만 담고 고객·직원 이름은 넣지 않는다. */
create or replace function public.company_today_snapshot()
returns text
language sql
stable
security definer
set search_path = public
as $$
  with d as (
    select ((now() at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul' as today,
           to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM') as cur,
           to_char((now() at time zone 'Asia/Seoul') - interval '1 month', 'YYYY-MM') as prev
  )
  select concat_ws(E'\n',
    '조회 시각: ' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') || ' (한국 시간)',
    '매출 입력 — 오늘 ' || (select count(*) || '건 ' || coalesce(sum(amount), 0) || '원' from performance_entries, d where created_at >= d.today) ||
      ' · 어제 ' || (select count(*) || '건 ' || coalesce(sum(amount), 0) || '원' from performance_entries, d where created_at >= d.today - interval '1 day' and created_at < d.today) ||
      ' · 이번 달 ' || (select count(*) || '건 ' || coalesce(sum(amount), 0) || '원' from performance_entries, d where month = d.cur) ||
      ' · 지난달 전체 ' || (select count(*) || '건 ' || coalesce(sum(amount), 0) || '원' from performance_entries, d where month = d.prev),
    'DB 배정 — 오늘 ' || (select count(*) from leads, d where assigned_at >= d.today) ||
      '건 · 어제 ' || (select count(*) from leads, d where assigned_at >= d.today - interval '1 day' and assigned_at < d.today) ||
      '건 · 아직 전화 안 한 DB ' || (select count(*) from leads where status = 'new' and first_call_at is null and assigned_fc_id is not null) ||
      '건(24시간 넘음 ' || (select count(*) from leads where status = 'new' and first_call_at is null and assigned_at < now() - interval '24 hours') || '건)',
    '고객등록 — 오늘 요청 ' || (select count(*) from customer_registrations, d where requested_at >= d.today) ||
      '건 · 어제 요청 ' || (select count(*) from customer_registrations, d where requested_at >= d.today - interval '1 day' and requested_at < d.today) ||
      '건 · 처리 대기 ' || (select count(*) from customer_registrations where status = 'requested') || '건',
    '만남·상담 일정 — 어제 ' || (select count(*) from schedule_events, d where starts_at >= d.today - interval '1 day' and starts_at < d.today and status <> 'cancelled' and type not in ('personal', 'internal', 'closing', 'contract', 'delivery')) ||
      '건 · 오늘 ' || (select count(*) from schedule_events, d where starts_at >= d.today and starts_at < d.today + interval '1 day' and status <> 'cancelled' and type not in ('personal', 'internal', 'closing', 'contract', 'delivery')) ||
      '건 · 내일 ' || (select count(*) from schedule_events, d where starts_at >= d.today + interval '1 day' and starts_at < d.today + interval '2 days' and status <> 'cancelled' and type not in ('personal', 'internal', 'closing', 'contract', 'delivery')) || '건',
    '클로징 일정 — 어제 ' || (select count(*) from schedule_events, d where starts_at >= d.today - interval '1 day' and starts_at < d.today and status <> 'cancelled' and type in ('closing', 'contract')) ||
      '건 · 오늘 ' || (select count(*) from schedule_events, d where starts_at >= d.today and starts_at < d.today + interval '1 day' and status <> 'cancelled' and type in ('closing', 'contract')) || '건',
    '출근 — 오늘 ' || (select count(distinct staff_id) from attendance_records, d where type = 'check-in' and "timestamp" >= d.today) || '명',
    'AI 팀 — 대표 결재 대기 ' || (select count(*) from company_jobs where stage = 'approval') ||
      '건 · 역질문 답 대기 ' || (select count(*) from company_jobs where stage = 'asking') ||
      '건 · 진행 중 ' || (select count(*) from company_jobs where stage = 'working' and kind = 'make') ||
      '건 · 오늘 완료 ' || (select count(*) from company_jobs, d where stage = 'done' and kind = 'make' and finished_at >= d.today) || '건'
  )
$$;

/* 오늘(한국 시간) 쓴 AI 비용 */
create or replace function public.company_ai_spend_today()
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(cost_usd), 0) from public.company_job_events
   where at >= ((now() at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul'
$$;

-- ===== 5) 서버 진행 =====
/* 진행할 일 한 건을 빌린다. 같은 일을 두 곳에서 동시에 하지 않는다. */
create or replace function public.company_job_claim(p_lease_seconds integer default 170)
returns setof public.company_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.company_jobs j
     set run_token = gen_random_uuid(),
         lease_until = now() + make_interval(secs => p_lease_seconds),
         attempts = j.attempts + 1
   where j.id = (
     select c.id from public.company_jobs c
      where (c.stage in ('intake', 'planning') or (c.stage = 'working' and c.track is distinct from 'dev'))
        and (c.lease_until is null or c.lease_until < now())
        and (c.wait_until is null or c.wait_until <= now())
      order by c.updated_at
      limit 1
      for update skip locked
   )
  returning j.*;
end $$;

/* 1분마다: 정해진 시각이면 아침 회의·저녁 보고를 넣고, 할 일이 있을 때만 ai-room 을 깨운다. */
create or replace function public.company_jobs_wake()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.company_settings;
  v_now timestamp := now() at time zone 'Asia/Seoul';
  v_day text := to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD');
  v_owner uuid;
begin
  select * into s from public.company_settings where id = 1;
  if coalesce(s.auto_enabled, false) then
    select id into v_owner from public.profiles
     where role = 'owner' and coalesce(status, 'active') = 'active' order by created_at limit 1;
    if v_owner is not null then
      -- 정해진 시각부터 2시간 안에만 만든다(늦게 켜도 지난 회의를 뒤늦게 열지 않게).
      if v_now::time >= s.morning_at and v_now::time < s.morning_at + interval '2 hours' then
        insert into public.company_jobs (owner_id, source, run_key, kind, stage, track, command, title)
        values (v_owner, 'morning', 'morning:' || v_day, 'report', 'working', 'team', '아침 회의', '아침 회의 ' || v_day)
        on conflict (run_key) do nothing;
      end if;
      if v_now::time >= s.evening_at and v_now::time < s.evening_at + interval '2 hours' then
        insert into public.company_jobs (owner_id, source, run_key, kind, stage, track, command, title)
        values (v_owner, 'evening', 'evening:' || v_day, 'report', 'working', 'team', '저녁 보고', '저녁 보고 ' || v_day)
        on conflict (run_key) do nothing;
      end if;
    end if;
  end if;

  if exists (
    select 1 from public.company_jobs c
     where (c.stage in ('intake', 'planning') or (c.stage = 'working' and c.track is distinct from 'dev'))
       and (c.lease_until is null or c.lease_until < now())
       and (c.wait_until is null or c.wait_until <= now())
  ) then
    perform net.http_post(
      url := 'https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/ai-room',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imttam5sdXViamd5eGtwcHh4amVsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMxNzQ1MjMsImV4cCI6MjA5ODc1MDUyM30.7bCGFTRIx-GwZg7h4V015O1QZnKGKXumeFgqEcvbHPw',
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'board_cron_secret')
      ),
      body := '{"mode":"job-tick"}'::jsonb,
      timeout_milliseconds := 10000
    );
  end if;
end $$;

-- 함수 실행 권한 — 읽기 두 개와 비용만 화면에서 부른다. 나머지는 서버 전용.
revoke all on function public.company_mask_name(text) from public, anon;
revoke all on function public.company_staff_flow(timestamptz, timestamptz) from public, anon;
revoke all on function public.company_staff_stuck() from public, anon;
revoke all on function public.company_ai_spend_today() from public, anon;
revoke all on function public.company_today_snapshot() from public, anon, authenticated;
revoke all on function public.company_job_claim(integer) from public, anon, authenticated;
revoke all on function public.company_jobs_wake() from public, anon, authenticated;
revoke all on function public.company_jobs_before() from public, anon, authenticated;
revoke all on function public.company_jobs_log_stage() from public, anon, authenticated;
revoke all on function public.company_jobs_follow_dev_request() from public, anon, authenticated;
grant execute on function public.company_mask_name(text) to authenticated, service_role;
grant execute on function public.company_staff_flow(timestamptz, timestamptz) to authenticated;
grant execute on function public.company_staff_stuck() to authenticated;
grant execute on function public.company_ai_spend_today() to authenticated, service_role;
grant execute on function public.company_today_snapshot() to service_role;
grant execute on function public.company_job_claim(integer) to service_role;

-- ===== 6) 실시간 · 예약 =====
do $$
begin
  begin alter publication supabase_realtime add table public.company_jobs; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.company_settings; exception when duplicate_object then null; end;
  -- 개발 요청함 화면은 실시간을 구독하고 있었지만 표가 빠져 있어 45초 주기로만 바뀌었다.
  begin alter publication supabase_realtime add table public.dev_requests; exception when duplicate_object then null; end;
end $$;

select cron.schedule('sj-company-jobs', '* * * * *', $$ select public.company_jobs_wake(); $$);
select cron.schedule('sj-company-retention', '40 18 * * *', $$
  delete from public.company_jobs where created_at < now() - interval '1 year' and finished_at is not null;
$$);
