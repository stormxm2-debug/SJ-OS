-- SJ INVEST — 고객 '내 요청 한 장' 서버 동기화 + 건별 책임자·기한·완료 증빙 + 공개 최소 조회
--
-- 5팀 회의(m-my4ib74ine6o · 21/40 수정 후 진행) 1순위 실행안.
--   · 기존 '내 요청 한 장'(?hub=1&d=…)은 링크 자체에 요청서를 담고 기록은 기기 localStorage 에만 남았다.
--     → 이제 서버에 허브를 저장하고, 공개 링크는 추측 불가능한 난수 토큰(?hub=1&token=…)으로 연다.
--     → 테이블·RPC 가 아직 없으면(이 SQL 미적용) 프런트는 기존 localStorage 로 조용히 폴백한다(HTTP 400 배너 없음).
--   · 책임성(반박팀 치명적 약점): 건별 담당자(assignee_staff_id) · 처리기한(due_at) ·
--     인계 상태(handoff_status: assigned / pending_handoff / overdue) · 완료 증빙(completed_evidence).
--   · 안전(검사팀): 공개 조회는 최소 반환(가린 이름·담당 표시명·보낸 날짜·항목 키/상태/기존 공개링크만).
--     주민등록번호·원본 건강기록·실제 이름·전화번호·담당자 사번·증빙 메모·만료 전 토큰 메타는 돌려주지 않는다.
--     토큰은 무작위(64자리 hex = UUIDv4 2개 = 244비트) — 순번·id 로 추측할 수 없다. 만료(expires_at)·폐기(revoked_at) 지원.
--     접속기록(customer_request_hub_access_log)에 공개 조회·거부(만료/폐기)·항목 접수를 남긴다.
--     RLS: 허브·항목·접속기록은 재직 직원만, 자기 허브(작성자·담당자) 또는 대표·관리자·총무만.
--     공개 읽기·항목 접수는 아래 SECURITY DEFINER RPC 로만(anon 은 표에 직접 접근할 수 없다).
--
-- ── 보관기한·파기 기준 ───────────────────────────────────────────────────────────
--   · 활성 허브: expires_at(기본 생성 +14일)까지 공개 링크로 열린다. 만료 뒤 공개 RPC 는 denied_expired 로 기록만 하고 돌려주지 않는다.
--   · 만료 또는 폐기(revoked_at) 후 90일 보관 뒤 파기 대상: public.purge_customer_request_hubs() (항목은 cascade).
--   · 접속기록(customer_request_hub_access_log)은 180일 보관 뒤 파기.
--   · 저장 금지: 주민등록번호·상세 건강기록·질병명·약 이름·전화번호·비밀번호. 이름은 가린 표시 이름(김○수)만 — 트리거가 한 번 더 가린다.
--   · 파기 실행: Supabase SQL 편집기/스케줄에서 `select public.purge_customer_request_hubs();` (대표·관리자·서비스롤만).
--
-- 적용: Supabase SQL 편집기에서 이 파일 전체를 1회 실행한다. 멱등 — 다시 실행해도 안전하다.
-- ⚠ 이 파일은 운영 DB 에 자동 실행되지 않는다. 병합 전에 대표가 직접 1회 실행해 확인한다. 미적용이어도 앱은 기기 저장(임시)으로 동작한다.

-- ── 표시 이름 가리기(서버 쪽 2차 방어) — 김세종 → 김○종, 김○수 → 그대로, 홍길 → 홍○ ──
create or replace function public.mask_hub_display_name(p text)
returns text
language plpgsql
immutable
set search_path to 'public'
as $$
declare
  s text;
  n integer;
begin
  s := regexp_replace(coalesce(p, ''), '[^가-힣ㄱ-ㅎA-Za-z○*]', '', 'g');
  if s = '' then
    return '';
  end if;
  if s ~ '[○*]' then
    return left(s, 12);
  end if;
  n := char_length(s);
  if n = 1 then
    return s;
  end if;
  if n = 2 then
    return left(s, 1) || '○';
  end if;
  return left(s, 1) || repeat('○', least(n - 2, 3)) || right(s, 1);
end;
$$;

