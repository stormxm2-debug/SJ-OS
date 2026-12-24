-- SJ INVEST — 엔팩스(PC 워커) 팩스 발송 대기열 `enfax_fax_queue`
--
--  · ③ 보험금 청구 Step 4 [📠 엔팩스로 보내기] → 이 대기열에 kind='claim' · status='pending' 으로 등록.
--  · PC 워커(workers/kb-automation)가 www.enfax.com 으로 보낸다:
--        pending → processing → sent / failed      (요청자가 취소하면 canceled)
--  · PDF 본문은 공개 트래픽에 싣지 않는다 — 비공개 Storage 버킷 `claim-fax` 의
--    `{요청자 uid}/enfax/{id}.pdf` 에만 두고, 이 표에는 경로(file_path)만 적는다.
--  · 고객 이름·보험사명은 표시용 최소 정보만 둔다. 주민번호·서명·비밀번호·OTP 는 두지 않는다.
--
-- 권한(RLS)
--  · 조회  : 재직 직원 — 자기 요청(requested_by = auth.uid()) 또는 대표·관리자·총무
--  · 등록  : 재직 직원 — 자기 이름으로 kind='claim' · status='pending' 만 (컬럼 권한으로 위조 불가)
--  · 수정  : authenticated 에게 UPDATE 권한을 주지 않는다 — 아래 SECURITY DEFINER 함수로만.
--  · 선점  : enfax_fax_queue_claim() — pending 1건을 FOR UPDATE SKIP LOCKED 로 원자적으로 processing.
--            두 워커가 동시에 불러도 같은 행을 두 번 가져가지 않는다(중복 발송 방지).
--  · 마감  : enfax_fax_queue_finish() — processing 인 행만 sent/failed/canceled 로. sent_at 은 서버가 정한다.
--  · 취소  : enfax_fax_queue_cancel() — requested_by 본인(대기 중일 때) 또는 대표·관리자·총무.
--
-- 적용: Supabase SQL 편집기에서 이 파일 전체를 1회 실행한다. 멱등 — 다시 실행해도 안전하다.
-- ⚠ 이 파일은 운영 DB 에 자동 실행되지 않는다. 대표가 병합 후 직접 1회 실행한다.

