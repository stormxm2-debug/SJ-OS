-- SJ INVEST — 고객등록·엔팩스 자동화 워커 **회원별 격리** (각자 본인 요청만 처리)
--
-- 증상: 여러 회원이 각자 PC 에서 자동화 워커를 켜면, 워커가 로그인한 계정(대표·관리자) 기준으로
--       RLS 가 열려 있어 **다른 회원이 올린 고객등록 요청·OTP** 를 집어 자기 KB 계정으로 등록하거나,
--       **다른 회원이 올린 보험금 청구 팩스**를 자기 엔팩스 계정으로 보내는 일이 생겼다.
-- 해결: 워커가 로그인한 직원(auth.uid()) 본인의 요청만 읽고 바꿀 수 있게 DB 권한을 좁히고,
--       워커가 쓰는 갱신은 SECURITY DEFINER RPC 로 제공한다. 기존 관리자 화면(전체 조회·수동 완료/반려·
--       총무 확인·메모·되돌리기)은 기존 표 권한/정책 그대로라 아무것도 바뀌지 않는다.
--
-- 이 파일이 하는 일
--  (a) registration_pre_consents — 요청자 본인(staff_id = auth.uid())이 **자기 고객등록 요청**의 서명을 SELECT 가능
--      (기존 대표·관리자·총무 SELECT 정책은 그대로 유지).
--  (b) 워커 갱신용 SECURITY DEFINER RPC 3개 — 호출자가 그 요청의 staff_id 본인이거나 대표·관리자·총무(또는 service_role)일 때만:
--        · registration_worker_mark_note(p_registration_id, p_note)
--        · registration_worker_mark_faxed(p_registration_id)
--        · registration_worker_mark_done(p_registration_id, p_note, p_insurer_name)  ← customers.registered_insurers 병합 포함
--  (c) 회원별 워커 락 — app_settings 의 `registration_worker_slot:<staff_id>` 키 한 줄만
--      본인이 INSERT/UPDATE 가능(다른 회원 키·옛 공용 키 `registration_worker_slot` 는 그대로 대표·관리자만).
--  (d) enfax_fax_queue_claim / enfax_fax_queue_finish — 선점은 **requested_by = auth.uid() 인 자기 요청만**
--      (service_role 은 예외 — 서버·관리 도구용). 마감은 요청자 본인 또는 대표·관리자·총무.
--
-- 전제: 20261223_registration_pre_consents.sql · 20261224_registration_pre_consents_max12.sql ·
--       20261224_enfax_fax_queue.sql 이 이미 적용된 DB.
-- 적용: Supabase SQL 편집기에서 이 파일 전체를 1회 실행한다. **멱등** — 다시 실행해도 안전하다.
-- ⚠ 이 파일은 운영 DB 에 자동 실행되지 않는다. 대표가 병합 후 직접 1회 실행한다.

-- ── (a) 요청자 본인: 자기 고객등록 요청의 서명 SELECT ───────────────────────────
drop policy if exists reg_pre_consent_select_own on public.registration_pre_consents;
create policy reg_pre_consent_select_own on public.registration_pre_consents
  for select to authenticated
  using (
    exists (
      select 1 from public.customer_registrations r
      where r.id = registration_pre_consents.registration_id
        and r.staff_id = auth.uid()
    )
  );

-- ── (b) 워커 갱신용 SECURITY DEFINER RPC ───────────────────────────────────────

