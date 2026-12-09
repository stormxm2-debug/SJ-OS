-- 화면 표시용 임시 override (데모·발표용). 실데이터를 건드리지 않고 '보이는 값'만
-- 잠깐 바꾼다. until 이 지나면 자동으로 원래 값으로 복구된다(클라이언트가 만료 확인).
-- 예: company_revenue_month = 이번 달 회사 매출 표시값.

create table if not exists public.display_overrides (
  key text primary key,
  num_value numeric,
  text_value text,
  until timestamptz not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.display_overrides enable row level security;

drop policy if exists display_overrides_select on public.display_overrides;
create policy display_overrides_select on public.display_overrides
  for select to authenticated using (true);

drop policy if exists display_overrides_write on public.display_overrides;
create policy display_overrides_write on public.display_overrides
  for all to authenticated
  using (public.is_owner_or_admin() or public.is_backoffice())
  with check (public.is_owner_or_admin() or public.is_backoffice());
