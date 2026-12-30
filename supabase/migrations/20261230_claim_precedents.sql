-- SJ INVEST — 보험금 청구 판례·분쟁조정 자료 `claim_precedents`
--
-- 청구비서 '최대한 받기'에서 '청구해 볼 만함'의 근거로 쓰는 판례·금융분쟁조정 사례·지급 기준.
--  · 처음 목록과 분석 중 새로 찾은 사례는 status='pending'(승인 대기)로 들어온다.
--  · 대표·관리자가 승인(approved)한 것만 AI 종합 계산에 쓴다. 뺀 것은 rejected.
--  · 고객 이름·주민번호 등 개인정보는 두지 않는다 (공개된 판례·결정 요약만).
--
-- 권한(RLS)
--  · 조회: 재직 직원 — 승인된 것은 누구나, 대기·뺀 것은 대표·관리자만
--  · 추가: 재직 직원은 '승인 대기'로만 (분석 중 자동 수집용). 대표·관리자는 바로 승인 상태로도 가능
--  · 고치기·승인·빼기·삭제: 대표·관리자만
-- 멱등 — 다시 실행해도 안전하다.

create table if not exists public.claim_precedents (
  id uuid primary key default gen_random_uuid(),
  issue text not null check (char_length(btrim(issue)) between 1 and 60),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  source_type text not null default '판례' check (source_type in ('판례', '분쟁조정', '기준')),
  case_no text check (case_no is null or char_length(case_no) <= 120),
  decided_at text check (decided_at is null or decided_at ~ '^\d{4}(-\d{2})?(-\d{2})?$'),
  summary text not null default '' check (char_length(summary) <= 600),
  holding text not null default '' check (char_length(holding) <= 800),
  favorable boolean not null default true,
  keywords text[] not null default '{}',
  source_url text check (source_url is null or (char_length(source_url) <= 600 and source_url ~ '^https?://')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  origin text not null default 'seed' check (origin in ('seed', 'auto', 'manual')),
  verified boolean not null default false,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists claim_precedents_status_idx on public.claim_precedents (status, issue);
-- 같은 사건번호는 한 번만 (사건번호가 없는 기준·요약은 제외)
create unique index if not exists claim_precedents_case_uidx on public.claim_precedents (case_no) where case_no is not null;

alter table public.claim_precedents enable row level security;

revoke all on public.claim_precedents from anon, authenticated;
grant select, insert, update, delete on public.claim_precedents to authenticated;

drop policy if exists claim_precedents_select on public.claim_precedents;
create policy claim_precedents_select on public.claim_precedents
  for select to authenticated
  using (public.is_active_staff() and (status = 'approved' or public.is_owner_or_admin()));

drop policy if exists claim_precedents_insert on public.claim_precedents;
create policy claim_precedents_insert on public.claim_precedents
  for insert to authenticated
  with check (
    public.is_active_staff()
    and (status = 'pending' or public.is_owner_or_admin())
    and approved_by is null
  );

drop policy if exists claim_precedents_update on public.claim_precedents;
create policy claim_precedents_update on public.claim_precedents
  for update to authenticated
  using (public.is_owner_or_admin())
  with check (public.is_owner_or_admin());

drop policy if exists claim_precedents_delete on public.claim_precedents;
create policy claim_precedents_delete on public.claim_precedents
  for delete to authenticated
  using (public.is_owner_or_admin());

comment on table public.claim_precedents is
  '보험금 청구 판례·분쟁조정 자료. 대표·관리자가 승인한 것만 청구비서 AI 근거로 쓴다. 개인정보 없음.';