-- ── 허브(요청 묶음) ─────────────────────────────────────────────────────────────
create table if not exists public.customer_request_hubs (
  id uuid primary key default gen_random_uuid(),
  -- 공개 링크 토큰: 무작위 UUID 2개를 이어 붙인 64자리 hex(244비트). 순번·id 로 추측 불가. 클라이언트는 넣을 수 없다(기본값만).
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  -- 가운데를 가린 표시 이름만 (예: 김○수). 숫자(주민번호·전화번호)는 저장하지 않는다.
  display_name text not null check (char_length(btrim(display_name)) between 1 and 40 and display_name !~ '[0-9]'),
  fc_label text not null default '담당 설계사' check (char_length(btrim(fc_label)) between 1 and 30 and fc_label !~ '[0-9]'),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  -- ── 책임성: 건별 담당자 · 처리기한 · 인계 상태 · 완료 증빙 ────────────────────────
  assignee_staff_id uuid references public.profiles(id) on delete set null,
  due_at timestamptz,
  -- assigned = 담당자 지정됨 / pending_handoff = 담당자 없음·인계 대기 / overdue = 처리기한 지남(미완료)
  handoff_status text not null default 'pending_handoff' check (handoff_status in ('assigned', 'pending_handoff', 'overdue')),
  -- 완료 증빙 메모/링크(500자 이하). 주민등록번호·휴대폰 번호 모양은 저장하지 않는다.
  completed_evidence text check (
    completed_evidence is null
    or (
      char_length(completed_evidence) <= 500
      and completed_evidence !~ '[0-9]{6}-?[0-9]{7}'
      and completed_evidence !~ '(^|[^0-9])01[016789][-. ]?[0-9]{3,4}[-. ]?[0-9]{4}'
    )
  ),
  -- ── 만료 · 폐기 ────────────────────────────────────────────────────────────────
  expires_at timestamptz not null default (now() + interval '14 days'),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_request_hubs_expires_check check (expires_at > created_at),
  constraint customer_request_hubs_assigned_check check (handoff_status <> 'assigned' or assignee_staff_id is not null),
  constraint customer_request_hubs_token_check check (token ~ '^[0-9a-f]{32,128}$')
);

create index if not exists customer_request_hubs_assignee_idx
  on public.customer_request_hubs (assignee_staff_id, handoff_status, due_at);
create index if not exists customer_request_hubs_created_by_idx
  on public.customer_request_hubs (created_by, created_at desc);
create index if not exists customer_request_hubs_expiry_idx
  on public.customer_request_hubs (expires_at, revoked_at);

-- ── 허브 항목(심평원·보험금 청구·동의서 서명) ───────────────────────────────────────
create table if not exists public.customer_request_hub_items (
  id uuid primary key default gen_random_uuid(),
  hub_id uuid not null references public.customer_request_hubs(id) on delete cascade,
  item_key text not null check (item_key in ('hira', 'claim', 'consent')),
  state text not null default 'todo' check (state in ('todo', 'received', 'done')),
  -- 고객이 누를 기존 공개 링크(불투명 r·t 토큰만). 개인정보성 쿼리 키·주민번호 모양은 저장하지 않는다.
  url text check (
    url is null
    or (
      char_length(url) <= 2048
      and url ~* '^https?://'
      and url !~* '[?&](rrn|ssn|jumin|resident|birth|birthday|birth8|dob|phone|mobile|tel|hp|caller|contact|disease|dx|diagnosis|drug|med|medicine|medication|pw|password|passwd|pass|name|patient|addr|address|account|acct)='
      and url !~ '[0-9]{6}-?[0-9]{7}'
      and url !~ '(^|[^0-9])01[016789][-. ]?[0-9]{3,4}[-. ]?[0-9]{4}'
    )
  ),
  updated_at timestamptz not null default now(),
  unique (hub_id, item_key)
);

create index if not exists customer_request_hub_items_hub_idx
  on public.customer_request_hub_items (hub_id);

-- ── 접속기록(감사 로그) ───────────────────────────────────────────────────────────
create table if not exists public.customer_request_hub_access_log (
  id bigint generated always as identity primary key,
  -- invalid_token 은 허브를 알 수 없으므로 null. 나머지는 반드시 허브가 있다.
  hub_id uuid references public.customer_request_hubs(id) on delete cascade,
  accessed_at timestamptz not null default now(),
  event text not null check (event in ('public_view', 'item_ack', 'denied_expired', 'denied_revoked', 'invalid_token')),
  actor_kind text not null default 'anon' check (actor_kind in ('anon', 'staff', 'system')),
  actor_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  constraint customer_request_hub_access_log_hub_check check (event = 'invalid_token' or hub_id is not null)
);

create index if not exists customer_request_hub_access_log_hub_idx
  on public.customer_request_hub_access_log (hub_id, accessed_at desc);
