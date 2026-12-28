-- SJ INVEST — PC 워커 경유 솔라피 문자 릴레이 대기열 (sms_outbox_queue)
--
-- 왜: 솔라피 SMS API 는 발신 IP 화이트리스트를 요구한다. Supabase Edge Function 은 egress IP 가
--     바뀔 수 있어 "허용되지 않은 IP" 로 거절될 때가 있다. 24시간 켜져 있는 집/사무실 PC 워커
--     (workers/kb-automation, 발신 IP 는 이미 솔라피 화이트리스트에 등록됨)가 이 대기열을
--     3초마다 집어 대신 보낸다.
--
-- 흐름
--   · send-hira-link-sms(엣지) — 솔라피가 IP 거절을 주거나 SOLAPI_RELAY_MODE=worker 이면
--       이 표에 status='pending' 으로 1행 넣고 202 { ok:true, queued:true, queueId, recipientMasked } 응답.
--   · PC 워커 — claim_next_sms_outbox() 로 pending 1건을 원자적으로 sending 선점
--       (FOR UPDATE SKIP LOCKED — 두 워커가 동시에 불러도 같은 행을 두 번 가져가지 않는다)
--       → 솔라피 POST /messages/v4/send → finish_sms_outbox(id, 'sent'|'failed', ...).
--   · finish_sms_outbox 는 같은 트랜잭션에서 recipient_to 를 NULL 로 지우고(원문 번호 즉시 삭제),
--       sent 이면 staff_sms_usage_logs 에 정확히 1행을 남긴다(sending → sent 전이는 한 번뿐).
--   · 만료: created_at + 10분(expires_at). claim_next_sms_outbox 가 부를 때마다 지난 pending 행
--       (그리고 만료 후 1분이 지난 sending 행)을 expired 로 닫고 recipient_to 를 NULL 로 지운다.
--
-- 저장 원칙 (개인정보 최소)
--   · recipient_to (원문 번호, 숫자만) 는 pending · sending 동안만 둔다.
--     sent · failed · expired 로 끝나는 순간 반드시 NULL — CHECK 제약(sms_outbox_queue_scrub_check)이 강제한다.
--   · 화면·로그에는 recipient_masked (010-****-5678) 만. 마스킹이 원문과 어긋나도 CHECK 가 거부한다.
--   · message_text 에는 고객 링크(24시간 1회용)가 들어간다 — 화면·로그에 찍지 않는다.
--
-- 권한 (RLS)
--   · 재직 직원(is_active_staff)은 자기 행(staff_id = auth.uid())만 SELECT.
--   · 대표·관리자(is_owner_or_admin) 또는 총무비서(is_backoffice)는 전 직원 행 SELECT (staff_sms_usage_logs 와 같은 패턴).
--   · 클라이언트 INSERT/UPDATE/DELETE 정책 없음 + authenticated/anon 테이블 권한 회수.
--     → 쓰기는 service_role(엣지 함수)과 아래 SECURITY DEFINER 함수로만.
--   · claim_next_sms_outbox · finish_sms_outbox — service_role 은 모든 행, 로그인한 재직 직원은
--     **자기 계정(staff_id = auth.uid()) 행만** 다룬다(회원별 격리 — PC 워커는 그 직원 계정으로 로그인해 돌기 때문).
--
-- 적용: main 병합 시 .github/workflows/supabase-deploy.yml 이 이 파일을 운영 DB 에 자동 실행한다.
--       멱등 — 다시 실행해도 안전하다.

