-- 소개 엔진: 자사 증권 생애주기(전달·완납·갱신·기념일·면책종료)에서 소개 타이밍 계산.
-- 증권에 생애주기 날짜·구분 추가. 소개 기회는 날짜에서 동적 계산, 처리 상태만 저장.
alter table public.customer_policies
  add column if not exists policy_kind   text default 'ours',
  add column if not exists renewal_date  date,
  add column if not exists paidup_date   date,
  add column if not exists maturity_date date;

create table if not exists public.referral_actions (
  id         uuid primary key default gen_random_uuid(),
  policy_id  uuid not null references public.customer_policies(id) on delete cascade,
  kind       text not null,
  due_date   date not null,
  staff_id   uuid not null default auth.uid(),
  status     text not null default 'done',
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (policy_id, kind, due_date)
);
alter table public.referral_actions enable row level security;

create policy refact_select on public.referral_actions
  for select to authenticated using (
    staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice()
  );
create policy refact_write on public.referral_actions
  for all to authenticated
  using (staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
  with check (staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice());