create index if not exists customer_request_hub_access_log_time_idx
  on public.customer_request_hub_access_log (accessed_at);

-- ── updated_at 자동 갱신 + 표시 이름 2차 가리기 ───────────────────────────────────
create or replace function public.touch_customer_request_hub_updated_at()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_customer_request_hubs_touch on public.customer_request_hubs;
create trigger trg_customer_request_hubs_touch
  before update on public.customer_request_hubs
  for each row execute function public.touch_customer_request_hub_updated_at();

drop trigger if exists trg_customer_request_hub_items_touch on public.customer_request_hub_items;
create trigger trg_customer_request_hub_items_touch
  before update on public.customer_request_hub_items
  for each row execute function public.touch_customer_request_hub_updated_at();

create or replace function public.guard_customer_request_hub_row()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  new.display_name := public.mask_hub_display_name(new.display_name);
  if new.display_name is null or new.display_name = '' then
    raise exception 'customer_request_hubs: 고객 표시 이름이 필요합니다.' using errcode = '22023';
  end if;
  if new.fc_label is null or btrim(new.fc_label) = '' then
    new.fc_label := '담당 설계사';
  end if;
  new.fc_label := left(regexp_replace(new.fc_label, '[0-9]', '', 'g'), 30);
  if new.handoff_status = 'assigned' and new.assignee_staff_id is null then
    new.handoff_status := 'pending_handoff';
  elsif new.handoff_status = 'pending_handoff' and new.assignee_staff_id is not null then
    new.handoff_status := 'assigned';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_customer_request_hubs_guard on public.customer_request_hubs;
create trigger trg_customer_request_hubs_guard
  before insert or update of display_name, fc_label, assignee_staff_id, handoff_status on public.customer_request_hubs
  for each row execute function public.guard_customer_request_hub_row();

-- ── RLS · 권한 ────────────────────────────────────────────────────────────────────
alter table public.customer_request_hubs enable row level security;
alter table public.customer_request_hub_items enable row level security;
alter table public.customer_request_hub_access_log enable row level security;

revoke all on table public.customer_request_hubs from anon, authenticated;
grant select on table public.customer_request_hubs to authenticated;
-- token·id·created_by·created_at·updated_at·revoked_at 은 넣을 수 없다(기본값·별도 update 만).
grant insert (display_name, fc_label, assignee_staff_id, due_at, handoff_status, completed_evidence, expires_at)
  on table public.customer_request_hubs to authenticated;
grant update (display_name, fc_label, assignee_staff_id, due_at, handoff_status, completed_evidence, expires_at, revoked_at)
  on table public.customer_request_hubs to authenticated;
grant delete on table public.customer_request_hubs to authenticated;

drop policy if exists customer_request_hubs_select on public.customer_request_hubs;
create policy customer_request_hubs_select on public.customer_request_hubs
  for select to authenticated
  using (
    public.is_active_staff()
    and (
      created_by = auth.uid()
      or assignee_staff_id = auth.uid()
      or public.is_owner_or_admin()
      or public.is_backoffice()
    )
  );

drop policy if exists customer_request_hubs_insert on public.customer_request_hubs;
create policy customer_request_hubs_insert on public.customer_request_hubs
  for insert to authenticated
  with check (
    public.is_active_staff()
    and created_by = auth.uid()
    and (assignee_staff_id = auth.uid() or assignee_staff_id is null or public.is_owner_or_admin() or public.is_backoffice())
  );

drop policy if exists customer_request_hubs_update on public.customer_request_hubs;
create policy customer_request_hubs_update on public.customer_request_hubs
  for update to authenticated
  using (
    public.is_active_staff()
    and (
      created_by = auth.uid()
      or assignee_staff_id = auth.uid()
      or public.is_owner_or_admin()
      or public.is_backoffice()
    )
  )
  with check (
    public.is_active_staff()
    and (
      created_by = auth.uid()
      or assignee_staff_id = auth.uid()
      or public.is_owner_or_admin()
      or public.is_backoffice()
    )
  );

