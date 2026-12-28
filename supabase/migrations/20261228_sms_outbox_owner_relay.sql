-- SJ INVEST — PC 워커 문자 릴레이: 대표 계정 워커가 전 직원 문자를 대신 보낸다
--
-- 왜
--   · SOLAPI_RELAY_MODE=worker 이면 건강기록 링크 문자가 모두 sms_outbox_queue 를 거친다.
--   · 지금까지 claim_next_sms_outbox 는 로그인한 직원 본인 행만 가져가서, 자기 PC 워커가 없는 직원의 문자는
--     아무도 보내지 못하고 10분 뒤 만료됐다.
--
-- 바뀌는 것 (함수 2개의 '누구 행까지 다루나' 조건만)
--   · 재직 중인 대표(profiles.role = 'owner') 계정: 전 직원 행을 선점·마감한다.
--   · 그 밖의 재직 직원(관리자·총무 포함): 지금처럼 자기 행만.
--   · 퇴사자·비로그인: 지금처럼 거부(42501).
--
-- 그대로인 것
--   · FOR UPDATE SKIP LOCKED 원자 선점 — 직원 본인 워커와 대표 워커가 함께 돌아도 한 번만 나간다.
--   · 마감 즉시 원문 번호(recipient_to) NULL · 10분 만료 · RLS · 표 구조.
--   · 사용량 원장은 문자를 요청한 직원(sms_outbox_queue.staff_id) 앞으로 1행 남는다.
--
-- 20261227_sms_outbox_queue.sql 을 먼저 적용한 DB 를 전제로 한다. 그 파일을 다시 실행하면 이 파일도 다시 실행해야 한다.
-- 적용: main 병합 시 .github/workflows/supabase-deploy.yml 이 운영 DB 에 자동 실행한다. 멱등 — 다시 실행해도 안전하다.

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
  -- service_role(서버)과 대표 계정은 모든 행, 그 밖의 재직 직원은 자기 계정(staff_id = auth.uid()) 행만.
  if not v_is_service then
    if auth.uid() is null or not public.is_active_staff() then
      raise exception 'claim_next_sms_outbox: 재직 직원 계정 또는 service_role 만 문자 대기열을 가져갈 수 있습니다.'
        using errcode = '42501';
    end if;
    -- 재직 중인 대표(owner) 계정만 전 직원 행(v_staff = null), 그 밖의 직원은 자기 행만.
    if public.current_user_role() = 'owner' then
      v_staff := null;
    else
      v_staff := auth.uid();
    end if;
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
    -- 재직 중인 대표(owner) 계정만 전 직원 행(v_staff = null), 그 밖의 직원은 자기 행만.
    if public.current_user_role() = 'owner' then
      v_staff := null;
    else
      v_staff := auth.uid();
    end if;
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
