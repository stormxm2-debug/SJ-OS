-- SJ INVEST — KB 보장분석 자동 받기 작업표 `coverage_analysis_jobs`
--
--  · 만드는 곳 : ① PC 워커가 KB 고객등록을 끝냈을 때 자동으로
--                ② 보장분석표 화면의 [KB에서 자동으로 받기]
--  · 하는 곳   : 요청한 직원 본인의 PC 워커(workers/kb-automation)
--        requested → running → done / failed
--  · 결과      : 읽은 담보는 기존 표 `coverage_ba_analyses` 에 저장하고, 여기에는 그 id(analysis_id)만 둔다.
--
--  이 표에는 고객 이름·주민번호·담보 내용을 두지 않는다. 고객 번호와 진행 상태만 둔다.
--
-- 권한(RLS): 재직 직원이 자기 고객에 대해 자기 이름으로 만든 작업만 보고 · 만들고 · 바꾼다. 삭제는 열지 않는다.
-- 멱등 — 다시 실행해도 안전하다.

create table if not exists public.coverage_analysis_jobs (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  registration_id uuid references public.customer_registrations(id) on delete set null,
  insurer_key text not null default 'kb손해' check (char_length(btrim(insurer_key)) between 1 and 40),
  status text not null default 'requested' check (status in ('requested', 'running', 'done', 'failed')),
  attempts integer not null default 0 check (attempts between 0 and 100),
  note text check (note is null or char_length(note) <= 500),
  analysis_id text check (analysis_id is null or char_length(analysis_id) <= 120),
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists coverage_analysis_jobs_staff_idx
  on public.coverage_analysis_jobs (staff_id, status, requested_at);
create index if not exists coverage_analysis_jobs_customer_idx
  on public.coverage_analysis_jobs (customer_id, requested_at desc);

-- 같은 고객의 같은 보험사 작업은 한 번에 하나만 — 단추를 두 번 눌러도, 완료와 단추가 겹쳐도 두 번 받지 않는다.
create unique index if not exists coverage_analysis_jobs_open_uidx
  on public.coverage_analysis_jobs (staff_id, customer_id, insurer_key)
  where status in ('requested', 'running');

alter table public.coverage_analysis_jobs enable row level security;

revoke all on public.coverage_analysis_jobs from anon, authenticated;
grant select on public.coverage_analysis_jobs to authenticated;
grant insert (customer_id, registration_id, insurer_key) on public.coverage_analysis_jobs to authenticated;
grant update (status, attempts, note, analysis_id, started_at, finished_at, updated_at) on public.coverage_analysis_jobs to authenticated;

drop policy if exists coverage_analysis_jobs_select on public.coverage_analysis_jobs;
create policy coverage_analysis_jobs_select on public.coverage_analysis_jobs
  for select to authenticated
  using (staff_id = auth.uid() and public.is_active_staff());

drop policy if exists coverage_analysis_jobs_insert on public.coverage_analysis_jobs;
create policy coverage_analysis_jobs_insert on public.coverage_analysis_jobs
  for insert to authenticated
  with check (
    staff_id = auth.uid()
    and public.is_active_staff()
    and exists (
      select 1 from public.customers c
      where c.id = customer_id and c.owner_staff_id = auth.uid()
    )
    and (
      registration_id is null
      or exists (
        select 1 from public.customer_registrations r
        where r.id = registration_id and r.staff_id = auth.uid() and r.customer_id = coverage_analysis_jobs.customer_id
      )
    )
  );

drop policy if exists coverage_analysis_jobs_update on public.coverage_analysis_jobs;
create policy coverage_analysis_jobs_update on public.coverage_analysis_jobs
  for update to authenticated
  using (staff_id = auth.uid() and public.is_active_staff())
  with check (staff_id = auth.uid());

comment on table public.coverage_analysis_jobs is
  'KB 보장분석 자동 받기 작업(요청한 직원 본인의 PC 워커가 처리). 이름·주민번호·담보 내용은 두지 않는다.';
