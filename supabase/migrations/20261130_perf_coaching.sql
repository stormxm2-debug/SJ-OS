-- 실적 미달자 관리(코칭·면담)
-- 월 공통 목표금액 + 면담(코칭) 기록. 면담 메모는 대표·관리자 전용(직원 본인 비공개).
-- 신규 테이블이라 drop 구문 없이 생성한다.

create table if not exists public.monthly_sales_targets (
  month       text primary key,                 -- 'YYYY-MM'
  amount      numeric not null check (amount >= 0),
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now()
);
alter table public.monthly_sales_targets enable row level security;

-- 열람: 모든 로그인(FC 본인 자기상태용) / 설정: 대표·관리자.
create policy mst_select on public.monthly_sales_targets
  for select to authenticated using (auth.uid() is not null);
create policy mst_write on public.monthly_sales_targets
  for all to authenticated using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create table if not exists public.coaching_notes (
  id         uuid primary key default gen_random_uuid(),
  staff_id   uuid not null references public.profiles(id) on delete cascade,
  month      text,
  author_id  uuid not null default auth.uid() references public.profiles(id),
  note       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.coaching_notes enable row level security;

-- 대표·관리자 전용(직원 본인에게도 비공개).
create policy coaching_owner_admin on public.coaching_notes
  for all to authenticated using (public.is_owner_or_admin()) with check (public.is_owner_or_admin());

create index if not exists coaching_notes_staff_idx on public.coaching_notes (staff_id, created_at desc);