-- 메모 저장(상태 유지). 바뀐 요청이 있으면 true.
create or replace function public.registration_worker_mark_note(p_registration_id uuid, p_note text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_note text := left(btrim(coalesce(p_note, '')), 2000);
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'registration_worker_mark_note: 재직 직원 계정만 고객등록 요청을 바꿀 수 있습니다.'
      using errcode = '42501';
  end if;
  if v_note = '' then
    raise exception 'registration_worker_mark_note: 메모 내용이 비어 있습니다.'
      using errcode = '22023';
  end if;

  update public.customer_registrations r
     set note = v_note
   where r.id = p_registration_id
     and (
       v_service
       or r.staff_id = v_uid
       or public.is_owner_or_admin()
       or public.is_backoffice()
     );
  return found;
end;
$$;

revoke all on function public.registration_worker_mark_note(uuid, text) from public, anon;
grant execute on function public.registration_worker_mark_note(uuid, text) to authenticated, service_role;

-- 동의서 팩스 접수 표시(consent_faxed_at). 저장된 고객 서명은 기존 트리거가 지운다.
create or replace function public.registration_worker_mark_faxed(p_registration_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'registration_worker_mark_faxed: 재직 직원 계정만 고객등록 요청을 바꿀 수 있습니다.'
      using errcode = '42501';
  end if;

  update public.customer_registrations r
     set consent_faxed_at = coalesce(r.consent_faxed_at, now())
   where r.id = p_registration_id
     and (
       v_service
       or r.staff_id = v_uid
       or public.is_owner_or_admin()
       or public.is_backoffice()
     );
  return found;
end;
$$;

revoke all on function public.registration_worker_mark_faxed(uuid) from public, anon;
grant execute on function public.registration_worker_mark_faxed(uuid) to authenticated, service_role;

-- 등록 완료 처리: status='done' · processed_at=now() · processed_by=호출자 ·
-- (p_note 가 있으면 note 덮어쓰기) · (p_insurer_name 이 있으면) customers.registered_insurers 에 중복 없이 병합.
create or replace function public.registration_worker_mark_done(
  p_registration_id uuid,
  p_note text default null,
  p_insurer_name text default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_customer_id uuid;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_insurer text := nullif(btrim(coalesce(p_insurer_name, '')), '');
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'registration_worker_mark_done: 재직 직원 계정만 고객등록 요청을 바꿀 수 있습니다.'
      using errcode = '42501';
  end if;

  select r.customer_id into v_customer_id
  from public.customer_registrations r
  where r.id = p_registration_id
    and (
      v_service
      or r.staff_id = v_uid
      or public.is_owner_or_admin()
      or public.is_backoffice()
    )
  for update;

  if v_customer_id is null then
    return false;
  end if;

  update public.customer_registrations r
     set status = 'done',
         note = coalesce(v_note, r.note),
         processed_at = now(),
         processed_by = coalesce(v_uid, r.processed_by)
   where r.id = p_registration_id;

  if v_insurer is not null then
    update public.customers c
       set registered_insurers = (
             select array_agg(x order by first_ord)
             from (
               select x, min(ord) as first_ord
               from unnest(coalesce(c.registered_insurers, '{}'::text[]) || v_insurer)
                    with ordinality as t(x, ord)
               group by x
             ) s
           ),
           updated_at = now()
     where c.id = v_customer_id;
  end if;

  return true;
end;
$$;

revoke all on function public.registration_worker_mark_done(uuid, text, text) from public, anon;
grant execute on function public.registration_worker_mark_done(uuid, text, text) to authenticated, service_role;

-- ── (c) 회원별 워커 락 — app_settings `registration_worker_slot:<staff_id>` ─────
--   워커는 로그인한 본인 staff_id 가 붙은 키 한 줄만 읽고 쓰도록 한다.
--   · 읽기: 기존 app_settings_select(재직 직원) 위에 RESTRICTIVE 정책으로 — 다른 회원의 락 키는 못 본다(대표·관리자 제외).
--   · 쓰기: 본인 키만 INSERT/UPDATE 가능. 옛 공용 키 `registration_worker_slot` / 다른 회원의 키는 기존
--           app_settings_write(대표·관리자)만 쓸 수 있다.
drop policy if exists app_settings_worker_lease_read_own on public.app_settings;
create policy app_settings_worker_lease_read_own on public.app_settings
  as restrictive
  for select to authenticated
  using (
    left(key, 25) <> 'registration_worker_slot:'
    or key = 'registration_worker_slot:' || (auth.uid())::text
    or public.is_owner_or_admin()
  );

drop policy if exists app_settings_worker_lease_insert on public.app_settings;
create policy app_settings_worker_lease_insert on public.app_settings
  for insert to authenticated
  with check (
    public.is_active_staff()
    and key = 'registration_worker_slot:' || (auth.uid())::text
  );

drop policy if exists app_settings_worker_lease_update on public.app_settings;
create policy app_settings_worker_lease_update on public.app_settings
  for update to authenticated
  using (
    public.is_active_staff()
    and key = 'registration_worker_slot:' || (auth.uid())::text
  )
  with check (
    public.is_active_staff()
    and key = 'registration_worker_slot:' || (auth.uid())::text
  );

-- ── (d) 엔팩스 대기열 — 자기 요청만 선점 · 마감 ─────────────────────────────────

create or replace function public.enfax_fax_queue_claim(p_worker text, p_kind text default 'claim')
returns setof public.enfax_fax_queue
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_worker text := left(coalesce(nullif(btrim(coalesce(p_worker, '')), ''), 'worker'), 80);
  v_kind text := coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'claim');
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'enfax_fax_queue_claim: 재직 직원 계정만 엔팩스 대기열을 가져갈 수 있습니다.'
      using errcode = '42501';
  end if;
  if not v_service and v_uid is null then
    raise exception 'enfax_fax_queue_claim: 로그인이 필요합니다.'
      using errcode = '42501';
  end if;
  if v_kind not in ('claim', 'registration') then
    raise exception 'enfax_fax_queue_claim: 알 수 없는 kind 입니다.' using errcode = '22023';
  end if;

  -- 대기 중인 가장 오래된 1건 중 **내가 요청한 것만** 잠근다.
  -- 다른 워커(다른 회원·다른 PC)가 잠근 행은 SKIP LOCKED 로 건너뛴다.
  select q.id into v_id
  from public.enfax_fax_queue q
  where q.kind = v_kind
    and q.status = 'pending'
    and (v_service or q.requested_by = v_uid)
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

create or replace function public.enfax_fax_queue_finish(p_id uuid, p_status text, p_result_note text default null)
returns setof public.enfax_fax_queue
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_status text := lower(btrim(coalesce(p_status, '')));
begin
  if not (v_service or public.is_active_staff()) then
    raise exception 'enfax_fax_queue_finish: 재직 직원 계정만 엔팩스 대기열 상태를 바꿀 수 있습니다.'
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
      and (
        v_service
        or q.requested_by = v_uid
        or public.is_owner_or_admin()
        or public.is_backoffice()
      )
    returning q.*;
end;
$$;

revoke all on function public.enfax_fax_queue_finish(uuid, text, text) from public, anon;
grant execute on function public.enfax_fax_queue_finish(uuid, text, text) to authenticated, service_role;