drop policy if exists customer_request_hubs_delete on public.customer_request_hubs;
create policy customer_request_hubs_delete on public.customer_request_hubs
  for delete to authenticated
  using (
    public.is_active_staff()
    and (created_by = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
  );

revoke all on table public.customer_request_hub_items from anon, authenticated;
grant select, delete on table public.customer_request_hub_items to authenticated;
grant insert (hub_id, item_key, state, url) on table public.customer_request_hub_items to authenticated;
grant update (state, url) on table public.customer_request_hub_items to authenticated;

drop policy if exists customer_request_hub_items_select on public.customer_request_hub_items;
create policy customer_request_hub_items_select on public.customer_request_hub_items
  for select to authenticated
  using (exists (select 1 from public.customer_request_hubs h where h.id = customer_request_hub_items.hub_id));

drop policy if exists customer_request_hub_items_insert on public.customer_request_hub_items;
create policy customer_request_hub_items_insert on public.customer_request_hub_items
  for insert to authenticated
  with check (
    public.is_active_staff()
    and exists (
      select 1 from public.customer_request_hubs h
      where h.id = customer_request_hub_items.hub_id
        and (h.created_by = auth.uid() or h.assignee_staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
    )
  );

drop policy if exists customer_request_hub_items_update on public.customer_request_hub_items;
create policy customer_request_hub_items_update on public.customer_request_hub_items
  for update to authenticated
  using (
    public.is_active_staff()
    and exists (
      select 1 from public.customer_request_hubs h
      where h.id = customer_request_hub_items.hub_id
        and (h.created_by = auth.uid() or h.assignee_staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
    )
  )
  with check (
    public.is_active_staff()
    and exists (
      select 1 from public.customer_request_hubs h
      where h.id = customer_request_hub_items.hub_id
        and (h.created_by = auth.uid() or h.assignee_staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
    )
  );

drop policy if exists customer_request_hub_items_delete on public.customer_request_hub_items;
create policy customer_request_hub_items_delete on public.customer_request_hub_items
  for delete to authenticated
  using (
    public.is_active_staff()
    and exists (
      select 1 from public.customer_request_hubs h
      where h.id = customer_request_hub_items.hub_id
        and (h.created_by = auth.uid() or h.assignee_staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
    )
  );

-- 접속기록: 쓰기는 SECURITY DEFINER 함수만. 조회는 대표·관리자·총무만.
revoke all on table public.customer_request_hub_access_log from anon, authenticated;
grant select on table public.customer_request_hub_access_log to authenticated;

drop policy if exists customer_request_hub_access_log_select on public.customer_request_hub_access_log;
create policy customer_request_hub_access_log_select on public.customer_request_hub_access_log
  for select to authenticated
  using (public.is_owner_or_admin() or public.is_backoffice());

-- ── 공개 RPC: 유효한(만료·폐기 전) 토큰으로 최소 정보만 돌려준다 ─────────────────────
create or replace function public.get_customer_request_hub(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_token text := btrim(coalesce(p_token, ''));
  v_hub public.customer_request_hubs;
  v_items jsonb;
begin
  if v_token = '' or char_length(v_token) < 24 or char_length(v_token) > 128 or v_token !~ '^[A-Za-z0-9_-]+$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  select * into v_hub from public.customer_request_hubs h where h.token = v_token;
  if not found then
    insert into public.customer_request_hub_access_log (hub_id, event, actor_kind, metadata)
    values (null, 'invalid_token', 'anon', jsonb_build_object('token_length', char_length(v_token)));
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  if v_hub.revoked_at is not null then
    insert into public.customer_request_hub_access_log (hub_id, event, actor_kind)
    values (v_hub.id, 'denied_revoked', 'anon');
    return jsonb_build_object('ok', false, 'reason', 'revoked');
  end if;

  if v_hub.expires_at <= now() then
    insert into public.customer_request_hub_access_log (hub_id, event, actor_kind)
    values (v_hub.id, 'denied_expired', 'anon');
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object('key', i.item_key, 'state', i.state, 'url', i.url)
      order by array_position(array['hira', 'claim', 'consent'], i.item_key)
    ),
    '[]'::jsonb
  )
  into v_items
  from public.customer_request_hub_items i
  where i.hub_id = v_hub.id;

  insert into public.customer_request_hub_access_log (hub_id, event, actor_kind)
  values (v_hub.id, 'public_view', 'anon');

  -- 최소 반환: 가린 이름 · 담당 표시명 · 보낸 날짜 · 항목(키/상태/기존 공개링크)만.
  -- id·token·created_by·assignee·due_at·handoff_status·completed_evidence·expires_at 은 돌려주지 않는다.
  return jsonb_build_object(
    'ok', true,
    'name', v_hub.display_name,
    'fc', v_hub.fc_label,
    'createdAt', to_char(v_hub.created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD'),
    'items', v_items
  );
end;
$$;

revoke all on function public.get_customer_request_hub(text) from public, authenticated;
grant execute on function public.get_customer_request_hub(text) to anon, authenticated, service_role;

-- ── 공개 RPC: 고객이 항목을 누르면 'todo → received' 만 올린다(완료는 직원만) ───────
create or replace function public.ack_customer_request_hub_item(p_token text, p_item_key text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_token text := btrim(coalesce(p_token, ''));
  v_key text := lower(btrim(coalesce(p_item_key, '')));
  v_hub public.customer_request_hubs;
  v_state text;
begin
  if v_token = '' or char_length(v_token) < 24 or char_length(v_token) > 128 or v_token !~ '^[A-Za-z0-9_-]+$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  if v_key not in ('hira', 'claim', 'consent') then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  select * into v_hub from public.customer_request_hubs h where h.token = v_token;
  if not found then
    insert into public.customer_request_hub_access_log (hub_id, event, actor_kind, metadata)
    values (null, 'invalid_token', 'anon', jsonb_build_object('token_length', char_length(v_token)));
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  if v_hub.revoked_at is not null then
    insert into public.customer_request_hub_access_log (hub_id, event, actor_kind)
    values (v_hub.id, 'denied_revoked', 'anon');
    return jsonb_build_object('ok', false, 'reason', 'revoked');
  end if;

  if v_hub.expires_at <= now() then
    insert into public.customer_request_hub_access_log (hub_id, event, actor_kind)
    values (v_hub.id, 'denied_expired', 'anon');
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  update public.customer_request_hub_items i
  set state = case when i.state = 'todo' then 'received' else i.state end,
      updated_at = now()
  where i.hub_id = v_hub.id
    and i.item_key = v_key
  returning i.state into v_state;

  if v_state is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  insert into public.customer_request_hub_access_log (hub_id, event, actor_kind, metadata)
  values (v_hub.id, 'item_ack', 'anon', jsonb_build_object('item_key', v_key));

  return jsonb_build_object('ok', true, 'key', v_key, 'state', v_state);
end;
$$;

revoke all on function public.ack_customer_request_hub_item(text, text) from public, authenticated;
grant execute on function public.ack_customer_request_hub_item(text, text) to anon, authenticated, service_role;

-- ── 보관기한 지난 허브·접속기록 파기(대표·관리자·서비스롤만) ──────────────────────────
create or replace function public.purge_customer_request_hubs()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_deleted integer := 0;
begin
  if not (public.is_owner_or_admin() or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'purge_customer_request_hubs: 대표·관리자 또는 서비스롤만 실행할 수 있습니다.' using errcode = '42501';
  end if;

  -- 보관기한(만료·폐기 후 90일) 지난 허브 — 항목·접속기록은 cascade 로 함께 지워진다.
  delete from public.customer_request_hubs h
  where h.expires_at < now() - interval '90 days'
     or (h.revoked_at is not null and h.revoked_at < now() - interval '90 days');
  get diagnostics v_deleted = row_count;

  -- 접속기록은 180일 보관.
  delete from public.customer_request_hub_access_log where accessed_at < now() - interval '180 days';

  return v_deleted;
end;
$$;

revoke all on function public.purge_customer_request_hubs() from public, anon;
grant execute on function public.purge_customer_request_hubs() to authenticated, service_role;

comment on table public.customer_request_hubs is
  '고객 내 요청 한 장 허브. 공개 링크는 무작위 token(64 hex)으로 열고 만료(expires_at, 기본 +14일)·폐기(revoked_at) 후에는 공개 RPC 가 돌려주지 않는다. 보관기한·파기 기준: 만료·폐기 후 90일 보관 뒤 purge_customer_request_hubs() 로 파기, 접속기록 180일. 주민등록번호·상세 건강기록·실제 이름·전화번호는 저장하지 않는다(가린 표시 이름만).';
comment on column public.customer_request_hubs.assignee_staff_id is '건별 담당자(직원 profiles.id). 없으면 pending_handoff(미처리).';
comment on column public.customer_request_hubs.due_at is '처리기한. 지나도록 미완료면 handoff_status=overdue(지연)로 화면·동기화가 기록한다.';
comment on column public.customer_request_hubs.completed_evidence is '완료 증빙 메모/링크(500자 이하, 주민등록번호·휴대폰 번호 모양 금지).';
comment on table public.customer_request_hub_access_log is
  '고객 요청 허브 접속기록(감사 로그). 공개 조회·항목 접수·만료/폐기 거부를 남긴다. 쓰기는 SECURITY DEFINER 함수만, 조회는 대표·관리자·총무만. 180일 보관 뒤 purge_customer_request_hubs() 로 파기.';