create table if not exists public.sms_outbox_queue (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.profiles(id) on delete cascade,
  -- 건강기록 요청 id (health_record_requests.id · 링크 주소의 r=) — 있으면 남긴다. FK 는 두지 않는다(두 종류 링크).
  link_id uuid,
  -- 보낼 링크 종류: hyphen_auth(심평원 간편인증) / pdf_upload(심평원 PDF 업로드)
  link_kind text not null check (link_kind in ('hyphen_auth', 'pdf_upload')),
  -- 화면·로그용 마스킹 번호: 010-****-5678
  recipient_masked text not null check (recipient_masked ~ '^[0-9]{3}-\*{4}-[0-9]{4}$'),
  -- 원문 번호(숫자만, 010 11자리) — pending · sending 동안만. terminal 이 되면 반드시 NULL.
  recipient_to text check (recipient_to is null or recipient_to ~ '^010[0-9]{8}$'),
  message_text text not null check (char_length(btrim(message_text)) between 1 and 2000),
  msg_type text not null check (msg_type in ('SMS', 'LMS')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'expired')),
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 10),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) between 1 and 128),
  error_message text check (error_message is null or char_length(error_message) <= 300),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  -- ① 원문 번호는 pending · sending 에서만 있고, 끝나면 NULL + completed_at 필수.
  constraint sms_outbox_queue_scrub_check check (
    case
      when status in ('pending', 'sending') then recipient_to is not null and completed_at is null
      else recipient_to is null and completed_at is not null
    end
  ),
  -- ② recipient_masked 는 recipient_to 와 어긋날 수 없다 (01012345678 ↔ 010-****-5678).
  constraint sms_outbox_queue_mask_match_check check (
    recipient_to is null
    or recipient_masked = (substr(recipient_to, 1, 3) || '-****-' || substr(recipient_to, 8, 4))
  )
);

create index if not exists sms_outbox_queue_claim_idx
  on public.sms_outbox_queue (status, created_at)
  where status in ('pending', 'sending');
create index if not exists sms_outbox_queue_staff_created_idx
  on public.sms_outbox_queue (staff_id, created_at desc);

alter table public.sms_outbox_queue enable row level security;

-- 클라이언트는 SELECT 만. INSERT/UPDATE/DELETE 는 service_role(엣지 함수)과 SECURITY DEFINER 함수만.
revoke all on table public.sms_outbox_queue from anon, authenticated;
grant select on table public.sms_outbox_queue to authenticated;
grant all on table public.sms_outbox_queue to service_role;

drop policy if exists sms_outbox_queue_select on public.sms_outbox_queue;
create policy sms_outbox_queue_select on public.sms_outbox_queue
  for select to authenticated
  using (
    (public.is_active_staff() and staff_id = auth.uid())
    or public.is_owner_or_admin()
    or public.is_backoffice()
  );

-- ── 워커: pending 1건을 원자적으로 sending 선점 (+ 만료 정리) ─────────────────────
create or replace function public.claim_next_sms_outbox(p_worker text default 'worker')
returns setof public.sms_outbox_queue
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_is_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_staff uuid := null;
  v_id uuid;
begin
  -- service_role(서버)은 모든 행, 로그인한 재직 직원은 자기 계정(staff_id = auth.uid()) 행만.
  if not v_is_service then
    if auth.uid() is null or not public.is_active_staff() then
      raise exception 'claim_next_sms_outbox: 재직 직원 계정 또는 service_role 만 문자 대기열을 가져갈 수 있습니다.'
        using errcode = '42501';
    end if;
    v_staff := auth.uid();
  end if;

  -- 1) 만료 정리 — 10분이 지난 pending 행과, 만료 뒤 1분(유예)이 지난 sending 행은
  --    원문 번호를 지우고 expired 로 닫는다. (유예 전 sending 은 아직 보내는 중일 수 있어 건드리지 않는다.)
  update public.sms_outbox_queue q
     set status = 'expired',
         recipient_to = null,
         completed_at = now(),
         error_message = coalesce(q.error_message, '10분 안에 발송하지 못해 만료됐어요.')
   where (v_staff is null or q.staff_id = v_staff)
     and (
       (q.status = 'pending' and q.expires_at <= now())
       or (q.status = 'sending' and q.expires_at + interval '1 minute' <= now())
     );

  -- 2) 가장 오래된 pending 1건을 잠근다. 다른 워커가 잠근 행은 SKIP LOCKED 로 건너뛴다.
  select q.id into v_id
    from public.sms_outbox_queue q
   where (v_staff is null or q.staff_id = v_staff)
     and q.status = 'pending'
     and q.expires_at > now()
     and q.recipient_to is not null
   order by q.created_at asc, q.id asc
   for update skip locked
   limit 1;

  if v_id is null then
    return;
  end if;

  return query
    update public.sms_outbox_queue q
       set status = 'sending',
           claimed_at = now(),
           attempts = q.attempts + 1
     where q.id = v_id
     returning q.*;
