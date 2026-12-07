-- FC별 DB 구매 기록 — 매달 몇 건 샀는지 적고, 받은(배정) 건수와 비교해 남은 건수를 본다.
create table if not exists public.lead_purchases (
  id uuid primary key default gen_random_uuid(),
  fc_id uuid not null references public.profiles(id) on delete cascade,
  month date not null,                 -- 그 달 1일
  qty integer not null check (qty > 0 and qty <= 10000),
  vendor text,                         -- DB 업체(선택)
  memo text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists lead_purchases_fc_month_idx on public.lead_purchases (fc_id, month);

alter table public.lead_purchases enable row level security;

-- 보기: 대표·관리자·총무는 전부, FC는 본인 것만
drop policy if exists lead_purchases_select on public.lead_purchases;
create policy lead_purchases_select on public.lead_purchases for select to authenticated
  using (public.is_owner_or_admin() or public.is_backoffice() or fc_id = auth.uid());
-- 입력·삭제: 대표·관리자·총무
drop policy if exists lead_purchases_write on public.lead_purchases;
create policy lead_purchases_write on public.lead_purchases for all to authenticated
  using (public.is_owner_or_admin() or public.is_backoffice())
  with check (public.is_owner_or_admin() or public.is_backoffice());

alter publication supabase_realtime add table public.lead_purchases;