create table if not exists public.enfax_fax_queue (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'claim' check (kind in ('claim', 'registration')),
  customer_name text check (customer_name is null or char_length(customer_name) <= 80),
  insurer_name text not null check (char_length(btrim(insurer_name)) between 1 and 80),
  -- 공식 등록·검증된 수신 FAX 번호 (숫자만 8~15자리, 예: 05051611166)
  fax_number text not null check (fax_number ~ '^[0-9]{8,15}$'),
  file_path text not null check (char_length(btrim(file_path)) between 3 and 400),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'canceled')),
  requested_by uuid default auth.uid() references public.profiles(id) on delete set null,
  claimed_by_worker text check (claimed_by_worker is null or char_length(claimed_by_worker) <= 80),
  result_note text check (result_note is null or char_length(result_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint enfax_fax_queue_sent_at_check check ((status = 'sent') = (sent_at is not null))
);

create index if not exists enfax_fax_queue_claim_idx
  on public.enfax_fax_queue (kind, status, created_at);

alter table public.enfax_fax_queue enable row level security;

revoke all on table public.enfax_fax_queue from anon, authenticated;
grant select on table public.enfax_fax_queue to authenticated;
-- 넣을 수 있는 컬럼만 연다 — status·requested_by·claimed_by_worker·sent_at·result_note 는 서버 기본값/함수만.
grant insert (kind, customer_name, insurer_name, fax_number, file_path, file_name)
  on table public.enfax_fax_queue to authenticated;

drop policy if exists enfax_queue_select on public.enfax_fax_queue;
create policy enfax_queue_select on public.enfax_fax_queue
  for select to authenticated
  using (
    public.is_active_staff()
    and (requested_by = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
  );

drop policy if exists enfax_queue_insert on public.enfax_fax_queue;
create policy enfax_queue_insert on public.enfax_fax_queue
  for insert to authenticated
  with check (
    public.is_active_staff()
    and requested_by = auth.uid()
    and status = 'pending'
    and kind = 'claim'
    and claimed_by_worker is null
    and sent_at is null
    and result_note is null
  );

-- ── 워커: pending 1건을 원자적으로 processing 선점 ────────────────────────────
create or replace function public.enfax_fax_queue_claim(p_worker text, p_kind text default 'claim')
returns setof public.enfax_fax_queue
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_worker text := left(coalesce(nullif(btrim(coalesce(p_worker, '')), ''), 'worker'), 80);
  v_kind text := coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'claim');
begin
  if not (
    public.is_owner_or_admin()
    or public.is_backoffice()
    or coalesce(auth.role(), '') = 'service_role'
  ) then
    raise exception 'enfax_fax_queue_claim: 대표·관리자·총무 계정만 엔팩스 대기열을 가져갈 수 있습니다.'
      using errcode = '42501';
  end if;
  if v_kind not in ('claim', 'registration') then
    raise exception 'enfax_fax_queue_claim: 알 수 없는 kind 입니다.' using errcode = '22023';
  end if;

  -- 대기 중인 가장 오래된 1건을 잠근다. 다른 워커가 잠근 행은 SKIP LOCKED 로 건너뛴다.
  select q.id into v_id
  from public.enfax_fax_queue q
  where q.kind = v_kind
    and q.status = 'pending'
  order by q.created_at asc, q.id asc
  for update skip locked
  limit 1;

  if v_id is null then
    return;
  end if;

  return query
    update public.enfax_fax_queue q
    set status = 'processing',
        claimed_by_worker = v_worker,
        updated_at = now()
    where q.id = v_id
    returning q.*;
end;
$$;

revoke all on function public.enfax_fax_queue_claim(text, text) from public, anon;
grant execute on function public.enfax_fax_queue_claim(text, text) to authenticated, service_role;

-- ── 워커: processing 행을 sent / failed / canceled 로 마감 ─────────────────────
create or replace function public.enfax_fax_queue_finish(p_id uuid, p_status text, p_result_note text default null)
returns setof public.enfax_fax_queue
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text := lower(btrim(coalesce(p_status, '')));
begin
  if not (
    public.is_owner_or_admin()
    or public.is_backoffice()
    or coalesce(auth.role(), '') = 'service_role'
  ) then
    raise exception 'enfax_fax_queue_finish: 대표·관리자·총무 계정만 엔팩스 대기열 상태를 바꿀 수 있습니다.'
      using errcode = '42501';
  end if;
  if v_status not in ('sent', 'failed', 'canceled') then
    raise exception 'enfax_fax_queue_finish: sent·failed·canceled 만 허용됩니다.' using errcode = '22023';
  end if;

  return query
    update public.enfax_fax_queue q
    set status = v_status,
        result_note = nullif(left(btrim(coalesce(p_result_note, '')), 500), ''),
        sent_at = case when v_status = 'sent' then now() else null end,
        updated_at = now()
    where q.id = p_id
      and q.status = 'processing'
    returning q.*;
end;
$$;

revoke all on function public.enfax_fax_queue_finish(uuid, text, text) from public, anon;
grant execute on function public.enfax_fax_queue_finish(uuid, text, text) to authenticated, service_role;

-- ── 요청자: 아직 보내기 전(pending)인 자기 요청 취소 ───────────────────────────
create or replace function public.enfax_fax_queue_cancel(p_id uuid)
returns setof public.enfax_fax_queue
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if auth.uid() is null then
    raise exception 'enfax_fax_queue_cancel: 로그인이 필요합니다.' using errcode = '42501';
  end if;

  return query
    update public.enfax_fax_queue q
    set status = 'canceled',
        result_note = coalesce(q.result_note, '요청자가 취소'),
        updated_at = now()
    where q.id = p_id
      and q.status = 'pending'
      and (
        q.requested_by = auth.uid()
        or public.is_owner_or_admin()
        or public.is_backoffice()
      )
    returning q.*;
end;
$$;

revoke all on function public.enfax_fax_queue_cancel(uuid) from public, anon;
grant execute on function public.enfax_fax_queue_cancel(uuid) to authenticated;

-- 화면 상태 배지가 바뀌는 즉시 보이도록 실시간 방송에 올린다(등록 안 돼도 화면은 폴링으로 동작).
do $$
begin
  begin
    alter publication supabase_realtime add table public.enfax_fax_queue;
  exception when duplicate_object then null;
  end;
end $$;