end;
$$;

revoke all on function public.claim_next_sms_outbox(text) from public, anon;
grant execute on function public.claim_next_sms_outbox(text) to authenticated, service_role;

-- ── 워커: sending 행을 sent / failed 로 마감 — 원문 번호 NULL 보장 + 사용량 원장 1행 ──
create or replace function public.finish_sms_outbox(
  p_id uuid,
  p_status text,
  p_provider_message_id text default null,
  p_error_message text default null,
  p_sms_unit_cost integer default 20,
  p_lms_unit_cost integer default 50
)
returns setof public.sms_outbox_queue
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_is_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_staff uuid := null;
  v_pid text := nullif(left(btrim(coalesce(p_provider_message_id, '')), 128), '');
  v_err text := nullif(left(btrim(coalesce(p_error_message, '')), 300), '');
  v_sms_cost integer := greatest(0, least(coalesce(p_sms_unit_cost, 20), 1000000));
  v_lms_cost integer := greatest(0, least(coalesce(p_lms_unit_cost, 50), 1000000));
  v_row public.sms_outbox_queue;
begin
  if v_status not in ('sent', 'failed') then
    raise exception 'finish_sms_outbox: sent · failed 만 허용됩니다.' using errcode = '22023';
  end if;
  if not v_is_service then
    if auth.uid() is null or not public.is_active_staff() then
      raise exception 'finish_sms_outbox: 재직 직원 계정 또는 service_role 만 상태를 바꿀 수 있습니다.'
        using errcode = '42501';
    end if;
    v_staff := auth.uid();
  end if;

  -- sending 인 행만 마감한다(두 번 마감 금지). recipient_to 는 NULL 로 지운다.
  update public.sms_outbox_queue q
     set status = v_status,
         recipient_to = null,
         provider_message_id = v_pid,
         error_message = v_err,
         completed_at = now()
   where q.id = p_id
     and q.status = 'sending'
     and (v_staff is null or q.staff_id = v_staff)
   returning q.* into v_row;

  if v_row.id is null then
    return; -- 이미 마감됐거나 · 선점 상태가 아니거나 · 남의 행(0행 = 조용히 무시)
  end if;

  -- 발송 완료 1건마다 사용량 원장에 정확히 1행 — 이 트랜잭션 안에서만.
  --   · sending → sent 전이가 한 번뿐이라 중복 집계가 없다(엣지는 대기열 경로에서 원장을 쓰지 않는다).
  --   · staff_sms_usage_logs 표가 아직 없어도(미적용 SQL) 마감은 그대로 성공시킨다(best-effort).
  if v_status = 'sent' then
    begin
      insert into public.staff_sms_usage_logs (staff_id, kind, msg_type, unit_cost, masked_phone, provider_message_id)
      values (
        v_row.staff_id,
        v_row.link_kind,
        v_row.msg_type,
        case when v_row.msg_type = 'LMS' then v_lms_cost else v_sms_cost end,
        v_row.recipient_masked,
        v_pid
      );
    exception when others then
      raise warning 'finish_sms_outbox: 사용량 원장 기록을 건너뜀 (%)', sqlerrm;
    end;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.finish_sms_outbox(uuid, text, text, text, integer, integer) from public, anon;
grant execute on function public.finish_sms_outbox(uuid, text, text, text, integer, integer) to authenticated, service_role;
