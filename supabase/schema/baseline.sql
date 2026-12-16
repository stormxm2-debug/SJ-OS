-- 기준 DB 구조 (baseline) — 회사별 새 DB를 만들 때 쓰는 구조 정의.
-- 2026-12-13 SJ INVEST 운영 DB의 구조(표·제약·함수·트리거·권한 규칙·저장소 버킷·실시간 설정)만 뽑은 것이다.
-- 데이터(고객·직원·연락처 등)는 한 줄도 들어 있지 않다. 백업용 표(*backup*)는 뺐다.
-- 적용 전 __PROJECT_REF__ 를 새 프로젝트 ref 로 바꾼다. 순서대로 실행한다(함수 → 표 → 제약 → …).
-- 이 파일로 만든 뒤 따로 해야 하는 것: 확장(pg_cron·pg_net) 켜기, vault 시크릿(push_internal·board_cron_secret), 예약 작업(cron), 서버 기능 배포·시크릿.

create extension if not exists pg_net;
create extension if not exists pg_cron;
set check_function_bodies = off;

-- ===== functions =====
CREATE OR REPLACE FUNCTION public.board_meeting_snapshot()
 RETURNS text
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with m as (select to_char(now(),'YYYY-MM') cur, to_char(now() - interval '1 month','YYYY-MM') prev)
  select concat_ws(E'\n',
    '[직원] 총 ' || (select count(*) from profiles) || '명',
    '[이번달 매출입력] ' || (select count(*) from performance_entries pe, m where pe.month = m.cur) || '건 / 합계 ' || (select coalesce(sum(amount),0) from performance_entries pe, m where pe.month = m.cur),
    '[지난달 매출입력] ' || (select count(*) from performance_entries pe, m where pe.month = m.prev) || '건 / 합계 ' || (select coalesce(sum(amount),0) from performance_entries pe, m where pe.month = m.prev),
    '[이번달 실적 올린 직원] ' || (select count(distinct staff_id) from performance_entries pe, m where pe.month = m.cur) || '명',
    '[고객] 총 ' || (select count(*) from customers) || '명 (이번달 실유입(경로 있음) ' || (select count(*) from customers where created_at >= date_trunc('month',now()) and source is not null) || '명)',
    '[최근 7일 출퇴근 활동 직원] ' || (select count(distinct staff_id) from attendance_records where timestamp >= now() - interval '7 days') || '명',
    '[이번달 지각(벌금) 건] ' || (select count(*) from attendance_records where coalesce(late_fee,0) > 0 and timestamp >= date_trunc('month',now())),
    '[영업리스트] 고객 ' || (select count(*) from sales_customer_rows) || '행 / 리쿠르팅 ' || (select count(*) from sales_recruit_rows) || '행',
    '[소개영업] ' || (select count(*) from referrals) || '건 / [DB배정] ' || (select count(*) from leads) || '건 / [접촉로그] ' || (select count(*) from contact_logs) || '건',
    '[건강기록 조회] ' || (select count(*) from health_record_requests) || '건',
    '조회시각 ' || to_char(now() at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI') || ' KST'
  );
$function$
;

CREATE OR REPLACE FUNCTION public.check_cron_secret(s text)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault'
AS $function$
  select exists (select 1 from vault.decrypted_secrets where name='board_cron_secret' and decrypted_secret = s);
$function$
;

CREATE OR REPLACE FUNCTION public.claim_fax_usage(p_month date)
 RETURNS TABLE(staff_id uuid, staff_name text, sends bigint, pages bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.staff_id,
         coalesce(p.name, '이름 없음') as staff_name,
         count(*) as sends,
         coalesce(sum(coalesce(t.page_count, 1)), 0) as pages
  from public.claim_fax_targets t
  join public.claim_fax_submissions s on s.id = t.submission_id
  left join public.profiles p on p.id = s.staff_id
  where t.status = 'sent'
    and t.sent_at >= date_trunc('month', p_month)
    and t.sent_at < date_trunc('month', p_month) + interval '1 month'
    and (public.is_owner_or_admin() or public.is_backoffice() or s.staff_id = auth.uid())
  group by s.staff_id, p.name
  order by pages desc
$function$
;

CREATE OR REPLACE FUNCTION public.claim_finder_run_accessible(p_run_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.claim_finder_runs r
    where r.id = p_run_id
      and (public.is_owner_or_admin() or r.staff_id = auth.uid())
      and public.claim_finder_run_valid(r.is_demo, r.customer_id, r.health_record_request_id)
  );
$function$
;

CREATE OR REPLACE FUNCTION public.claim_finder_run_link_ok(p_hr_request_id uuid, p_customer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.health_record_requests hr
    where hr.id = p_hr_request_id
      and (public.is_owner_or_admin() or hr.staff_id = auth.uid())
      and hr.consent_at is not null
      and hr.status in ('consented','fetching','completed')
      and hr.customer_id is not distinct from p_customer_id
  );
$function$
;

CREATE OR REPLACE FUNCTION public.claim_finder_run_valid(p_is_demo boolean, p_customer_id uuid, p_hr_request_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select case
    when p_is_demo then (p_customer_id is null and p_hr_request_id is null)
    else (p_hr_request_id is not null and public.claim_finder_run_link_ok(p_hr_request_id, p_customer_id))
  end;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_finder_runs_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.staff_id is distinct from old.staff_id
     or new.customer_id is distinct from old.customer_id
     or new.health_record_request_id is distinct from old.health_record_request_id
     or new.is_demo is distinct from old.is_demo then
    raise exception 'claim_finder_runs: immutable fields (staff_id/customer_id/health_record_request_id/is_demo) cannot be changed';
  end if;
  new.updated_at := now();
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if coalesce(p_endpoint, '') = '' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'invalid subscription';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, last_seen_at)
  values (v_uid, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 200), now())
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        last_seen_at = now();
end;
$function$
;

CREATE OR REPLACE FUNCTION public.company_contacts_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.updated_at := now();
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.current_user_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select role from public.profiles where id = auth.uid()
$function$
;

CREATE OR REPLACE FUNCTION public.current_user_team_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select team_id from public.profiles where id = auth.uid()
$function$
;

CREATE OR REPLACE FUNCTION public.ensure_sales_month(p_month text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare prev text;
begin
  if p_month is null or p_month !~ '^\d{4}-\d{2}$' then return; end if;
  prev := to_char((to_date(p_month || '-01', 'YYYY-MM-DD') - interval '1 month'), 'YYYY-MM');
  if not exists (select 1 from public.sales_customer_rows where staff_id = auth.uid() and month = p_month) then
    insert into public.sales_customer_rows (staff_id, month, name, kakao_ap, ta_ap, ap_meet, consult1, consult2, contract_expected, contract, policy_delivered, gift_delivered, referrals, done, order_index)
    select auth.uid(), p_month, name, kakao_ap, ta_ap, ap_meet, consult1, consult2, contract_expected, contract, policy_delivered, gift_delivered, referrals, false, order_index
    from public.sales_customer_rows where staff_id = auth.uid() and month = prev and done = false;
  end if;
  if not exists (select 1 from public.sales_recruit_rows where staff_id = auth.uid() and month = p_month) then
    insert into public.sales_recruit_rows (staff_id, month, name, age, region_job, contact, ap_meet, meet1, meet2, meet3, consult_done, contract_done, bm_cis1, bm_cis2, enroll_expected, rep_buzz, done, order_index)
    select auth.uid(), p_month, name, age, region_job, contact, ap_meet, meet1, meet2, meet3, consult_done, contract_done, bm_cis1, bm_cis2, enroll_expected, rep_buzz, false, order_index
    from public.sales_recruit_rows where staff_id = auth.uid() and month = prev and done = false;
  end if;
end $function$
;

CREATE OR REPLACE FUNCTION public.expire_stale_health_requests()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n int;
begin
  update health_record_requests
     set status = 'expired',
         two_way = null,
         error = case when status = 'awaiting_customer' then '링크 만료 — 고객이 30분 안에 입력하지 않음'
                      else '시간 초과 — 고객이 간편인증을 승인하지 않음' end,
         updated_at = now()
   where (status = 'awaiting_auth' and updated_at < now() - interval '30 minutes')
      or (status = 'awaiting_customer' and coalesce(link_expires_at, created_at + interval '30 minutes') < now() - interval '5 minutes');
  get diagnostics n = row_count;
  return n;
end $function$
;

CREATE OR REPLACE FUNCTION public.get_health_record_claim_states(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare states jsonb;
begin
  select hr.claim_states into states from public.health_record_requests hr
  where hr.id = p_request_id
    and (hr.staff_id = auth.uid() or public.is_owner_or_admin())
    and hr.status = 'completed' and hr.consent_at is not null and hr.result is not null
    and hr.created_at > now() - interval '30 days';
  if not found then raise exception 'Health record not available'; end if;
  return states;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_role text;
  v_name text;
  v_phone text;
  v_acct record;
begin
  -- 최초 부트스트랩: owner가 아직 없으면 첫 사용자를 owner로 (기존 동작 유지)
  if not exists (select 1 from public.profiles where role = 'owner') then
    insert into public.profiles (id, name, role, email, status)
    values (new.id,
            coalesce(nullif(new.raw_user_meta_data->>'name',''),
                     nullif(split_part(coalesce(new.email,''),'@',1),''), '직원'),
            'owner', new.email, 'active')
    on conflict (id) do nothing;
    return new;
  end if;

  -- 전화번호를 E.164(+82…)로 정규화해 등록 직원 명부와 대조
  v_phone := nullif(new.phone, '');
  if v_phone is not null and left(v_phone, 1) <> '+' then
    v_phone := '+' || v_phone;
  end if;

  select a.* into v_acct
  from public.staff_login_accounts a
  where a.status not in ('inactive', 'blocked')
    and (
      (v_phone is not null and a.normalized_phone = v_phone)
      or (new.email is not null and lower(a.phone) = lower(new.email))
    )
  limit 1;

  -- 등록된 직원이 아니면 프로필을 만들지 않는다 (권한 0). 가입 자체는 막지 못해도
  -- 역할이 없으므로 RLS의 role 기반 정책을 전부 통과하지 못한다.
  if v_acct.id is null then
    return new;
  end if;

  v_role := coalesce(nullif(v_acct.role, ''), 'fc');
  v_name := coalesce(nullif(v_acct.name, ''),
                     nullif(new.raw_user_meta_data->>'name', ''),
                     nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
                     '직원');

  insert into public.profiles (id, name, role, email, status)
  values (new.id, v_name, v_role, new.email, 'active')
  on conflict (id) do nothing;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.health_record_autolink_customer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_cnt int;
begin
  if new.customer_id is null and coalesce(btrim(new.customer_name), '') <> '' and new.staff_id is not null then
    select count(*), min(c.id::text)::uuid into v_cnt, v_id
    from public.customers c
    where c.name = btrim(new.customer_name) and c.owner_staff_id = new.staff_id;
    if v_cnt = 1 then
      new.customer_id := v_id;
    end if;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.health_record_requests_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$ begin new.updated_at := now(); return new; end; $function$
;

CREATE OR REPLACE FUNCTION public.insurer_fax_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.updated_at := now();
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.is_active_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.status, 'active') = 'active'
      and coalesce(p.role, '') <> ''
  )
$function$
;

CREATE OR REPLACE FUNCTION public.is_backoffice()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_user_role() = 'back-office'
$function$
;

CREATE OR REPLACE FUNCTION public.is_chat_member(conv uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.chat_participants p
    where p.conversation_id = conv and p.profile_id = auth.uid()
  )
$function$
;

CREATE OR REPLACE FUNCTION public.is_fc()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_user_role() = 'fc'
$function$
;

CREATE OR REPLACE FUNCTION public.is_owner_or_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_user_role() in ('owner','admin')
$function$
;

CREATE OR REPLACE FUNCTION public.is_team_leader()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_user_role() = 'team-leader'
$function$
;

CREATE OR REPLACE FUNCTION public.notify_push_registration()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault'
AS $function$ declare s text; k text; begin select decrypted_secret into s from vault.decrypted_secrets where name = 'push_internal' limit 1; if s is null then return new; end if; if tg_op = 'INSERT' then k := 'new'; elsif new.status is distinct from old.status and new.status in ('done', 'rejected') then k := new.status; elsif new.status = 'requested' and new.note is not null and new.note is distinct from old.note then k := 'memo'; else return new; end if; perform net.http_post(url := 'https://__PROJECT_REF__.supabase.co/functions/v1/push-send', headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-internal', s), body := jsonb_build_object('registrationId', new.id, 'kind', k)); return new; end; $function$
;

CREATE OR REPLACE FUNCTION public.phone_login_gate(p_phone text)
 RETURNS text
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (
      select case
        when a.status in ('inactive', 'blocked') then 'inactive'
        when a.password_status in ('not-set', 'reset-approved') then 'needs-setup'
        else 'attempt'
      end
      from public.staff_login_accounts a
      where a.normalized_phone = p_phone
      limit 1
    ),
    'not-registered'
  )
$function$
;

CREATE OR REPLACE FUNCTION public.policy_exemptions_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin new.updated_at := now(); return new; end; $function$
;

CREATE OR REPLACE FUNCTION public.profiles_guard_privileged()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not coalesce(public.is_owner_or_admin(), false) then
    if coalesce(current_setting('sj.staff_status_sync', true), '') = '1'
       and new.role is not distinct from old.role
       and new.team_id is not distinct from old.team_id then
      return new;
    end if;
    if new.role   is distinct from old.role
    or new.team_id is distinct from old.team_id
    or new.status is distinct from old.status then
      raise exception '권한이 없습니다: role/team/status 는 관리자만 변경할 수 있습니다.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.replace_company_contacts(p_rows jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_owner_or_admin() or public.is_backoffice()) then
    raise exception 'permission denied: 대표·관리자·총무만 연락처를 바꿀 수 있습니다';
  end if;
  delete from public.company_contacts where true;
  insert into public.company_contacts
    (category, insurer, manager_name, title, phone, office_phone, email, memo, sort_order, updated_by, updated_at)
  select
    coalesce(nullif(r->>'category',''), 'sonbo'),
    coalesce(r->>'insurer', ''),
    coalesce(r->>'manager_name', ''),
    coalesce(nullif(r->>'title',''), '매니저'),
    coalesce(r->>'phone', ''),
    nullif(r->>'office_phone',''),
    nullif(r->>'email',''),
    nullif(r->>'memo',''),
    coalesce((r->>'sort_order')::int, 0),
    auth.uid(),
    now()
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) as r;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.request_shared_file_delete(p_id uuid, p_cancel boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if p_cancel then
    if not (public.is_owner_or_admin() or public.is_backoffice()) then
      raise exception 'permission denied';
    end if;
    update public.shared_files
       set delete_requested_at = null, delete_requested_by = null, delete_requested_name = null
     where id = p_id and scope = 'company';
    return;
  end if;
  if not public.is_backoffice() then
    raise exception 'permission denied';
  end if;
  update public.shared_files
     set delete_requested_at = now(),
         delete_requested_by = auth.uid(),
         delete_requested_name = (select name from public.profiles where id = auth.uid())
   where id = p_id and scope = 'company' and deleted_at is null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.run_birthday_alerts()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  mm int; dd int;
  y int := extract(year from current_date)::int;
  bday date;
  du int;
begin
  for r in
    select f.*, p.name as staff_nm
    from public.staff_family_birthdays f
    join public.profiles p on p.id = f.staff_id
    where f.rrn_front ~ '^[0-9]{6,7}$'
      and coalesce(f.last_alerted_year, 0) <> y
  loop
    begin
      mm := substring(r.rrn_front from 3 for 2)::int;
      dd := substring(r.rrn_front from 5 for 2)::int;
      if mm < 1 or mm > 12 or dd < 1 or dd > 31 then continue; end if;
      bday := make_date(y, mm, dd);
      if bday < current_date then bday := make_date(y + 1, mm, dd); end if;
    exception when others then
      continue;
    end;
    du := bday - current_date;
    if du between 0 and 3 then
      insert into public.birthday_alerts (family_id, staff_name, person_name, relation, birth_md, days_until)
      values (r.id, r.staff_nm, r.name, r.relation,
              lpad(mm::text,2,'0') || '-' || lpad(dd::text,2,'0'), du);
      update public.staff_family_birthdays set last_alerted_year = y where id = r.id;
    end if;
  end loop;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.run_exemption_alerts()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.exemption_alerts (exemption_id, customer_id, customer_name, staff_id, insurer, coverage, kind, due_date)
  select e.id, e.customer_id, c.name, e.staff_id, e.insurer, e.coverage, 'approaching', e.waiting_end
  from public.policy_exemptions e
  join public.customers c on c.id = e.customer_id
  where e.alerted_approaching = false
    and e.waiting_end >= current_date
    and e.waiting_end <= current_date + 7;
  update public.policy_exemptions set alerted_approaching = true
  where alerted_approaching = false and waiting_end >= current_date and waiting_end <= current_date + 7;

  insert into public.exemption_alerts (exemption_id, customer_id, customer_name, staff_id, insurer, coverage, kind, due_date)
  select e.id, e.customer_id, c.name, e.staff_id, e.insurer, e.coverage, 'due', e.waiting_end
  from public.policy_exemptions e
  join public.customers c on c.id = e.customer_id
  where e.alerted_due = false and e.waiting_end <= current_date;
  update public.policy_exemptions set alerted_due = true
  where alerted_due = false and waiting_end <= current_date;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sales_rows_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin new.updated_at := now(); return new; end; $function$
;

CREATE OR REPLACE FUNCTION public.set_health_record_claim_states(p_request_id uuid, p_record_keys text[], p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare states jsonb; record_key text;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_status is null or p_status not in ('unknown','unclaimed','claimed')
    or p_record_keys is null or coalesce(cardinality(p_record_keys),0) not between 1 and 200 then
    raise exception 'Invalid claim state';
  end if;
  foreach record_key in array p_record_keys loop
    if record_key is null or record_key !~ '^hrv1-[0-9a-f]{64}$' then raise exception 'Invalid record key'; end if;
  end loop;
  -- Lock the parent: concurrent staff updates to different records cannot clobber each other.
  select hr.claim_states into states from public.health_record_requests hr
  where hr.id = p_request_id
    and (hr.staff_id = auth.uid() or public.is_owner_or_admin())
    and hr.status = 'completed' and hr.consent_at is not null and hr.result is not null
    and hr.created_at > now() - interval '30 days'
  for update;
  if not found then raise exception 'Health record not available'; end if;
  foreach record_key in array p_record_keys loop
    states := jsonb_set(states, array[record_key], jsonb_build_object(
      'status', p_status, 'checked_at', now(), 'checked_by', auth.uid()), true);
  end loop;
  update public.health_record_requests set claim_states = states where id = p_request_id;
  return states;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.set_policy_coverages(p_policy_id uuid, p_coverages jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if jsonb_typeof(p_coverages) <> 'object' then
    raise exception 'coverages must be an object';
  end if;
  if not (
    public.is_owner_or_admin() or public.is_backoffice() or exists (
      select 1 from public.customer_policies p join public.customers c on c.id = p.customer_id
      where p.id = p_policy_id and c.owner_staff_id = auth.uid()
    )
  ) then
    raise exception 'not allowed';
  end if;
  update public.customer_policies
     set coverages = p_coverages, coverages_extracted_at = now()
   where id = p_policy_id;
  return found;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.staff_family_birthdays_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin new.updated_at := now(); return new; end; $function$
;

CREATE OR REPLACE FUNCTION public.sync_profile_status_from_login()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_status text := case when new.status = 'active' then 'active' else 'inactive' end;
begin
  if new.profile_id is null then
    return new;
  end if;
  perform set_config('sj.staff_status_sync', '1', true);
  update public.profiles
     set status = v_status, updated_at = now()
   where id = new.profile_id
     and status is distinct from v_status
     and coalesce(role, '') not in ('owner', 'admin');
  perform set_config('sj.staff_status_sync', '', true);
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.transfer_leads(p_lead_ids uuid[], p_to_fc uuid, p_note text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid := auth.uid();
  v_admin boolean := public.is_owner_or_admin();
  v_from_name text;
  v_to_name text;
  v_ids uuid[];
  v_count int;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_to_fc is null or p_to_fc = v_me then raise exception '받을 FC를 골라 주세요'; end if;
  select name into v_to_name from profiles where id = p_to_fc and status = 'active' and role in ('fc', 'team-leader', 'owner');
  if v_to_name is null then raise exception '받을 FC가 영업 직원이 아닙니다'; end if;
  select coalesce(name, '') into v_from_name from profiles where id = v_me;

  select array_agg(id) into v_ids from leads
   where id = any(coalesce(p_lead_ids, '{}')) and (v_admin or assigned_fc_id = v_me) and assigned_fc_id is distinct from p_to_fc;
  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count = 0 then return 0; end if;

  update leads set assigned_fc_id = p_to_fc, assigned_fc_name = v_to_name, assigned_at = now(),
         memo = left(coalesce(nullif(memo, '') || ' / ', '') || '넘겨받음: ' || v_from_name || ' → ' || v_to_name || ' (' || to_char(now() at time zone 'Asia/Seoul', 'MM-DD HH24:MI') || ')', 1000)
   where id = any(v_ids);

  insert into lead_transfers (from_fc_id, from_fc_name, to_fc_id, to_fc_name, lead_count, lead_ids, note)
  values (v_me, v_from_name, p_to_fc, v_to_name, v_count, v_ids, nullif(btrim(coalesce(p_note, '')), ''));
  return v_count;
end;
$function$
;

-- ===== tables =====
create table public.alimtalk_logs (
  id uuid default gen_random_uuid() not null,
  schedule_id uuid,
  customer_id uuid,
  staff_id uuid,
  sent_by uuid,
  kind text not null,
  phone_masked text default '***'::text not null,
  status text not null,
  provider_message_id text,
  error text,
  created_at timestamp with time zone default now() not null
);

create table public.announcement_reads (
  id uuid default gen_random_uuid() not null,
  announcement_id uuid not null,
  profile_id uuid not null,
  read_at timestamp with time zone default now() not null,
  created_at timestamp with time zone default now() not null
);

create table public.announcements (
  id uuid default gen_random_uuid() not null,
  title text not null,
  body text not null,
  priority text default 'normal'::text not null,
  target_type text default 'all'::text not null,
  target_role text,
  target_team_id uuid,
  status text default 'draft'::text not null,
  pinned boolean default false not null,
  created_by uuid,
  published_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.app_settings (
  key text not null,
  value text,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null
);

create table public.app_shared_logins (
  key text not null,
  label text,
  url text,
  login_id text,
  password text,
  note text,
  updated_at timestamp with time zone default now() not null
);

create table public.attendance_pauses (
  staff_id uuid not null,
  staff_name text,
  paused_by uuid default auth.uid(),
  paused_at timestamp with time zone default now() not null
);

create table public.attendance_records (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  type text not null,
  status text default 'normal'::text not null,
  "timestamp" timestamp with time zone default now() not null,
  photo_path text,
  watermark_text text,
  memo text,
  created_at timestamp with time zone default now() not null,
  late_fee integer default 0 not null,
  address text
);

create table public.birthday_alerts (
  id uuid default gen_random_uuid() not null,
  family_id uuid,
  staff_name text,
  person_name text,
  relation text,
  birth_md text,
  days_until integer,
  created_at timestamp with time zone default now() not null
);

create table public.board_comments (
  id uuid default gen_random_uuid() not null,
  post_id uuid not null,
  author_id uuid default auth.uid() not null,
  author_name text default ''::text not null,
  body text not null,
  created_at timestamp with time zone default now() not null
);

create table public.board_meeting_reports (
  id uuid default gen_random_uuid() not null,
  created_by uuid default auth.uid() not null,
  week text not null,
  title text,
  report jsonb default '{}'::jsonb not null,
  created_at timestamp with time zone default now() not null
);

create table public.board_posts (
  id uuid default gen_random_uuid() not null,
  author_id uuid default auth.uid() not null,
  author_name text default ''::text not null,
  category text default '자유'::text not null,
  title text not null,
  body text default ''::text not null,
  attachments jsonb default '[]'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.chat_conversations (
  id uuid default gen_random_uuid() not null,
  title text,
  is_group boolean default false not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  last_message_at timestamp with time zone default now() not null,
  last_message_preview text
);

create table public.chat_messages (
  id uuid default gen_random_uuid() not null,
  conversation_id uuid not null,
  sender_id uuid,
  body text not null,
  created_at timestamp with time zone default now() not null
);

create table public.chat_participants (
  conversation_id uuid not null,
  profile_id uuid not null,
  last_read_at timestamp with time zone,
  joined_at timestamp with time zone default now() not null
);

create table public.claim_analyses (
  id uuid default gen_random_uuid() not null,
  customer_id uuid,
  staff_id uuid not null,
  result jsonb not null,
  created_at timestamp with time zone default now() not null
);

create table public.claim_fax_submissions (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  customer_id uuid,
  customer_name text,
  analysis_id uuid,
  documents jsonb default '[]'::jsonb not null,
  consent boolean default false not null,
  note text,
  created_at timestamp with time zone default now() not null
);

create table public.claim_fax_targets (
  id uuid default gen_random_uuid() not null,
  submission_id uuid not null,
  insurer text not null,
  fax text not null,
  file_paths text[] default '{}'::text[] not null,
  status text default 'queued'::text not null,
  provider_group_id text,
  error text,
  sent_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  page_count integer
);

create table public.claim_finder_reviews (
  id uuid default gen_random_uuid() not null,
  run_id uuid not null,
  staff_id uuid default auth.uid() not null,
  candidate_id text not null,
  status_override text,
  note text,
  created_at timestamp with time zone default now() not null
);

create table public.claim_finder_runs (
  id uuid default gen_random_uuid() not null,
  staff_id uuid default auth.uid() not null,
  customer_id uuid,
  customer_name text,
  health_record_request_id uuid,
  coverage_analysis_ref text,
  rules_version text not null,
  status text default 'completed'::text not null,
  consent_at timestamp with time zone,
  is_demo boolean default false not null,
  result jsonb,
  warnings jsonb,
  error text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.coaching_notes (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  month text,
  author_id uuid default auth.uid() not null,
  note text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.commission_rates (
  id uuid default gen_random_uuid() not null,
  insurer text not null,
  product_group text default '공통'::text not null,
  recruiter_pct numeric default 0 not null,
  sangsaeng_pct numeric default 0 not null,
  carrier_pct numeric default 0 not null,
  month13_pct numeric default 0 not null,
  note text,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  effective_month text default ''::text not null
);

create table public.company_contacts (
  id uuid default gen_random_uuid() not null,
  insurer text not null,
  manager_name text not null,
  title text default '매니저'::text not null,
  phone text not null,
  office_phone text,
  email text,
  memo text,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  category text default 'sonbo'::text not null
);

create table public.company_scripts (
  key text not null,
  content text default ''::text not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null
);

create table public.consultations (
  id uuid default gen_random_uuid() not null,
  customer_id uuid not null,
  staff_id uuid not null,
  consultation_type text not null,
  status text default 'planned'::text not null,
  summary text,
  next_action text,
  scheduled_at timestamp with time zone,
  completed_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  channel text
);

create table public.contact_logs (
  id uuid default gen_random_uuid() not null,
  fc_id uuid not null,
  fc_name text,
  customer_id uuid,
  customer_name text not null,
  channel text default 'call'::text not null,
  reason text,
  note text,
  contacted_at timestamp with time zone default now() not null,
  created_at timestamp with time zone default now() not null
);

create table public.content_items (
  id uuid default gen_random_uuid() not null,
  owner_id uuid not null,
  title text not null,
  body text default ''::text not null,
  platforms text[] default '{}'::text[] not null,
  status text default 'idea'::text not null,
  scheduled_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.coverage_analyses (
  id text not null,
  owner_staff_id uuid default auth.uid() not null,
  customer_name text default ''::text not null,
  data jsonb not null,
  updated_at timestamp with time zone default now() not null
);

create table public.coverage_ba_analyses (
  id text not null,
  owner_staff_id uuid default auth.uid() not null,
  customer_id uuid,
  customer_name text default ''::text not null,
  data jsonb not null,
  updated_at timestamp with time zone default now() not null
);

create table public.customer_policies (
  id uuid default gen_random_uuid() not null,
  customer_id uuid not null,
  fc_id uuid,
  insurer text,
  product text,
  file_path text not null,
  file_name text,
  policy_date date,
  exemption_summary text,
  exemption_end date,
  uploaded_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  policy_kind text default 'ours'::text,
  renewal_date date,
  paidup_date date,
  maturity_date date,
  coverages jsonb,
  coverages_extracted_at timestamp with time zone
);

create table public.customer_registrations (
  id uuid default gen_random_uuid() not null,
  customer_id uuid not null,
  staff_id uuid not null,
  insurers text[] not null,
  status text default 'requested'::text not null,
  note text,
  requested_at timestamp with time zone default now() not null,
  processed_at timestamp with time zone,
  processed_by uuid,
  checked_at timestamp with time zone,
  checked_by uuid
);

create table public.customers (
  id uuid default gen_random_uuid() not null,
  owner_staff_id uuid not null,
  team_id uuid,
  name text not null,
  phone text,
  birth_date date,
  address text,
  source text,
  status text default 'new'::text not null,
  tags text[] default '{}'::text[] not null,
  memo text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  rrn text,
  medical_history text,
  height_cm numeric,
  weight_kg numeric,
  household_id uuid,
  relation text,
  attachments jsonb default '[]'::jsonb not null,
  registered_insurers text[] default '{}'::text[] not null,
  job text,
  job_grade text
);

create table public.dev_requests (
  id uuid default gen_random_uuid() not null,
  created_by uuid default auth.uid() not null,
  title text not null,
  detail text,
  source text,
  source_ref text,
  status text default 'new'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.display_overrides (
  key text not null,
  num_value numeric,
  text_value text,
  until timestamp with time zone not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null
);

create table public.exemption_alerts (
  id uuid default gen_random_uuid() not null,
  exemption_id uuid not null,
  customer_id uuid,
  customer_name text,
  staff_id uuid not null,
  insurer text,
  coverage text,
  kind text not null,
  due_date date not null,
  created_at timestamp with time zone default now() not null,
  customer_notified boolean default false not null
);

create table public.fc_regions (
  id uuid default gen_random_uuid() not null,
  fc_id uuid not null,
  region text not null,
  created_at timestamp with time zone default now() not null
);

create table public.health_record_requests (
  id uuid default gen_random_uuid() not null,
  staff_id uuid default auth.uid() not null,
  customer_id uuid,
  customer_name text,
  provider text default 'codef'::text not null,
  product text default ''::text not null,
  status text default 'draft'::text not null,
  auth_channel text,
  consent_at timestamp with time zone,
  two_way jsonb,
  request_meta jsonb default '{}'::jsonb not null,
  result jsonb,
  error text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  link_token_hash text,
  link_expires_at timestamp with time zone,
  link_used_at timestamp with time zone,
  link_sent_to text,
  claim_states jsonb default '{}'::jsonb not null
);

create table public.insurance_analyses (
  id uuid default gen_random_uuid() not null,
  customer_id uuid,
  staff_id uuid not null,
  result jsonb not null,
  created_at timestamp with time zone default now() not null
);

create table public.insurer_claim_forms (
  id uuid default gen_random_uuid() not null,
  insurer text not null,
  storage_path text not null,
  file_name text,
  template jsonb default '[]'::jsonb not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null
);

create table public.insurer_fax (
  id uuid default gen_random_uuid() not null,
  insurer text not null,
  fax text not null,
  label text,
  memo text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid
);

create table public.jikchul_reports (
  id uuid default gen_random_uuid() not null,
  staff_id uuid default auth.uid() not null,
  staff_name text,
  team_id uuid,
  for_date date not null,
  destination text,
  reason text,
  status text default 'pending'::text not null,
  reviewed_by uuid,
  reviewed_at timestamp with time zone,
  review_note text,
  created_at timestamp with time zone default now() not null
);

create table public.knowledge_posts (
  id uuid default gen_random_uuid() not null,
  created_by uuid default auth.uid() not null,
  creator_name text,
  source text default 'manual'::text not null,
  source_url text,
  title text not null,
  category text default '기타'::text not null,
  summary text,
  key_points jsonb default '[]'::jsonb not null,
  tags jsonb default '[]'::jsonb not null,
  action_for_fc text,
  body_text text,
  file_path text,
  file_name text,
  file_mime text,
  ai_status text default 'pending'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.lead_db_types (
  id uuid default gen_random_uuid() not null,
  name text not null,
  sort_order integer default 0 not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null
);

create table public.lead_purchases (
  id uuid default gen_random_uuid() not null,
  fc_id uuid not null,
  month date not null,
  qty integer not null,
  vendor text,
  memo text,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null
);

create table public.lead_transfers (
  id uuid default gen_random_uuid() not null,
  from_fc_id uuid not null,
  from_fc_name text default ''::text not null,
  to_fc_id uuid not null,
  to_fc_name text default ''::text not null,
  lead_count integer not null,
  lead_ids uuid[] default '{}'::uuid[] not null,
  note text,
  created_at timestamp with time zone default now() not null
);

create table public.lead_vendors (
  id uuid default gen_random_uuid() not null,
  name text not null,
  sort_order integer default 0 not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null
);

create table public.leads (
  id uuid default gen_random_uuid() not null,
  name text not null,
  phone text,
  source text,
  memo text,
  status text default 'new'::text not null,
  assigned_fc_id uuid,
  assigned_fc_name text,
  assigned_at timestamp with time zone,
  first_call_at timestamp with time zone,
  team_id uuid,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  db_type text,
  region text,
  vendor text,
  fc_note text,
  fc_note_at timestamp with time zone,
  call_attempts integer default 0 not null,
  last_attempt_at timestamp with time zone,
  fc_edits jsonb,
  fc_done_at timestamp with time zone,
  call_log jsonb
);

create table public.monthly_sales_targets (
  month text not null,
  amount numeric not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null
);

create table public.notices (
  id uuid default gen_random_uuid() not null,
  title text not null,
  content text not null,
  target_roles text[] default '{}'::text[] not null,
  created_by uuid,
  pinned boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.objection_practice (
  staff_id uuid default auth.uid() not null,
  item_key text not null,
  memorized boolean default false not null,
  best_score integer,
  tries integer default 0 not null,
  updated_at timestamp with time zone default now() not null
);

create table public.otp_codes (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  insurer text,
  code text not null,
  sender text,
  raw text,
  status text default 'received'::text not null,
  created_at timestamp with time zone default now() not null,
  expires_at timestamp with time zone default (now() + '00:03:00'::interval) not null
);

create table public.otp_devices (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  token text not null,
  label text,
  active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  last_used_at timestamp with time zone
);

create table public.password_reset_requests (
  id uuid default gen_random_uuid() not null,
  normalized_phone text not null,
  status text default 'pending'::text not null,
  requested_at timestamp with time zone default now() not null,
  approved_at timestamp with time zone,
  approved_by uuid,
  note text,
  approval_code_hash text,
  failed_attempts integer default 0 not null
);

create table public.performance_entries (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  team_id uuid,
  entry_date date default CURRENT_DATE not null,
  month text not null,
  category text not null,
  amount numeric not null,
  memo text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  channel text
);

create table public.performance_records (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  team_id uuid,
  month text not null,
  life_premium numeric default 0 not null,
  non_life_premium numeric default 0 not null,
  short_term_premium numeric default 0 not null,
  total_premium numeric default 0 not null,
  contract_count integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  source text default 'self'::text not null
);

create table public.plan_request_templates (
  id uuid default gen_random_uuid() not null,
  fc_id uuid default auth.uid() not null,
  name text not null,
  insurance_kind text not null,
  coverages jsonb default '[]'::jsonb not null,
  driving text,
  conditions jsonb default '{}'::jsonb not null,
  created_at timestamp with time zone default now() not null
);

create table public.plan_requests (
  id uuid default gen_random_uuid() not null,
  fc_id uuid default auth.uid() not null,
  fc_name text,
  customer_id uuid,
  customer_name text not null,
  insurance_kind text not null,
  coverages jsonb default '[]'::jsonb not null,
  driving text,
  extra_request text,
  message_text text not null,
  manager_name text,
  status text default 'requested'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  insurers jsonb default '[]'::jsonb not null,
  policyholder_name text,
  conditions jsonb default '{}'::jsonb not null
);

create table public.policy_exemptions (
  id uuid default gen_random_uuid() not null,
  customer_id uuid not null,
  staff_id uuid not null,
  insurer text not null,
  product_name text,
  coverage text,
  start_date date not null,
  waiting_days integer default 90 not null,
  waiting_end date generated always as ((start_date + waiting_days)) stored,
  memo text,
  source text default 'manual'::text not null,
  alerted_approaching boolean default false not null,
  alerted_due boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.policy_terms (
  id uuid default gen_random_uuid() not null,
  insurer text not null,
  product_name text not null,
  version_note text,
  file_path text not null,
  summary jsonb not null,
  uploaded_by uuid not null,
  created_at timestamp with time zone default now() not null
);

create table public.profiles (
  id uuid not null,
  name text not null,
  role text not null,
  team_id uuid,
  phone text,
  email text,
  status text default 'active'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  password_rotated_at timestamp with time zone
);

create table public.push_subscriptions (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamp with time zone default now() not null,
  last_seen_at timestamp with time zone default now() not null
);

create table public.referral_actions (
  id uuid default gen_random_uuid() not null,
  policy_id uuid not null,
  kind text not null,
  due_date date not null,
  staff_id uuid default auth.uid() not null,
  status text default 'done'::text not null,
  note text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.referrals (
  id uuid default gen_random_uuid() not null,
  fc_id uuid not null,
  fc_name text,
  referrer_customer_id uuid,
  referrer_name text not null,
  referred_name text,
  referred_phone text,
  relation text,
  status text default 'asked'::text not null,
  memo text,
  asked_at timestamp with time zone,
  received_at timestamp with time zone,
  contracted_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.salary_calculations (
  id uuid default gen_random_uuid() not null,
  staff_id uuid default auth.uid() not null,
  calc_month text not null,
  insurer text not null,
  product_group text default '공통'::text not null,
  customer_name text,
  monthly_premium numeric not null,
  recruiter_pct numeric default 0 not null,
  sangsaeng_pct numeric default 0 not null,
  carrier_pct numeric default 0 not null,
  month13_pct numeric default 0 not null,
  memo text,
  created_at timestamp with time zone default now() not null
);

create table public.sales_customer_rows (
  id uuid default gen_random_uuid() not null,
  staff_id uuid default auth.uid() not null,
  month text not null,
  name text,
  kakao_ap text,
  ta_ap text,
  ap_meet text,
  consult1 text,
  consult2 text,
  contract_expected text,
  contract text,
  policy_delivered text,
  gift_delivered text,
  referrals text,
  done boolean default false not null,
  done_at timestamp with time zone,
  order_index integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.sales_recruit_rows (
  id uuid default gen_random_uuid() not null,
  staff_id uuid default auth.uid() not null,
  month text not null,
  name text,
  age text,
  region_job text,
  contact text,
  ap_meet text,
  meet1 text,
  meet2 text,
  meet3 text,
  consult_done text,
  contract_done text,
  bm_cis1 text,
  bm_cis2 text,
  enroll_expected text,
  rep_buzz text,
  done boolean default false not null,
  done_at timestamp with time zone,
  order_index integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.schedule_events (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  customer_id uuid,
  title text not null,
  type text not null,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone,
  status text default 'planned'::text not null,
  memo text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  ai_brief jsonb,
  location text,
  manual_customer_name text,
  lead_id uuid,
  manual_customer_phone text
);

create table public.shared_files (
  id uuid default gen_random_uuid() not null,
  scope text not null,
  owner_id uuid not null,
  owner_name text default ''::text not null,
  name text not null,
  path text not null,
  mime text,
  size_bytes bigint default 0 not null,
  created_at timestamp with time zone default now() not null,
  deleted_at timestamp with time zone,
  deleted_by uuid,
  deleted_by_role text,
  delete_requested_at timestamp with time zone,
  delete_requested_by uuid,
  delete_requested_name text
);

create table public.shared_schedules (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  title text not null,
  detail text,
  starts_at timestamp with time zone not null,
  location text,
  created_at timestamp with time zone default now() not null
);

create table public.sj_marketing_commands (
  id uuid default gen_random_uuid() not null,
  kind text not null,
  payload jsonb default '{}'::jsonb not null,
  status text default 'queued'::text not null,
  job_id text,
  result text,
  cost numeric,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.sj_marketing_companies (
  id text not null,
  name text default ''::text not null,
  data jsonb default '{}'::jsonb not null,
  docs jsonb default '[]'::jsonb not null,
  updated_at timestamp with time zone default now() not null
);

create table public.sj_marketing_docs (
  company_id text not null,
  path text not null,
  content text default ''::text not null,
  updated_at timestamp with time zone default now() not null
);

create table public.sj_marketing_status (
  id integer default 1 not null,
  heartbeat timestamp with time zone,
  info jsonb default '{}'::jsonb not null
);

create table public.staff_family_birthdays (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  name text not null,
  relation text default '본인'::text not null,
  rrn_front text not null,
  last_alerted_year integer,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.staff_invite_codes (
  normalized_phone text not null,
  code_hash text not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  failed_attempts integer default 0 not null
);

create table public.staff_login_accounts (
  id uuid default gen_random_uuid() not null,
  name text not null,
  phone text not null,
  normalized_phone text not null,
  role text not null,
  team_id uuid,
  status text default 'invited'::text not null,
  password_status text default 'not-set'::text not null,
  profile_id uuid,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.staff_memos (
  id uuid default gen_random_uuid() not null,
  staff_id uuid not null,
  title text default ''::text not null,
  body text default ''::text not null,
  pinned boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.teams (
  id uuid default gen_random_uuid() not null,
  name text not null,
  leader_id uuid,
  status text default 'active'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table public.training_materials (
  id uuid default gen_random_uuid() not null,
  owner_staff_id uuid default auth.uid() not null,
  owner_name text,
  title text not null,
  source_type text not null,
  source_url text,
  storage_path text,
  transcript text,
  analysis jsonb,
  status text default 'ready'::text not null,
  created_at timestamp with time zone default now() not null
);

create table public.underwriting_analyses (
  id uuid default gen_random_uuid() not null,
  customer_id uuid,
  staff_id uuid not null,
  input jsonb not null,
  result jsonb not null,
  created_at timestamp with time zone default now() not null
);

create table public.underwriting_diseases (
  id uuid default gen_random_uuid() not null,
  name text not null,
  category text default '기타'::text not null,
  aliases text[] default '{}'::text[] not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  general_note text
);

create table public.underwriting_exceptions (
  id uuid default gen_random_uuid() not null,
  insurer text not null,
  disease text not null,
  search_terms text[] default '{}'::text[] not null,
  min_elapsed text,
  treatment_period text,
  surgery text,
  product_class text default ''::text not null,
  note text,
  verified boolean default false not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  created_at timestamp with time zone default now() not null
);

create table public.underwriting_rules (
  id uuid default gen_random_uuid() not null,
  disease_id uuid not null,
  insurer text not null,
  status text default 'unknown'::text not null,
  note text,
  verified boolean default false not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null
);

-- ===== constraints =====
alter table public.alimtalk_logs add constraint alimtalk_logs_pkey PRIMARY KEY (id);
alter table public.announcement_reads add constraint announcement_reads_pkey PRIMARY KEY (id);
alter table public.announcements add constraint announcements_pkey PRIMARY KEY (id);
alter table public.app_settings add constraint app_settings_pkey PRIMARY KEY (key);
alter table public.app_shared_logins add constraint app_shared_logins_pkey PRIMARY KEY (key);
alter table public.attendance_pauses add constraint attendance_pauses_pkey PRIMARY KEY (staff_id);
alter table public.attendance_records add constraint attendance_records_pkey PRIMARY KEY (id);
alter table public.birthday_alerts add constraint birthday_alerts_pkey PRIMARY KEY (id);
alter table public.board_comments add constraint board_comments_pkey PRIMARY KEY (id);
alter table public.board_meeting_reports add constraint board_meeting_reports_pkey PRIMARY KEY (id);
alter table public.board_posts add constraint board_posts_pkey PRIMARY KEY (id);
alter table public.chat_conversations add constraint chat_conversations_pkey PRIMARY KEY (id);
alter table public.chat_messages add constraint chat_messages_pkey PRIMARY KEY (id);
alter table public.chat_participants add constraint chat_participants_pkey PRIMARY KEY (conversation_id, profile_id);
alter table public.claim_analyses add constraint claim_analyses_pkey PRIMARY KEY (id);
alter table public.claim_fax_submissions add constraint claim_fax_submissions_pkey PRIMARY KEY (id);
alter table public.claim_fax_targets add constraint claim_fax_targets_pkey PRIMARY KEY (id);
alter table public.claim_finder_reviews add constraint claim_finder_reviews_pkey PRIMARY KEY (id);
alter table public.claim_finder_runs add constraint claim_finder_runs_pkey PRIMARY KEY (id);
alter table public.coaching_notes add constraint coaching_notes_pkey PRIMARY KEY (id);
alter table public.commission_rates add constraint commission_rates_pkey PRIMARY KEY (id);
alter table public.company_contacts add constraint company_contacts_pkey PRIMARY KEY (id);
alter table public.company_scripts add constraint company_scripts_pkey PRIMARY KEY (key);
alter table public.consultations add constraint consultations_pkey PRIMARY KEY (id);
alter table public.contact_logs add constraint contact_logs_pkey PRIMARY KEY (id);
alter table public.content_items add constraint content_items_pkey PRIMARY KEY (id);
alter table public.coverage_analyses add constraint coverage_analyses_pkey PRIMARY KEY (id);
alter table public.coverage_ba_analyses add constraint coverage_ba_analyses_pkey PRIMARY KEY (id);
alter table public.customer_policies add constraint customer_policies_pkey PRIMARY KEY (id);
alter table public.customer_registrations add constraint customer_registrations_pkey PRIMARY KEY (id);
alter table public.customers add constraint customers_pkey PRIMARY KEY (id);
alter table public.dev_requests add constraint dev_requests_pkey PRIMARY KEY (id);
alter table public.display_overrides add constraint display_overrides_pkey PRIMARY KEY (key);
alter table public.exemption_alerts add constraint exemption_alerts_pkey PRIMARY KEY (id);
alter table public.fc_regions add constraint fc_regions_pkey PRIMARY KEY (id);
alter table public.health_record_requests add constraint health_record_requests_pkey PRIMARY KEY (id);
alter table public.insurance_analyses add constraint insurance_analyses_pkey PRIMARY KEY (id);
alter table public.insurer_claim_forms add constraint insurer_claim_forms_pkey PRIMARY KEY (id);
alter table public.insurer_fax add constraint insurer_fax_pkey PRIMARY KEY (id);
alter table public.jikchul_reports add constraint jikchul_reports_pkey PRIMARY KEY (id);
alter table public.knowledge_posts add constraint knowledge_posts_pkey PRIMARY KEY (id);
alter table public.lead_db_types add constraint lead_db_types_pkey PRIMARY KEY (id);
alter table public.lead_purchases add constraint lead_purchases_pkey PRIMARY KEY (id);
alter table public.lead_transfers add constraint lead_transfers_pkey PRIMARY KEY (id);
alter table public.lead_vendors add constraint lead_vendors_pkey PRIMARY KEY (id);
alter table public.leads add constraint leads_pkey PRIMARY KEY (id);
alter table public.monthly_sales_targets add constraint monthly_sales_targets_pkey PRIMARY KEY (month);
alter table public.notices add constraint notices_pkey PRIMARY KEY (id);
alter table public.objection_practice add constraint objection_practice_pkey PRIMARY KEY (staff_id, item_key);
alter table public.otp_codes add constraint otp_codes_pkey PRIMARY KEY (id);
alter table public.otp_devices add constraint otp_devices_pkey PRIMARY KEY (id);
alter table public.password_reset_requests add constraint password_reset_requests_pkey PRIMARY KEY (id);
alter table public.performance_entries add constraint performance_entries_pkey PRIMARY KEY (id);
alter table public.performance_records add constraint performance_records_pkey PRIMARY KEY (id);
alter table public.plan_request_templates add constraint plan_request_templates_pkey PRIMARY KEY (id);
alter table public.plan_requests add constraint plan_requests_pkey PRIMARY KEY (id);
alter table public.policy_exemptions add constraint policy_exemptions_pkey PRIMARY KEY (id);
alter table public.policy_terms add constraint policy_terms_pkey PRIMARY KEY (id);
alter table public.profiles add constraint profiles_pkey PRIMARY KEY (id);
alter table public.push_subscriptions add constraint push_subscriptions_pkey PRIMARY KEY (id);
alter table public.referral_actions add constraint referral_actions_pkey PRIMARY KEY (id);
alter table public.referrals add constraint referrals_pkey PRIMARY KEY (id);
alter table public.salary_calculations add constraint salary_calculations_pkey PRIMARY KEY (id);
alter table public.sales_customer_rows add constraint sales_customer_rows_pkey PRIMARY KEY (id);
alter table public.sales_recruit_rows add constraint sales_recruit_rows_pkey PRIMARY KEY (id);
alter table public.schedule_events add constraint schedule_events_pkey PRIMARY KEY (id);
alter table public.shared_files add constraint shared_files_pkey PRIMARY KEY (id);
alter table public.shared_schedules add constraint shared_schedules_pkey PRIMARY KEY (id);
alter table public.sj_marketing_commands add constraint sj_marketing_commands_pkey PRIMARY KEY (id);
alter table public.sj_marketing_companies add constraint sj_marketing_companies_pkey PRIMARY KEY (id);
alter table public.sj_marketing_docs add constraint sj_marketing_docs_pkey PRIMARY KEY (company_id, path);
alter table public.sj_marketing_status add constraint sj_marketing_status_pkey PRIMARY KEY (id);
alter table public.staff_family_birthdays add constraint staff_family_birthdays_pkey PRIMARY KEY (id);
alter table public.staff_invite_codes add constraint staff_invite_codes_pkey PRIMARY KEY (normalized_phone);
alter table public.staff_login_accounts add constraint staff_login_accounts_pkey PRIMARY KEY (id);
alter table public.staff_memos add constraint staff_memos_pkey PRIMARY KEY (id);
alter table public.teams add constraint teams_pkey PRIMARY KEY (id);
alter table public.training_materials add constraint training_materials_pkey PRIMARY KEY (id);
alter table public.underwriting_analyses add constraint underwriting_analyses_pkey PRIMARY KEY (id);
alter table public.underwriting_diseases add constraint underwriting_diseases_pkey PRIMARY KEY (id);
alter table public.underwriting_exceptions add constraint underwriting_exceptions_pkey PRIMARY KEY (id);
alter table public.underwriting_rules add constraint underwriting_rules_pkey PRIMARY KEY (id);
alter table public.announcement_reads add constraint announcement_reads_announcement_id_profile_id_key UNIQUE (announcement_id, profile_id);
alter table public.commission_rates add constraint commission_rates_ins_grp_month_key UNIQUE (insurer, product_group, effective_month);
alter table public.fc_regions add constraint fc_regions_fc_id_region_key UNIQUE (fc_id, region);
alter table public.insurer_claim_forms add constraint insurer_claim_forms_insurer_key UNIQUE (insurer);
alter table public.insurer_fax add constraint insurer_fax_insurer_key UNIQUE (insurer);
alter table public.lead_vendors add constraint lead_vendors_name_key UNIQUE (name);
alter table public.otp_devices add constraint otp_devices_token_key UNIQUE (token);
alter table public.push_subscriptions add constraint push_subscriptions_endpoint_key UNIQUE (endpoint);
alter table public.referral_actions add constraint referral_actions_policy_id_kind_due_date_key UNIQUE (policy_id, kind, due_date);
alter table public.shared_files add constraint shared_files_path_key UNIQUE (path);
alter table public.staff_login_accounts add constraint staff_login_accounts_normalized_phone_key UNIQUE (normalized_phone);
alter table public.underwriting_diseases add constraint underwriting_diseases_name_key UNIQUE (name);
alter table public.underwriting_rules add constraint underwriting_rules_disease_id_insurer_key UNIQUE (disease_id, insurer);
alter table public.underwriting_rules add constraint underwriting_rules_disease_insurer_key UNIQUE (disease_id, insurer);
alter table public.alimtalk_logs add constraint alimtalk_logs_kind_check CHECK ((kind = ANY (ARRAY['confirm'::text, 'reminder'::text, 'change'::text])));
alter table public.alimtalk_logs add constraint alimtalk_logs_status_check CHECK ((status = ANY (ARRAY['success'::text, 'failed'::text])));
alter table public.announcements add constraint announcements_priority_check CHECK ((priority = ANY (ARRAY['normal'::text, 'important'::text, 'urgent'::text])));
alter table public.announcements add constraint announcements_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text, 'hidden'::text, 'archived'::text])));
alter table public.announcements add constraint announcements_target_role_check CHECK ((target_role = ANY (ARRAY['owner'::text, 'admin'::text, 'team-leader'::text, 'fc'::text, 'back-office'::text])));
alter table public.announcements add constraint announcements_target_type_check CHECK ((target_type = ANY (ARRAY['all'::text, 'role'::text, 'team'::text])));
alter table public.attendance_records add constraint attendance_records_status_check CHECK ((status = ANY (ARRAY['normal'::text, 'late'::text, 'early-leave'::text, 'missing'::text])));
alter table public.attendance_records add constraint attendance_records_type_check CHECK ((type = ANY (ARRAY['check-in'::text, 'check-out'::text])));
alter table public.claim_fax_targets add constraint claim_fax_targets_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'sending'::text, 'sent'::text, 'failed'::text])));
alter table public.claim_finder_runs add constraint claim_finder_runs_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'running'::text, 'completed'::text, 'failed'::text])));
alter table public.company_contacts add constraint company_contacts_category_chk CHECK ((category = ANY (ARRAY['sonbo'::text, 'saengbo'::text])));
alter table public.consultations add constraint consultations_channel_check CHECK (((channel IS NULL) OR (channel = ANY (ARRAY['face'::text, 'phone'::text, 'message'::text]))));
alter table public.consultations add constraint consultations_consultation_type_check CHECK ((consultation_type = ANY (ARRAY['first'::text, 'follow-up'::text, 'proposal'::text, 'closing'::text, 'aftercare'::text, 'ap'::text, 'meeting-1'::text, 'meeting-2'::text, 'meeting-3'::text, 'delivery'::text, 'referral'::text])));
alter table public.consultations add constraint consultations_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'completed'::text, 'cancelled'::text])));
alter table public.content_items add constraint content_items_body_len CHECK ((char_length(body) <= 5000));
alter table public.content_items add constraint content_items_status_chk CHECK ((status = ANY (ARRAY['idea'::text, 'drafting'::text, 'scheduled'::text, 'published'::text])));
alter table public.content_items add constraint content_items_title_len CHECK ((char_length(title) <= 100));
alter table public.customer_registrations add constraint customer_registrations_status_check CHECK ((status = ANY (ARRAY['requested'::text, 'done'::text, 'rejected'::text])));
alter table public.customers add constraint customers_status_check CHECK ((status = ANY (ARRAY['new'::text, 'contacted'::text, 'consulting'::text, 'proposal'::text, 'closing'::text, 'contracted'::text, 'lost'::text])));
alter table public.dev_requests add constraint dev_requests_status_check CHECK ((status = ANY (ARRAY['new'::text, 'doing'::text, 'done'::text])));
alter table public.exemption_alerts add constraint exemption_alerts_kind_check CHECK ((kind = ANY (ARRAY['approaching'::text, 'due'::text])));
alter table public.health_record_requests add constraint health_record_requests_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'awaiting_customer'::text, 'awaiting_auth'::text, 'consented'::text, 'fetching'::text, 'completed'::text, 'failed'::text, 'expired'::text])));
alter table public.jikchul_reports add constraint jikchul_reports_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])));
alter table public.lead_purchases add constraint lead_purchases_qty_check CHECK (((qty > 0) AND (qty <= 10000)));
alter table public.monthly_sales_targets add constraint monthly_sales_targets_amount_check CHECK ((amount >= (0)::numeric));
alter table public.password_reset_requests add constraint password_reset_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'used'::text])));
alter table public.performance_entries add constraint performance_entries_amount_check CHECK ((amount >= (0)::numeric));
alter table public.performance_entries add constraint performance_entries_category_check CHECK ((category = ANY (ARRAY['life'::text, 'non-life'::text, 'short-term'::text])));
alter table public.performance_entries add constraint performance_entries_channel_check CHECK (((channel IS NULL) OR (channel = ANY (ARRAY['acquaintance'::text, 'referral'::text, 'db'::text]))));
alter table public.performance_entries add constraint performance_entries_month_check CHECK ((month ~ '^\d{4}-\d{2}$'::text));
alter table public.performance_records add constraint performance_month_format CHECK ((month ~ '^\d{4}-\d{2}$'::text));
alter table public.performance_records add constraint performance_records_source_check CHECK ((source = ANY (ARRAY['self'::text, 'excel'::text])));
alter table public.policy_exemptions add constraint policy_exemptions_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'ai'::text])));
alter table public.policy_exemptions add constraint policy_exemptions_waiting_days_check CHECK (((waiting_days >= 0) AND (waiting_days <= 3650)));
alter table public.profiles add constraint profiles_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'admin'::text, 'team-leader'::text, 'fc'::text, 'back-office'::text])));
alter table public.profiles add constraint profiles_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text])));
alter table public.schedule_events add constraint schedule_events_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'done'::text, 'cancelled'::text])));
alter table public.schedule_events add constraint schedule_events_type_check CHECK ((type = ANY (ARRAY['ap'::text, 'meeting-1'::text, 'meeting-2'::text, 'meeting-3'::text, 'closing'::text, 'delivery'::text, 'intro-meeting'::text, 'meeting'::text, 'personal'::text, 'consultation'::text, 'contract'::text, 'follow-up'::text, 'internal'::text])));
alter table public.shared_files add constraint shared_files_scope_check CHECK ((scope = ANY (ARRAY['company'::text, 'personal'::text])));
alter table public.sj_marketing_commands add constraint sj_marketing_commands_kind_check CHECK ((kind = ANY (ARRAY['company'::text, 'meeting'::text, 'work'::text, 'apply'::text, 'digest'::text, 'answer'::text, 'stop'::text])));
alter table public.sj_marketing_commands add constraint sj_marketing_commands_payload_check CHECK ((length((payload)::text) <= 8000));
alter table public.sj_marketing_commands add constraint sj_marketing_commands_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'taken'::text, 'running'::text, 'done'::text, 'error'::text, 'stopped'::text])));
alter table public.sj_marketing_companies add constraint sj_marketing_companies_id_check CHECK ((id ~ '^[a-z0-9-]{1,60}$'::text));
alter table public.sj_marketing_docs add constraint sj_marketing_docs_path_check CHECK (((length(path) >= 1) AND (length(path) <= 300)));
alter table public.sj_marketing_status add constraint sj_marketing_status_id_check CHECK ((id = 1));
alter table public.staff_family_birthdays add constraint staff_family_birthdays_relation_check CHECK ((relation = ANY (ARRAY['본인'::text, '배우자'::text, '자녀'::text, '부모'::text, '형제자매'::text, '기타'::text])));
alter table public.staff_family_birthdays add constraint staff_family_birthdays_rrn_front_check CHECK ((rrn_front ~ '^[0-9]{6,7}$'::text));
alter table public.staff_login_accounts add constraint staff_login_accounts_password_status_check CHECK ((password_status = ANY (ARRAY['not-set'::text, 'set'::text, 'reset-requested'::text, 'reset-approved'::text])));
alter table public.staff_login_accounts add constraint staff_login_accounts_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'admin'::text, 'team-leader'::text, 'fc'::text, 'back-office'::text])));
alter table public.staff_login_accounts add constraint staff_login_accounts_status_check CHECK ((status = ANY (ARRAY['invited'::text, 'active'::text, 'inactive'::text, 'blocked'::text])));
alter table public.staff_memos add constraint staff_memos_body_len CHECK ((char_length(body) <= 10000));
alter table public.staff_memos add constraint staff_memos_title_len CHECK ((char_length(title) <= 100));
alter table public.teams add constraint teams_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text])));
alter table public.training_materials add constraint training_materials_source_type_check CHECK ((source_type = ANY (ARRAY['video'::text, 'youtube'::text, 'text'::text])));
alter table public.training_materials add constraint training_materials_status_check CHECK ((status = ANY (ARRAY['ready'::text, 'failed'::text])));
alter table public.underwriting_rules add constraint underwriting_rules_status_check CHECK ((status = ANY (ARRAY['standard'::text, 'simplified'::text, 'exclusion'::text, 'loading'::text, 'decline'::text, 'unknown'::text])));

-- ===== fks =====
alter table public.alimtalk_logs add constraint alimtalk_logs_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.alimtalk_logs add constraint alimtalk_logs_schedule_id_fkey FOREIGN KEY (schedule_id) REFERENCES schedule_events(id) ON DELETE SET NULL;
alter table public.alimtalk_logs add constraint alimtalk_logs_sent_by_fkey FOREIGN KEY (sent_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.alimtalk_logs add constraint alimtalk_logs_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.announcement_reads add constraint announcement_reads_announcement_id_fkey FOREIGN KEY (announcement_id) REFERENCES announcements(id) ON DELETE CASCADE;
alter table public.announcement_reads add constraint announcement_reads_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.announcements add constraint announcements_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.announcements add constraint announcements_target_team_id_fkey FOREIGN KEY (target_team_id) REFERENCES teams(id) ON DELETE SET NULL;
alter table public.app_settings add constraint app_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.attendance_pauses add constraint attendance_pauses_paused_by_fkey FOREIGN KEY (paused_by) REFERENCES auth.users(id);
alter table public.attendance_pauses add constraint attendance_pauses_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.attendance_records add constraint attendance_records_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.birthday_alerts add constraint birthday_alerts_family_id_fkey FOREIGN KEY (family_id) REFERENCES staff_family_birthdays(id) ON DELETE CASCADE;
alter table public.board_comments add constraint board_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.board_comments add constraint board_comments_post_id_fkey FOREIGN KEY (post_id) REFERENCES board_posts(id) ON DELETE CASCADE;
alter table public.board_posts add constraint board_posts_author_id_fkey FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.chat_conversations add constraint chat_conversations_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.chat_messages add constraint chat_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE;
alter table public.chat_messages add constraint chat_messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.chat_participants add constraint chat_participants_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE;
alter table public.chat_participants add constraint chat_participants_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.claim_analyses add constraint claim_analyses_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.claim_analyses add constraint claim_analyses_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.claim_fax_submissions add constraint claim_fax_submissions_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.claim_fax_submissions add constraint claim_fax_submissions_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.claim_fax_targets add constraint claim_fax_targets_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES claim_fax_submissions(id) ON DELETE CASCADE;
alter table public.claim_finder_reviews add constraint claim_finder_reviews_run_id_fkey FOREIGN KEY (run_id) REFERENCES claim_finder_runs(id) ON DELETE CASCADE;
alter table public.claim_finder_reviews add constraint claim_finder_reviews_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.claim_finder_runs add constraint claim_finder_runs_health_record_request_id_fkey FOREIGN KEY (health_record_request_id) REFERENCES health_record_requests(id) ON DELETE CASCADE;
alter table public.claim_finder_runs add constraint claim_finder_runs_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.coaching_notes add constraint coaching_notes_author_id_fkey FOREIGN KEY (author_id) REFERENCES profiles(id);
alter table public.coaching_notes add constraint coaching_notes_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.commission_rates add constraint commission_rates_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.company_contacts add constraint company_contacts_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.consultations add constraint consultations_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.consultations add constraint consultations_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.contact_logs add constraint contact_logs_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.contact_logs add constraint contact_logs_fc_id_fkey FOREIGN KEY (fc_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.content_items add constraint content_items_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.coverage_analyses add constraint coverage_analyses_owner_staff_id_fkey FOREIGN KEY (owner_staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.coverage_ba_analyses add constraint coverage_ba_analyses_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.coverage_ba_analyses add constraint coverage_ba_analyses_owner_staff_id_fkey FOREIGN KEY (owner_staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.customer_policies add constraint customer_policies_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.customer_registrations add constraint customer_registrations_checked_by_fkey FOREIGN KEY (checked_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.customer_registrations add constraint customer_registrations_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.customer_registrations add constraint customer_registrations_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.customers add constraint customers_owner_staff_id_fkey FOREIGN KEY (owner_staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.display_overrides add constraint display_overrides_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.exemption_alerts add constraint exemption_alerts_exemption_id_fkey FOREIGN KEY (exemption_id) REFERENCES policy_exemptions(id) ON DELETE CASCADE;
alter table public.exemption_alerts add constraint exemption_alerts_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.fc_regions add constraint fc_regions_fc_id_fkey FOREIGN KEY (fc_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.insurance_analyses add constraint insurance_analyses_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.insurer_claim_forms add constraint insurer_claim_forms_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.insurer_fax add constraint insurer_fax_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.jikchul_reports add constraint jikchul_reports_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth.users(id);
alter table public.jikchul_reports add constraint jikchul_reports_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.knowledge_posts add constraint knowledge_posts_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.lead_db_types add constraint lead_db_types_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.lead_purchases add constraint lead_purchases_fc_id_fkey FOREIGN KEY (fc_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.lead_transfers add constraint lead_transfers_from_fc_id_fkey FOREIGN KEY (from_fc_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.lead_transfers add constraint lead_transfers_to_fc_id_fkey FOREIGN KEY (to_fc_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.leads add constraint leads_assigned_fc_id_fkey FOREIGN KEY (assigned_fc_id) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.monthly_sales_targets add constraint monthly_sales_targets_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id);
alter table public.notices add constraint notices_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.objection_practice add constraint objection_practice_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.otp_codes add constraint otp_codes_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.otp_devices add constraint otp_devices_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.password_reset_requests add constraint password_reset_requests_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.performance_entries add constraint performance_entries_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.performance_entries add constraint performance_entries_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL;
alter table public.performance_records add constraint performance_records_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.plan_request_templates add constraint plan_request_templates_fc_id_fkey FOREIGN KEY (fc_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.plan_requests add constraint plan_requests_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.plan_requests add constraint plan_requests_fc_id_fkey FOREIGN KEY (fc_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.policy_exemptions add constraint policy_exemptions_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.policy_exemptions add constraint policy_exemptions_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.policy_terms add constraint policy_terms_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.profiles add constraint profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.push_subscriptions add constraint push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.referral_actions add constraint referral_actions_policy_id_fkey FOREIGN KEY (policy_id) REFERENCES customer_policies(id) ON DELETE CASCADE;
alter table public.referrals add constraint referrals_fc_id_fkey FOREIGN KEY (fc_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.referrals add constraint referrals_referrer_customer_id_fkey FOREIGN KEY (referrer_customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.salary_calculations add constraint salary_calculations_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.schedule_events add constraint schedule_events_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
alter table public.schedule_events add constraint schedule_events_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE SET NULL;
alter table public.schedule_events add constraint schedule_events_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.shared_files add constraint shared_files_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.shared_files add constraint shared_files_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.shared_schedules add constraint shared_schedules_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.sj_marketing_commands add constraint sj_marketing_commands_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.sj_marketing_docs add constraint sj_marketing_docs_company_id_fkey FOREIGN KEY (company_id) REFERENCES sj_marketing_companies(id) ON DELETE CASCADE;
alter table public.staff_family_birthdays add constraint staff_family_birthdays_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.staff_invite_codes add constraint staff_invite_codes_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.staff_login_accounts add constraint staff_login_accounts_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.staff_login_accounts add constraint staff_login_accounts_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.staff_memos add constraint staff_memos_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.training_materials add constraint training_materials_owner_staff_id_fkey FOREIGN KEY (owner_staff_id) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.underwriting_analyses add constraint underwriting_analyses_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;
alter table public.underwriting_exceptions add constraint underwriting_exceptions_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
alter table public.underwriting_rules add constraint underwriting_rules_disease_id_fkey FOREIGN KEY (disease_id) REFERENCES underwriting_diseases(id) ON DELETE CASCADE;
alter table public.underwriting_rules add constraint underwriting_rules_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;

-- ===== indexes =====
CREATE INDEX alimtalk_logs_schedule_idx ON public.alimtalk_logs USING btree (schedule_id, kind, status, created_at DESC);
CREATE INDEX alimtalk_logs_staff_idx ON public.alimtalk_logs USING btree (staff_id, created_at DESC);
CREATE INDEX announcement_reads_announcement_id_idx ON public.announcement_reads USING btree (announcement_id);
CREATE INDEX announcement_reads_profile_id_idx ON public.announcement_reads USING btree (profile_id);
CREATE INDEX announcements_pinned_idx ON public.announcements USING btree (pinned);
CREATE INDEX announcements_published_at_idx ON public.announcements USING btree (published_at DESC);
CREATE INDEX announcements_status_idx ON public.announcements USING btree (status);
CREATE INDEX announcements_target_role_idx ON public.announcements USING btree (target_role);
CREATE INDEX announcements_target_team_id_idx ON public.announcements USING btree (target_team_id);
CREATE INDEX announcements_target_type_idx ON public.announcements USING btree (target_type);
CREATE INDEX attendance_records_status_idx ON public.attendance_records USING btree (status);
CREATE INDEX attendance_records_timestamp_idx ON public.attendance_records USING btree ("timestamp" DESC);
CREATE INDEX attendance_records_type_idx ON public.attendance_records USING btree (type);
CREATE INDEX idx_attendance_staff ON public.attendance_records USING btree (staff_id);
CREATE INDEX birthday_alerts_recent_idx ON public.birthday_alerts USING btree (created_at DESC);
CREATE INDEX board_comments_post_idx ON public.board_comments USING btree (post_id, created_at);
CREATE INDEX board_meeting_reports_created_idx ON public.board_meeting_reports USING btree (created_at DESC);
CREATE INDEX board_posts_category_idx ON public.board_posts USING btree (category, created_at DESC);
CREATE INDEX board_posts_created_idx ON public.board_posts USING btree (created_at DESC);
CREATE INDEX chat_conversations_recent_idx ON public.chat_conversations USING btree (last_message_at DESC);
CREATE INDEX chat_messages_conv_idx ON public.chat_messages USING btree (conversation_id, created_at);
CREATE INDEX chat_participants_profile_idx ON public.chat_participants USING btree (profile_id);
CREATE INDEX claim_analyses_customer_idx ON public.claim_analyses USING btree (customer_id, created_at DESC);
CREATE INDEX claim_fax_submissions_staff_idx ON public.claim_fax_submissions USING btree (staff_id, created_at DESC);
CREATE INDEX claim_fax_targets_sub_idx ON public.claim_fax_targets USING btree (submission_id);
CREATE INDEX claim_finder_reviews_run_idx ON public.claim_finder_reviews USING btree (run_id, created_at DESC);
CREATE INDEX claim_finder_runs_customer_idx ON public.claim_finder_runs USING btree (customer_id);
CREATE INDEX claim_finder_runs_hr_idx ON public.claim_finder_runs USING btree (health_record_request_id);
CREATE INDEX claim_finder_runs_staff_idx ON public.claim_finder_runs USING btree (staff_id, created_at DESC);
CREATE INDEX coaching_notes_staff_idx ON public.coaching_notes USING btree (staff_id, created_at DESC);
CREATE INDEX company_contacts_category_sort_idx ON public.company_contacts USING btree (category, sort_order);
CREATE INDEX company_contacts_insurer_idx ON public.company_contacts USING btree (insurer, sort_order);
CREATE INDEX consultations_scheduled_at_idx ON public.consultations USING btree (scheduled_at DESC);
CREATE INDEX consultations_status_idx ON public.consultations USING btree (status);
CREATE INDEX consultations_updated_at_idx ON public.consultations USING btree (updated_at DESC);
CREATE INDEX idx_consultations_customer ON public.consultations USING btree (customer_id);
CREATE INDEX idx_consultations_staff ON public.consultations USING btree (staff_id);
CREATE INDEX contact_logs_customer_idx ON public.contact_logs USING btree (customer_id, contacted_at DESC);
CREATE INDEX contact_logs_fc_idx ON public.contact_logs USING btree (fc_id, contacted_at DESC);
CREATE INDEX content_items_owner_sched_idx ON public.content_items USING btree (owner_id, scheduled_at);
CREATE INDEX coverage_analyses_owner_idx ON public.coverage_analyses USING btree (owner_staff_id, updated_at DESC);
CREATE INDEX coverage_ba_customer_idx ON public.coverage_ba_analyses USING btree (customer_id, updated_at DESC);
CREATE INDEX coverage_ba_owner_idx ON public.coverage_ba_analyses USING btree (owner_staff_id, updated_at DESC);
CREATE INDEX customer_policies_customer_idx ON public.customer_policies USING btree (customer_id, created_at DESC);
CREATE INDEX customer_registrations_status_idx ON public.customer_registrations USING btree (status, requested_at DESC);
CREATE INDEX customers_household_idx ON public.customers USING btree (household_id);
CREATE INDEX customers_status_idx ON public.customers USING btree (status);
CREATE INDEX customers_updated_at_idx ON public.customers USING btree (updated_at DESC);
CREATE INDEX idx_customers_owner ON public.customers USING btree (owner_staff_id);
CREATE INDEX idx_customers_team ON public.customers USING btree (team_id);
CREATE INDEX dev_requests_created_idx ON public.dev_requests USING btree (created_at DESC);
CREATE INDEX exemption_alerts_staff_idx ON public.exemption_alerts USING btree (staff_id, created_at DESC);
CREATE INDEX fc_regions_region_idx ON public.fc_regions USING btree (region);
CREATE INDEX health_record_requests_customer_idx ON public.health_record_requests USING btree (customer_id);
CREATE INDEX health_record_requests_link_idx ON public.health_record_requests USING btree (link_expires_at) WHERE (link_token_hash IS NOT NULL);
CREATE INDEX health_record_requests_staff_idx ON public.health_record_requests USING btree (staff_id, created_at DESC);
CREATE INDEX insurance_analyses_customer_idx ON public.insurance_analyses USING btree (customer_id, created_at DESC);
CREATE INDEX insurance_analyses_staff_idx ON public.insurance_analyses USING btree (staff_id, created_at DESC);
CREATE INDEX jikchul_reports_date_idx ON public.jikchul_reports USING btree (for_date, status);
CREATE INDEX jikchul_reports_staff_idx ON public.jikchul_reports USING btree (staff_id, for_date DESC);
CREATE INDEX knowledge_posts_category_idx ON public.knowledge_posts USING btree (category, created_at DESC);
CREATE INDEX knowledge_posts_created_idx ON public.knowledge_posts USING btree (created_at DESC);
CREATE UNIQUE INDEX lead_db_types_name_ci_key ON public.lead_db_types USING btree (lower(name));
CREATE INDEX lead_purchases_fc_month_idx ON public.lead_purchases USING btree (fc_id, month);
CREATE INDEX lead_transfers_from_idx ON public.lead_transfers USING btree (from_fc_id, created_at DESC);
CREATE INDEX lead_transfers_to_idx ON public.lead_transfers USING btree (to_fc_id, created_at DESC);
CREATE INDEX leads_assigned_idx ON public.leads USING btree (assigned_fc_id, status, assigned_at DESC);
CREATE INDEX leads_created_idx ON public.leads USING btree (created_at DESC);
CREATE INDEX leads_status_idx ON public.leads USING btree (status, assigned_at DESC);
CREATE INDEX leads_vendor_idx ON public.leads USING btree (vendor);
CREATE INDEX otp_codes_created_idx ON public.otp_codes USING btree (created_at DESC);
CREATE INDEX otp_codes_staff_idx ON public.otp_codes USING btree (staff_id);
CREATE INDEX password_reset_requests_phone_idx ON public.password_reset_requests USING btree (normalized_phone);
CREATE INDEX password_reset_requests_status_idx ON public.password_reset_requests USING btree (status);
CREATE INDEX performance_entries_month_idx ON public.performance_entries USING btree (month, staff_id);
CREATE INDEX idx_performance_staff_month ON public.performance_records USING btree (staff_id, month);
CREATE UNIQUE INDEX performance_records_staff_month_source_key ON public.performance_records USING btree (staff_id, month, source);
CREATE INDEX plan_request_templates_fc_idx ON public.plan_request_templates USING btree (fc_id, created_at DESC);
CREATE INDEX plan_requests_customer_idx ON public.plan_requests USING btree (customer_id, created_at DESC);
CREATE INDEX plan_requests_fc_idx ON public.plan_requests USING btree (fc_id, created_at DESC);
CREATE INDEX policy_exemptions_customer_idx ON public.policy_exemptions USING btree (customer_id);
CREATE INDEX policy_exemptions_staff_idx ON public.policy_exemptions USING btree (staff_id, waiting_end);
CREATE INDEX profiles_role_idx ON public.profiles USING btree (role);
CREATE INDEX profiles_status_idx ON public.profiles USING btree (status);
CREATE INDEX profiles_team_id_idx ON public.profiles USING btree (team_id);
CREATE INDEX push_subscriptions_user_idx ON public.push_subscriptions USING btree (user_id);
CREATE INDEX referrals_created_idx ON public.referrals USING btree (created_at DESC);
CREATE INDEX referrals_fc_idx ON public.referrals USING btree (fc_id, status, created_at DESC);
CREATE INDEX referrals_referrer_idx ON public.referrals USING btree (referrer_customer_id, created_at DESC);
CREATE INDEX salary_calcs_staff_month_idx ON public.salary_calculations USING btree (staff_id, calc_month);
CREATE INDEX sales_customer_rows_staff_month_idx ON public.sales_customer_rows USING btree (staff_id, month, order_index);
CREATE INDEX sales_recruit_rows_staff_month_idx ON public.sales_recruit_rows USING btree (staff_id, month, order_index);
CREATE INDEX idx_schedule_staff ON public.schedule_events USING btree (staff_id);
CREATE INDEX schedule_events_customer_id_idx ON public.schedule_events USING btree (customer_id);
CREATE INDEX schedule_events_lead_idx ON public.schedule_events USING btree (lead_id) WHERE (lead_id IS NOT NULL);
CREATE INDEX schedule_events_starts_at_idx ON public.schedule_events USING btree (starts_at);
CREATE INDEX schedule_events_status_idx ON public.schedule_events USING btree (status);
CREATE INDEX schedule_events_type_idx ON public.schedule_events USING btree (type);
CREATE INDEX shared_files_owner_idx ON public.shared_files USING btree (owner_id, created_at DESC);
CREATE INDEX shared_files_scope_idx ON public.shared_files USING btree (scope, created_at DESC);
CREATE INDEX sj_marketing_commands_status_idx ON public.sj_marketing_commands USING btree (status, created_at);
CREATE INDEX staff_family_birthdays_staff_idx ON public.staff_family_birthdays USING btree (staff_id);
CREATE INDEX staff_login_accounts_role_idx ON public.staff_login_accounts USING btree (role);
CREATE INDEX staff_login_accounts_status_idx ON public.staff_login_accounts USING btree (status);
CREATE INDEX staff_login_accounts_team_id_idx ON public.staff_login_accounts USING btree (team_id);
CREATE INDEX staff_memos_staff_updated_idx ON public.staff_memos USING btree (staff_id, updated_at DESC);
CREATE INDEX teams_leader_id_idx ON public.teams USING btree (leader_id);
CREATE INDEX teams_status_idx ON public.teams USING btree (status);
CREATE INDEX training_materials_created_idx ON public.training_materials USING btree (created_at DESC);
CREATE INDEX underwriting_analyses_customer_idx ON public.underwriting_analyses USING btree (customer_id, created_at DESC);
CREATE INDEX underwriting_analyses_staff_idx ON public.underwriting_analyses USING btree (staff_id, created_at DESC);
CREATE INDEX uw_exceptions_disease_idx ON public.underwriting_exceptions USING btree (disease);
CREATE INDEX uw_exceptions_insurer_idx ON public.underwriting_exceptions USING btree (insurer);
CREATE INDEX underwriting_rules_disease_id_idx ON public.underwriting_rules USING btree (disease_id);

-- ===== triggers =====
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user();
CREATE TRIGGER claim_finder_runs_guard_trg BEFORE UPDATE ON public.claim_finder_runs FOR EACH ROW EXECUTE FUNCTION claim_finder_runs_guard();
CREATE TRIGGER company_contacts_touch BEFORE UPDATE ON public.company_contacts FOR EACH ROW EXECUTE FUNCTION company_contacts_touch();
CREATE TRIGGER customer_registrations_push AFTER INSERT OR UPDATE ON public.customer_registrations FOR EACH ROW EXECUTE FUNCTION notify_push_registration();
CREATE TRIGGER dev_requests_touch BEFORE UPDATE ON public.dev_requests FOR EACH ROW EXECUTE FUNCTION sales_rows_touch();
CREATE TRIGGER health_record_requests_touch_trg BEFORE UPDATE ON public.health_record_requests FOR EACH ROW EXECUTE FUNCTION health_record_requests_touch();
CREATE TRIGGER trg_health_record_autolink BEFORE INSERT OR UPDATE OF customer_name, status ON public.health_record_requests FOR EACH ROW EXECUTE FUNCTION health_record_autolink_customer();
CREATE TRIGGER insurer_fax_touch BEFORE UPDATE ON public.insurer_fax FOR EACH ROW EXECUTE FUNCTION insurer_fax_touch();
CREATE TRIGGER policy_exemptions_touch BEFORE UPDATE ON public.policy_exemptions FOR EACH ROW EXECUTE FUNCTION policy_exemptions_touch();
CREATE TRIGGER profiles_guard_privileged BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION profiles_guard_privileged();
CREATE TRIGGER sales_customer_rows_touch BEFORE UPDATE ON public.sales_customer_rows FOR EACH ROW EXECUTE FUNCTION sales_rows_touch();
CREATE TRIGGER sales_recruit_rows_touch BEFORE UPDATE ON public.sales_recruit_rows FOR EACH ROW EXECUTE FUNCTION sales_rows_touch();
CREATE TRIGGER staff_family_birthdays_touch BEFORE UPDATE ON public.staff_family_birthdays FOR EACH ROW EXECUTE FUNCTION staff_family_birthdays_touch();
CREATE TRIGGER staff_login_status_sync AFTER INSERT OR UPDATE OF status, profile_id ON public.staff_login_accounts FOR EACH ROW EXECUTE FUNCTION sync_profile_status_from_login();

-- ===== rls =====
alter table public.alimtalk_logs enable row level security;
alter table public.announcement_reads enable row level security;
alter table public.announcements enable row level security;
alter table public.app_settings enable row level security;
alter table public.app_shared_logins enable row level security;
alter table public.attendance_pauses enable row level security;
alter table public.attendance_records enable row level security;
alter table public.birthday_alerts enable row level security;
alter table public.board_comments enable row level security;
alter table public.board_meeting_reports enable row level security;
alter table public.board_posts enable row level security;
alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_participants enable row level security;
alter table public.claim_analyses enable row level security;
alter table public.claim_fax_submissions enable row level security;
alter table public.claim_fax_targets enable row level security;
alter table public.claim_finder_reviews enable row level security;
alter table public.claim_finder_runs enable row level security;
alter table public.coaching_notes enable row level security;
alter table public.commission_rates enable row level security;
alter table public.company_contacts enable row level security;
alter table public.company_scripts enable row level security;
alter table public.consultations enable row level security;
alter table public.contact_logs enable row level security;
alter table public.content_items enable row level security;
alter table public.coverage_analyses enable row level security;
alter table public.coverage_ba_analyses enable row level security;
alter table public.customer_policies enable row level security;
alter table public.customer_registrations enable row level security;
alter table public.customers enable row level security;
alter table public.dev_requests enable row level security;
alter table public.display_overrides enable row level security;
alter table public.exemption_alerts enable row level security;
alter table public.fc_regions enable row level security;
alter table public.health_record_requests enable row level security;
alter table public.insurance_analyses enable row level security;
alter table public.insurer_claim_forms enable row level security;
alter table public.insurer_fax enable row level security;
alter table public.jikchul_reports enable row level security;
alter table public.knowledge_posts enable row level security;
alter table public.lead_db_types enable row level security;
alter table public.lead_purchases enable row level security;
alter table public.lead_transfers enable row level security;
alter table public.lead_vendors enable row level security;
alter table public.leads enable row level security;
alter table public.monthly_sales_targets enable row level security;
alter table public.notices enable row level security;
alter table public.objection_practice enable row level security;
alter table public.otp_codes enable row level security;
alter table public.otp_devices enable row level security;
alter table public.password_reset_requests enable row level security;
alter table public.performance_entries enable row level security;
alter table public.performance_records enable row level security;
alter table public.plan_request_templates enable row level security;
alter table public.plan_requests enable row level security;
alter table public.policy_exemptions enable row level security;
alter table public.policy_terms enable row level security;
alter table public.profiles enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.referral_actions enable row level security;
alter table public.referrals enable row level security;
alter table public.salary_calculations enable row level security;
alter table public.sales_customer_rows enable row level security;
alter table public.sales_recruit_rows enable row level security;
alter table public.schedule_events enable row level security;
alter table public.shared_files enable row level security;
alter table public.shared_schedules enable row level security;
alter table public.sj_marketing_commands enable row level security;
alter table public.sj_marketing_companies enable row level security;
alter table public.sj_marketing_docs enable row level security;
alter table public.sj_marketing_status enable row level security;
alter table public.staff_family_birthdays enable row level security;
alter table public.staff_invite_codes enable row level security;
alter table public.staff_login_accounts enable row level security;
alter table public.staff_memos enable row level security;
alter table public.teams enable row level security;
alter table public.training_materials enable row level security;
alter table public.underwriting_analyses enable row level security;
alter table public.underwriting_diseases enable row level security;
alter table public.underwriting_exceptions enable row level security;
alter table public.underwriting_rules enable row level security;

-- ===== policies =====
create policy alimtalk_logs_select on public.alimtalk_logs as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy reads_insert_own on public.announcement_reads as PERMISSIVE for INSERT to authenticated with check ((profile_id = auth.uid()));
create policy reads_select_own on public.announcement_reads as PERMISSIVE for SELECT to authenticated using (((profile_id = auth.uid()) OR is_owner_or_admin()));
create policy reads_update_own on public.announcement_reads as PERMISSIVE for UPDATE to authenticated using ((profile_id = auth.uid())) with check ((profile_id = auth.uid()));
create policy announcements_backoffice_manage on public.announcements as PERMISSIVE for ALL to public using (is_backoffice()) with check (is_backoffice());
create policy announcements_delete_admin on public.announcements as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy announcements_insert_admin on public.announcements as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy announcements_select on public.announcements as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR ((status = 'published'::text) AND ((target_type = 'all'::text) OR ((target_type = 'role'::text) AND (target_role = current_user_role())) OR ((target_type = 'team'::text) AND (target_team_id = current_user_team_id()))))));
create policy announcements_update_admin on public.announcements as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy app_settings_select on public.app_settings as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy app_settings_write on public.app_settings as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy app_shared_logins_select on public.app_shared_logins as PERMISSIVE for SELECT to authenticated using (true);
create policy app_shared_logins_write on public.app_shared_logins as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy attendance_pauses_delete on public.attendance_pauses as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy attendance_pauses_insert on public.attendance_pauses as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy attendance_pauses_select on public.attendance_pauses as PERMISSIVE for SELECT to authenticated using ((auth.uid() IS NOT NULL));
create policy attendance_backoffice_read on public.attendance_records as PERMISSIVE for SELECT to public using (is_backoffice());
create policy attendance_delete_admin on public.attendance_records as PERMISSIVE for DELETE to public using (is_owner_or_admin());
create policy attendance_insert on public.attendance_records as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy attendance_modify_own on public.attendance_records as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy attendance_select on public.attendance_records as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid()) OR (is_team_leader() AND (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = attendance_records.staff_id) AND (p.team_id = current_user_team_id())))))));
create policy birthday_alerts_backoffice_read on public.birthday_alerts as PERMISSIVE for SELECT to public using (is_backoffice());
create policy birthday_alerts_select_admin on public.birthday_alerts as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy board_comments_delete on public.board_comments as PERMISSIVE for DELETE to authenticated using (((author_id = auth.uid()) OR is_owner_or_admin()));
create policy board_comments_insert on public.board_comments as PERMISSIVE for INSERT to authenticated with check ((author_id = auth.uid()));
create policy board_comments_select on public.board_comments as PERMISSIVE for SELECT to authenticated using (true);
create policy board_meeting_reports_delete on public.board_meeting_reports as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy board_meeting_reports_insert on public.board_meeting_reports as PERMISSIVE for INSERT to authenticated with check ((is_owner_or_admin() AND (created_by = auth.uid())));
create policy board_meeting_reports_select on public.board_meeting_reports as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy board_meeting_reports_update on public.board_meeting_reports as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy board_posts_delete on public.board_posts as PERMISSIVE for DELETE to authenticated using (((author_id = auth.uid()) OR is_owner_or_admin()));
create policy board_posts_insert on public.board_posts as PERMISSIVE for INSERT to authenticated with check ((author_id = auth.uid()));
create policy board_posts_select on public.board_posts as PERMISSIVE for SELECT to authenticated using (true);
create policy board_posts_update on public.board_posts as PERMISSIVE for UPDATE to authenticated using (((author_id = auth.uid()) OR is_owner_or_admin())) with check (((author_id = auth.uid()) OR is_owner_or_admin()));
create policy chat_conv_insert on public.chat_conversations as PERMISSIVE for INSERT to authenticated with check ((created_by = auth.uid()));
create policy chat_conv_select on public.chat_conversations as PERMISSIVE for SELECT to authenticated using ((is_chat_member(id) OR (created_by = auth.uid())));
create policy chat_conv_update on public.chat_conversations as PERMISSIVE for UPDATE to authenticated using (is_chat_member(id)) with check (is_chat_member(id));
create policy chat_msg_insert on public.chat_messages as PERMISSIVE for INSERT to authenticated with check ((is_chat_member(conversation_id) AND (sender_id = auth.uid())));
create policy chat_msg_select on public.chat_messages as PERMISSIVE for SELECT to authenticated using (is_chat_member(conversation_id));
create policy chat_part_delete_self on public.chat_participants as PERMISSIVE for DELETE to authenticated using ((profile_id = auth.uid()));
create policy chat_part_insert on public.chat_participants as PERMISSIVE for INSERT to authenticated with check (((profile_id = auth.uid()) OR (EXISTS ( SELECT 1
   FROM chat_conversations c
  WHERE ((c.id = chat_participants.conversation_id) AND (c.created_by = auth.uid()))))));
create policy chat_part_select on public.chat_participants as PERMISSIVE for SELECT to authenticated using (is_chat_member(conversation_id));
create policy chat_part_update_self on public.chat_participants as PERMISSIVE for UPDATE to authenticated using ((profile_id = auth.uid())) with check ((profile_id = auth.uid()));
create policy claim_analyses_delete on public.claim_analyses as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy claim_analyses_insert on public.claim_analyses as PERMISSIVE for INSERT to public with check ((staff_id = auth.uid()));
create policy claim_analyses_select on public.claim_analyses as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy claim_fax_sub_delete on public.claim_fax_submissions as PERMISSIVE for DELETE to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy claim_fax_sub_insert_own on public.claim_fax_submissions as PERMISSIVE for INSERT to authenticated with check ((staff_id = auth.uid()));
create policy claim_fax_sub_select on public.claim_fax_submissions as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy claim_fax_tgt_insert_own on public.claim_fax_targets as PERMISSIVE for INSERT to authenticated with check ((EXISTS ( SELECT 1
   FROM claim_fax_submissions s
  WHERE ((s.id = claim_fax_targets.submission_id) AND (s.staff_id = auth.uid())))));
create policy claim_fax_tgt_select on public.claim_fax_targets as PERMISSIVE for SELECT to authenticated using ((EXISTS ( SELECT 1
   FROM claim_fax_submissions s
  WHERE ((s.id = claim_fax_targets.submission_id) AND ((s.staff_id = auth.uid()) OR is_owner_or_admin())))));
create policy claim_finder_reviews_delete on public.claim_finder_reviews as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy claim_finder_reviews_insert on public.claim_finder_reviews as PERMISSIVE for INSERT to authenticated with check (((staff_id = auth.uid()) AND claim_finder_run_accessible(run_id)));
create policy claim_finder_reviews_select on public.claim_finder_reviews as PERMISSIVE for SELECT to authenticated using (((is_owner_or_admin() OR (staff_id = auth.uid())) AND claim_finder_run_accessible(run_id)));
create policy claim_finder_runs_delete on public.claim_finder_runs as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy claim_finder_runs_insert on public.claim_finder_runs as PERMISSIVE for INSERT to authenticated with check (((staff_id = auth.uid()) AND claim_finder_run_valid(is_demo, customer_id, health_record_request_id)));
create policy claim_finder_runs_select on public.claim_finder_runs as PERMISSIVE for SELECT to authenticated using (((is_owner_or_admin() OR (staff_id = auth.uid())) AND claim_finder_run_valid(is_demo, customer_id, health_record_request_id)));
create policy claim_finder_runs_update on public.claim_finder_runs as PERMISSIVE for UPDATE to authenticated using (((is_owner_or_admin() OR (staff_id = auth.uid())) AND claim_finder_run_valid(is_demo, customer_id, health_record_request_id))) with check (((is_owner_or_admin() OR (staff_id = auth.uid())) AND claim_finder_run_valid(is_demo, customer_id, health_record_request_id)));
create policy coaching_owner_admin on public.coaching_notes as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy commission_rates_delete on public.commission_rates as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy commission_rates_insert on public.commission_rates as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy commission_rates_select on public.commission_rates as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy commission_rates_update on public.commission_rates as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy company_contacts_delete_staff on public.company_contacts as PERMISSIVE for DELETE to public using (is_owner_or_admin());
create policy company_contacts_insert_staff on public.company_contacts as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR is_backoffice()));
create policy company_contacts_select on public.company_contacts as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy company_contacts_update_staff on public.company_contacts as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR is_backoffice())) with check ((is_owner_or_admin() OR is_backoffice()));
create policy company_scripts_delete on public.company_scripts as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy company_scripts_insert on public.company_scripts as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy company_scripts_select on public.company_scripts as PERMISSIVE for SELECT to authenticated using (true);
create policy company_scripts_update on public.company_scripts as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy consultations_backoffice_read on public.consultations as PERMISSIVE for SELECT to public using (is_backoffice());
create policy consultations_delete_own on public.consultations as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy consultations_insert on public.consultations as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy consultations_modify_own on public.consultations as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy consultations_select on public.consultations as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid()) OR (is_team_leader() AND (EXISTS ( SELECT 1
   FROM customers c
  WHERE ((c.id = consultations.customer_id) AND (c.team_id = current_user_team_id())))))));
create policy contact_logs_delete on public.contact_logs as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy contact_logs_insert on public.contact_logs as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy contact_logs_select on public.contact_logs as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy contact_logs_update on public.contact_logs as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (fc_id = auth.uid()))) with check ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy content_items_owner_all on public.content_items as PERMISSIVE for ALL to authenticated using (((owner_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = 'owner'::text)))))) with check (((owner_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = 'owner'::text))))));
create policy coverage_analyses_delete on public.coverage_analyses as PERMISSIVE for DELETE to public using (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy coverage_analyses_insert on public.coverage_analyses as PERMISSIVE for INSERT to public with check (((owner_staff_id = auth.uid()) AND is_active_staff()));
create policy coverage_analyses_select on public.coverage_analyses as PERMISSIVE for SELECT to public using (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy coverage_analyses_update on public.coverage_analyses as PERMISSIVE for UPDATE to public using ((owner_staff_id = auth.uid())) with check ((owner_staff_id = auth.uid()));
create policy coverage_ba_delete on public.coverage_ba_analyses as PERMISSIVE for DELETE to public using (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy coverage_ba_insert on public.coverage_ba_analyses as PERMISSIVE for INSERT to public with check (((owner_staff_id = auth.uid()) AND is_active_staff()));
create policy coverage_ba_select on public.coverage_ba_analyses as PERMISSIVE for SELECT to public using (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy coverage_ba_update on public.coverage_ba_analyses as PERMISSIVE for UPDATE to public using ((owner_staff_id = auth.uid())) with check ((owner_staff_id = auth.uid()));
create policy cpol_select on public.customer_policies as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR is_backoffice() OR (EXISTS ( SELECT 1
   FROM customers c
  WHERE ((c.id = customer_policies.customer_id) AND (c.owner_staff_id = auth.uid()))))));
create policy cpol_write on public.customer_policies as PERMISSIVE for ALL to authenticated using ((is_owner_or_admin() OR is_backoffice())) with check ((is_owner_or_admin() OR is_backoffice()));
create policy cust_reg_backoffice_read on public.customer_registrations as PERMISSIVE for SELECT to public using (is_backoffice());
create policy cust_reg_backoffice_update on public.customer_registrations as PERMISSIVE for UPDATE to public using (is_backoffice()) with check (is_backoffice());
create policy cust_reg_insert on public.customer_registrations as PERMISSIVE for INSERT to public with check ((staff_id = auth.uid()));
create policy cust_reg_select on public.customer_registrations as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy cust_reg_update_admin on public.customer_registrations as PERMISSIVE for UPDATE to public using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy customers_backoffice_read on public.customers as PERMISSIVE for SELECT to public using (is_backoffice());
create policy customers_backoffice_update on public.customers as PERMISSIVE for UPDATE to public using (is_backoffice()) with check (is_backoffice());
create policy customers_delete_own on public.customers as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (owner_staff_id = auth.uid())));
create policy customers_insert on public.customers as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR (owner_staff_id = auth.uid())));
create policy customers_insert_admin_backoffice on public.customers as PERMISSIVE for INSERT to authenticated with check ((is_owner_or_admin() OR is_backoffice()));
create policy customers_modify_own on public.customers as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (owner_staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (owner_staff_id = auth.uid())));
create policy customers_select on public.customers as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (is_team_leader() AND (team_id = current_user_team_id())) OR (owner_staff_id = auth.uid())));
create policy dev_requests_delete on public.dev_requests as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy dev_requests_insert on public.dev_requests as PERMISSIVE for INSERT to authenticated with check ((is_owner_or_admin() AND (created_by = auth.uid())));
create policy dev_requests_select on public.dev_requests as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy dev_requests_update on public.dev_requests as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy display_overrides_select on public.display_overrides as PERMISSIVE for SELECT to authenticated using (true);
create policy display_overrides_write on public.display_overrides as PERMISSIVE for ALL to authenticated using ((is_owner_or_admin() OR is_backoffice())) with check ((is_owner_or_admin() OR is_backoffice()));
create policy exemption_alerts_select on public.exemption_alerts as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy fc_regions_admin_all on public.fc_regions as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy fc_regions_own_select on public.fc_regions as PERMISSIVE for SELECT to authenticated using ((fc_id = auth.uid()));
create policy health_record_requests_delete on public.health_record_requests as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy health_record_requests_insert on public.health_record_requests as PERMISSIVE for INSERT to authenticated with check ((staff_id = auth.uid()));
create policy health_record_requests_select on public.health_record_requests as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy health_record_requests_update on public.health_record_requests as PERMISSIVE for UPDATE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy insurance_analyses_delete on public.insurance_analyses as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy insurance_analyses_insert on public.insurance_analyses as PERMISSIVE for INSERT to public with check ((staff_id = auth.uid()));
create policy insurance_analyses_select on public.insurance_analyses as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy insurer_claim_forms_delete on public.insurer_claim_forms as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR is_backoffice()));
create policy insurer_claim_forms_insert on public.insurer_claim_forms as PERMISSIVE for INSERT to authenticated with check ((is_owner_or_admin() OR is_backoffice()));
create policy insurer_claim_forms_select on public.insurer_claim_forms as PERMISSIVE for SELECT to authenticated using (true);
create policy insurer_claim_forms_update on public.insurer_claim_forms as PERMISSIVE for UPDATE to authenticated using (is_active_staff()) with check (is_active_staff());
create policy insurer_fax_delete_admin on public.insurer_fax as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy insurer_fax_insert_admin on public.insurer_fax as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy insurer_fax_select on public.insurer_fax as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy insurer_fax_update_admin on public.insurer_fax as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy jikchul_reports_delete on public.jikchul_reports as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR ((staff_id = auth.uid()) AND (status = 'pending'::text))));
create policy jikchul_reports_insert on public.jikchul_reports as PERMISSIVE for INSERT to authenticated with check (((staff_id = auth.uid()) AND (status = 'pending'::text)));
create policy jikchul_reports_select on public.jikchul_reports as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy jikchul_reports_update on public.jikchul_reports as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy knowledge_posts_delete on public.knowledge_posts as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy knowledge_posts_insert on public.knowledge_posts as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy knowledge_posts_select on public.knowledge_posts as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy knowledge_posts_update on public.knowledge_posts as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy lead_db_types_select on public.lead_db_types as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy lead_db_types_write on public.lead_db_types as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy lead_purchases_select on public.lead_purchases as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR is_backoffice() OR (fc_id = auth.uid())));
create policy lead_purchases_write on public.lead_purchases as PERMISSIVE for ALL to authenticated using ((is_owner_or_admin() OR is_backoffice())) with check ((is_owner_or_admin() OR is_backoffice()));
create policy lead_transfers_select on public.lead_transfers as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR (from_fc_id = auth.uid()) OR (to_fc_id = auth.uid())));
create policy lead_vendors_select on public.lead_vendors as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy lead_vendors_write on public.lead_vendors as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy leads_delete on public.leads as PERMISSIVE for DELETE to public using (is_owner_or_admin());
create policy leads_insert on public.leads as PERMISSIVE for INSERT to public with check (is_owner_or_admin());
create policy leads_select on public.leads as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (assigned_fc_id = auth.uid())));
create policy leads_update on public.leads as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (assigned_fc_id = auth.uid()))) with check ((is_owner_or_admin() OR (assigned_fc_id = auth.uid())));
create policy mst_select on public.monthly_sales_targets as PERMISSIVE for SELECT to authenticated using ((auth.uid() IS NOT NULL));
create policy mst_write on public.monthly_sales_targets as PERMISSIVE for ALL to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy notices_admin_manage on public.notices as PERMISSIVE for ALL to public using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy notices_backoffice_manage on public.notices as PERMISSIVE for ALL to public using (is_backoffice()) with check (is_backoffice());
create policy notices_select on public.notices as PERMISSIVE for SELECT to public using (((auth.role() = 'authenticated'::text) AND ((cardinality(target_roles) = 0) OR (current_user_role() = ANY (target_roles)) OR is_owner_or_admin())));
create policy objection_practice_delete on public.objection_practice as PERMISSIVE for DELETE to public using ((staff_id = auth.uid()));
create policy objection_practice_insert on public.objection_practice as PERMISSIVE for INSERT to public with check (((staff_id = auth.uid()) AND is_active_staff()));
create policy objection_practice_select on public.objection_practice as PERMISSIVE for SELECT to public using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy objection_practice_update on public.objection_practice as PERMISSIVE for UPDATE to public using ((staff_id = auth.uid())) with check ((staff_id = auth.uid()));
create policy otp_codes_insert_self on public.otp_codes as PERMISSIVE for INSERT to authenticated with check (((staff_id = auth.uid()) AND is_active_staff()));
create policy otp_codes_read on public.otp_codes as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin() OR is_backoffice()));
create policy otp_codes_update on public.otp_codes as PERMISSIVE for UPDATE to authenticated using ((is_owner_or_admin() OR is_backoffice())) with check ((is_owner_or_admin() OR is_backoffice()));
create policy otp_devices_admin_read on public.otp_devices as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR is_backoffice()));
create policy otp_devices_self on public.otp_devices as PERMISSIVE for ALL to authenticated using ((staff_id = auth.uid())) with check ((staff_id = auth.uid()));
create policy reset_select_admin on public.password_reset_requests as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy reset_update_admin on public.password_reset_requests as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy perf_entries_select on public.performance_entries as PERMISSIVE for SELECT to public using (is_active_staff());
create policy perf_entries_write_own on public.performance_entries as PERMISSIVE for ALL to public using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy performance_entries_backoffice_read on public.performance_entries as PERMISSIVE for SELECT to public using (is_backoffice());
create policy performance_backoffice_read on public.performance_records as PERMISSIVE for SELECT to public using (is_backoffice());
create policy performance_select on public.performance_records as PERMISSIVE for SELECT to public using (is_active_staff());
create policy performance_write_admin on public.performance_records as PERMISSIVE for ALL to public using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy performance_write_backoffice_excel on public.performance_records as PERMISSIVE for ALL to authenticated using ((is_backoffice() AND (source = 'excel'::text))) with check ((is_backoffice() AND (source = 'excel'::text)));
create policy performance_write_self on public.performance_records as PERMISSIVE for ALL to public using (((staff_id = auth.uid()) AND (source = 'self'::text))) with check (((staff_id = auth.uid()) AND (source = 'self'::text)));
create policy plan_request_templates_delete on public.plan_request_templates as PERMISSIVE for DELETE to authenticated using ((fc_id = auth.uid()));
create policy plan_request_templates_insert on public.plan_request_templates as PERMISSIVE for INSERT to authenticated with check ((fc_id = auth.uid()));
create policy plan_request_templates_select on public.plan_request_templates as PERMISSIVE for SELECT to authenticated using ((fc_id = auth.uid()));
create policy plan_request_templates_update on public.plan_request_templates as PERMISSIVE for UPDATE to authenticated using ((fc_id = auth.uid())) with check ((fc_id = auth.uid()));
create policy plan_requests_delete on public.plan_requests as PERMISSIVE for DELETE to authenticated using (((fc_id = auth.uid()) OR is_owner_or_admin()));
create policy plan_requests_insert on public.plan_requests as PERMISSIVE for INSERT to authenticated with check ((fc_id = auth.uid()));
create policy plan_requests_select on public.plan_requests as PERMISSIVE for SELECT to authenticated using (((fc_id = auth.uid()) OR is_owner_or_admin()));
create policy plan_requests_update on public.plan_requests as PERMISSIVE for UPDATE to authenticated using (((fc_id = auth.uid()) OR is_owner_or_admin())) with check (((fc_id = auth.uid()) OR is_owner_or_admin()));
create policy exemptions_delete on public.policy_exemptions as PERMISSIVE for DELETE to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy exemptions_insert on public.policy_exemptions as PERMISSIVE for INSERT to authenticated with check (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy exemptions_select on public.policy_exemptions as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy exemptions_update on public.policy_exemptions as PERMISSIVE for UPDATE to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin())) with check (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy policy_terms_delete on public.policy_terms as PERMISSIVE for DELETE to public using (is_owner_or_admin());
create policy policy_terms_insert on public.policy_terms as PERMISSIVE for INSERT to public with check ((uploaded_by = auth.uid()));
create policy policy_terms_select on public.policy_terms as PERMISSIVE for SELECT to public using (is_active_staff());
create policy policy_terms_update on public.policy_terms as PERMISSIVE for UPDATE to authenticated using (((uploaded_by = auth.uid()) OR is_owner_or_admin())) with check (((uploaded_by = auth.uid()) OR is_owner_or_admin()));
create policy profiles_admin_manage on public.profiles as PERMISSIVE for ALL to public using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy profiles_backoffice_read on public.profiles as PERMISSIVE for SELECT to public using (is_backoffice());
create policy profiles_select on public.profiles as PERMISSIVE for SELECT to public using ((is_active_staff() OR (id = auth.uid())));
create policy profiles_update_self on public.profiles as PERMISSIVE for UPDATE to authenticated using ((id = auth.uid())) with check ((id = auth.uid()));
create policy push_sub_own_delete on public.push_subscriptions as PERMISSIVE for DELETE to authenticated using ((user_id = auth.uid()));
create policy push_sub_own_insert on public.push_subscriptions as PERMISSIVE for INSERT to authenticated with check ((user_id = auth.uid()));
create policy push_sub_own_select on public.push_subscriptions as PERMISSIVE for SELECT to authenticated using ((user_id = auth.uid()));
create policy push_sub_own_update on public.push_subscriptions as PERMISSIVE for UPDATE to authenticated using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
create policy refact_select on public.referral_actions as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin() OR is_backoffice()));
create policy refact_write on public.referral_actions as PERMISSIVE for ALL to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin() OR is_backoffice())) with check (((staff_id = auth.uid()) OR is_owner_or_admin() OR is_backoffice()));
create policy referrals_delete on public.referrals as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy referrals_insert on public.referrals as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy referrals_select on public.referrals as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy referrals_update on public.referrals as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (fc_id = auth.uid()))) with check ((is_owner_or_admin() OR (fc_id = auth.uid())));
create policy salary_calcs_delete on public.salary_calculations as PERMISSIVE for DELETE to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy salary_calcs_insert on public.salary_calculations as PERMISSIVE for INSERT to authenticated with check ((staff_id = auth.uid()));
create policy salary_calcs_select on public.salary_calculations as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy sales_customer_rows_delete on public.sales_customer_rows as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy sales_customer_rows_insert on public.sales_customer_rows as PERMISSIVE for INSERT to authenticated with check ((staff_id = auth.uid()));
create policy sales_customer_rows_select on public.sales_customer_rows as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy sales_customer_rows_update on public.sales_customer_rows as PERMISSIVE for UPDATE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy sales_recruit_rows_delete on public.sales_recruit_rows as PERMISSIVE for DELETE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy sales_recruit_rows_insert on public.sales_recruit_rows as PERMISSIVE for INSERT to authenticated with check ((staff_id = auth.uid()));
create policy sales_recruit_rows_select on public.sales_recruit_rows as PERMISSIVE for SELECT to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy sales_recruit_rows_update on public.sales_recruit_rows as PERMISSIVE for UPDATE to authenticated using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy schedule_backoffice_read on public.schedule_events as PERMISSIVE for SELECT to public using (is_backoffice());
create policy schedule_delete_own on public.schedule_events as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy schedule_insert on public.schedule_events as PERMISSIVE for INSERT to public with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy schedule_modify_own on public.schedule_events as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy schedule_select on public.schedule_events as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy shared_files_delete on public.shared_files as PERMISSIVE for DELETE to public using (is_owner_or_admin());
create policy shared_files_insert on public.shared_files as PERMISSIVE for INSERT to public with check (((owner_id = auth.uid()) AND ((scope = 'personal'::text) OR ((scope = 'company'::text) AND (is_owner_or_admin() OR is_backoffice())))));
create policy shared_files_select on public.shared_files as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR ((deleted_at IS NULL) AND ((scope = 'company'::text) OR (owner_id = auth.uid())))));
create policy shared_files_update on public.shared_files as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR ((owner_id = auth.uid()) AND (deleted_at IS NULL)))) with check ((is_owner_or_admin() OR (owner_id = auth.uid())));
create policy shared_sched_delete on public.shared_schedules as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy shared_sched_insert on public.shared_schedules as PERMISSIVE for INSERT to public with check (((staff_id = auth.uid()) AND is_owner_or_admin()));
create policy shared_sched_select on public.shared_schedules as PERMISSIVE for SELECT to public using (is_owner_or_admin());
create policy shared_sched_update on public.shared_schedules as PERMISSIVE for UPDATE to public using ((is_owner_or_admin() OR (staff_id = auth.uid()))) with check ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy shared_schedules_backoffice_read on public.shared_schedules as PERMISSIVE for SELECT to public using (is_backoffice());
create policy sj_marketing_commands_admin_insert on public.sj_marketing_commands as PERMISSIVE for INSERT to authenticated with check ((is_owner_or_admin() AND (status = 'queued'::text) AND (job_id IS NULL) AND (result IS NULL) AND (cost IS NULL) AND (created_by = auth.uid())));
create policy sj_marketing_commands_admin_read on public.sj_marketing_commands as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy sj_marketing_companies_admin_read on public.sj_marketing_companies as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy sj_marketing_docs_admin_read on public.sj_marketing_docs as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy sj_marketing_status_admin_read on public.sj_marketing_status as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy sfb_backoffice_read on public.staff_family_birthdays as PERMISSIVE for SELECT to public using (is_backoffice());
create policy sfb_delete on public.staff_family_birthdays as PERMISSIVE for DELETE to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy sfb_insert on public.staff_family_birthdays as PERMISSIVE for INSERT to authenticated with check (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy sfb_select on public.staff_family_birthdays as PERMISSIVE for SELECT to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy sfb_update on public.staff_family_birthdays as PERMISSIVE for UPDATE to authenticated using (((staff_id = auth.uid()) OR is_owner_or_admin())) with check (((staff_id = auth.uid()) OR is_owner_or_admin()));
create policy sla_backoffice_insert on public.staff_login_accounts as PERMISSIVE for INSERT to public with check ((is_backoffice() AND (COALESCE(role, 'fc'::text) <> ALL (ARRAY['owner'::text, 'admin'::text, 'back-office'::text]))));
create policy sla_backoffice_read on public.staff_login_accounts as PERMISSIVE for SELECT to public using (is_backoffice());
create policy sla_backoffice_update on public.staff_login_accounts as PERMISSIVE for UPDATE to public using ((is_backoffice() AND (COALESCE(role, 'fc'::text) <> ALL (ARRAY['owner'::text, 'admin'::text])))) with check ((is_backoffice() AND (COALESCE(role, 'fc'::text) <> ALL (ARRAY['owner'::text, 'admin'::text, 'back-office'::text]))));
create policy staff_login_insert_admin on public.staff_login_accounts as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy staff_login_select_admin on public.staff_login_accounts as PERMISSIVE for SELECT to authenticated using (is_owner_or_admin());
create policy staff_login_select_team on public.staff_login_accounts as PERMISSIVE for SELECT to authenticated using ((is_team_leader() AND (team_id = current_user_team_id())));
create policy staff_login_update_admin on public.staff_login_accounts as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy staff_memos_own_delete on public.staff_memos as PERMISSIVE for DELETE to authenticated using ((staff_id = auth.uid()));
create policy staff_memos_own_insert on public.staff_memos as PERMISSIVE for INSERT to authenticated with check ((staff_id = auth.uid()));
create policy staff_memos_own_select on public.staff_memos as PERMISSIVE for SELECT to authenticated using ((staff_id = auth.uid()));
create policy staff_memos_own_update on public.staff_memos as PERMISSIVE for UPDATE to authenticated using ((staff_id = auth.uid())) with check ((staff_id = auth.uid()));
create policy teams_admin_manage on public.teams as PERMISSIVE for ALL to public using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy teams_select on public.teams as PERMISSIVE for SELECT to public using ((auth.role() = 'authenticated'::text));
create policy training_materials_delete on public.training_materials as PERMISSIVE for DELETE to authenticated using (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy training_materials_insert on public.training_materials as PERMISSIVE for INSERT to authenticated with check (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy training_materials_modify on public.training_materials as PERMISSIVE for UPDATE to authenticated using (((owner_staff_id = auth.uid()) OR is_owner_or_admin())) with check (((owner_staff_id = auth.uid()) OR is_owner_or_admin()));
create policy training_materials_select on public.training_materials as PERMISSIVE for SELECT to authenticated using (true);
create policy underwriting_analyses_delete on public.underwriting_analyses as PERMISSIVE for DELETE to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy underwriting_analyses_insert on public.underwriting_analyses as PERMISSIVE for INSERT to public with check ((staff_id = auth.uid()));
create policy underwriting_analyses_select on public.underwriting_analyses as PERMISSIVE for SELECT to public using ((is_owner_or_admin() OR (staff_id = auth.uid())));
create policy uw_diseases_delete on public.underwriting_diseases as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy uw_diseases_insert on public.underwriting_diseases as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy uw_diseases_select on public.underwriting_diseases as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy uw_diseases_update on public.underwriting_diseases as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy uw_exceptions_delete on public.underwriting_exceptions as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy uw_exceptions_insert on public.underwriting_exceptions as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy uw_exceptions_select on public.underwriting_exceptions as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy uw_exceptions_update on public.underwriting_exceptions as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy uw_rules_delete on public.underwriting_rules as PERMISSIVE for DELETE to authenticated using (is_owner_or_admin());
create policy uw_rules_insert on public.underwriting_rules as PERMISSIVE for INSERT to authenticated with check (is_owner_or_admin());
create policy uw_rules_select on public.underwriting_rules as PERMISSIVE for SELECT to authenticated using (is_active_staff());
create policy uw_rules_update on public.underwriting_rules as PERMISSIVE for UPDATE to authenticated using (is_owner_or_admin()) with check (is_owner_or_admin());
create policy attendance_photo_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'attendance-photos'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy attendance_photo_select_admin on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'attendance-photos'::text) AND is_owner_or_admin()));
create policy attendance_photo_select_own on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'attendance-photos'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy attendance_photo_select_team on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'attendance-photos'::text) AND is_team_leader() AND (EXISTS ( SELECT 1
   FROM profiles p
  WHERE (((p.id)::text = (storage.foldername(p.name))[1]) AND (p.team_id = current_user_team_id()))))));
create policy board_media_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'board-media'::text) AND ((name ~~ ((auth.uid())::text || '/%'::text)) OR is_owner_or_admin())));
create policy board_media_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'board-media'::text) AND (name ~~ ((auth.uid())::text || '/%'::text))));
create policy board_media_select on storage.objects as PERMISSIVE for SELECT to authenticated using ((bucket_id = 'board-media'::text));
create policy claim_fax_delete_own on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'claim-fax'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_owner_or_admin())));
create policy claim_fax_read_own on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'claim-fax'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_owner_or_admin())));
create policy claim_fax_write_own on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'claim-fax'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy claim_forms_read on storage.objects as PERMISSIVE for SELECT to authenticated using ((bucket_id = 'claim-forms'::text));
create policy claim_forms_write on storage.objects as PERMISSIVE for ALL to authenticated using (((bucket_id = 'claim-forms'::text) AND (is_owner_or_admin() OR is_backoffice()))) with check (((bucket_id = 'claim-forms'::text) AND (is_owner_or_admin() OR is_backoffice())));
create policy cpol_storage_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'customer-policies'::text) AND (is_owner_or_admin() OR is_backoffice())));
create policy cpol_storage_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'customer-policies'::text) AND (is_owner_or_admin() OR is_backoffice())));
create policy cpol_storage_select on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'customer-policies'::text) AND (is_owner_or_admin() OR is_backoffice() OR (EXISTS ( SELECT 1
   FROM (customer_policies cp
     JOIN customers c ON ((c.id = cp.customer_id)))
  WHERE ((cp.file_path = c.name) AND (c.owner_staff_id = auth.uid())))))));
create policy customer_files_backoffice_read on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'customer-files'::text) AND is_backoffice()));
create policy customer_files_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'customer-files'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_owner_or_admin())));
create policy customer_files_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'customer-files'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy customer_files_read on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'customer-files'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_owner_or_admin())));
create policy customer_files_update on storage.objects as PERMISSIVE for UPDATE to authenticated using (((bucket_id = 'customer-files'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_owner_or_admin()))) with check (((bucket_id = 'customer-files'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR is_owner_or_admin())));
create policy knowledge_obj_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'knowledge-files'::text) AND is_owner_or_admin()));
create policy knowledge_obj_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'knowledge-files'::text) AND is_owner_or_admin()));
create policy knowledge_obj_select on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'knowledge-files'::text) AND is_active_staff()));
create policy policy_terms_storage_delete on storage.objects as PERMISSIVE for DELETE to public using (((bucket_id = 'policy-terms'::text) AND is_owner_or_admin()));
create policy policy_terms_storage_read on storage.objects as PERMISSIVE for SELECT to public using (((bucket_id = 'policy-terms'::text) AND (auth.uid() IS NOT NULL)));
create policy policy_terms_storage_write on storage.objects as PERMISSIVE for INSERT to public with check (((bucket_id = 'policy-terms'::text) AND (auth.uid() IS NOT NULL)));
create policy shared_files_obj_delete_admin on storage.objects as PERMISSIVE for DELETE to public using (((bucket_id = 'shared-files'::text) AND is_owner_or_admin()));
create policy shared_files_obj_delete_company on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'shared-files'::text) AND ((storage.foldername(name))[1] = 'company'::text) AND is_owner_or_admin()));
create policy shared_files_obj_insert_company on storage.objects as PERMISSIVE for INSERT to public with check (((bucket_id = 'shared-files'::text) AND ((storage.foldername(name))[1] = 'company'::text) AND (is_owner_or_admin() OR is_backoffice())));
create policy shared_files_obj_insert_personal on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'shared-files'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy shared_files_obj_select_admin on storage.objects as PERMISSIVE for SELECT to public using (((bucket_id = 'shared-files'::text) AND is_owner_or_admin()));
create policy shared_files_obj_select_company on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'shared-files'::text) AND ((storage.foldername(name))[1] = 'company'::text)));
create policy shared_files_obj_select_personal on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'shared-files'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy training_videos_rw on storage.objects as PERMISSIVE for ALL to authenticated using ((bucket_id = 'training-videos'::text)) with check ((bucket_id = 'training-videos'::text));

-- ===== grants =====
revoke all on table public.alimtalk_logs from anon, authenticated;
revoke all on table public.announcement_reads from anon, authenticated;
revoke all on table public.announcements from anon, authenticated;
revoke all on table public.app_settings from anon, authenticated;
revoke all on table public.app_shared_logins from anon, authenticated;
revoke all on table public.attendance_pauses from anon, authenticated;
revoke all on table public.attendance_records from anon, authenticated;
revoke all on table public.birthday_alerts from anon, authenticated;
revoke all on table public.board_comments from anon, authenticated;
revoke all on table public.board_meeting_reports from anon, authenticated;
revoke all on table public.board_posts from anon, authenticated;
revoke all on table public.chat_conversations from anon, authenticated;
revoke all on table public.chat_messages from anon, authenticated;
revoke all on table public.chat_participants from anon, authenticated;
revoke all on table public.claim_analyses from anon, authenticated;
revoke all on table public.claim_fax_submissions from anon, authenticated;
revoke all on table public.claim_fax_targets from anon, authenticated;
revoke all on table public.claim_finder_reviews from anon, authenticated;
revoke all on table public.claim_finder_runs from anon, authenticated;
revoke all on table public.coaching_notes from anon, authenticated;
revoke all on table public.commission_rates from anon, authenticated;
revoke all on table public.company_contacts from anon, authenticated;
revoke all on table public.company_scripts from anon, authenticated;
revoke all on table public.consultations from anon, authenticated;
revoke all on table public.contact_logs from anon, authenticated;
revoke all on table public.content_items from anon, authenticated;
revoke all on table public.coverage_analyses from anon, authenticated;
revoke all on table public.coverage_ba_analyses from anon, authenticated;
revoke all on table public.customer_policies from anon, authenticated;
revoke all on table public.customer_registrations from anon, authenticated;
revoke all on table public.customers from anon, authenticated;
revoke all on table public.dev_requests from anon, authenticated;
revoke all on table public.display_overrides from anon, authenticated;
revoke all on table public.exemption_alerts from anon, authenticated;
revoke all on table public.fc_regions from anon, authenticated;
revoke all on table public.health_record_requests from anon, authenticated;
revoke all on table public.insurance_analyses from anon, authenticated;
revoke all on table public.insurer_claim_forms from anon, authenticated;
revoke all on table public.insurer_fax from anon, authenticated;
revoke all on table public.jikchul_reports from anon, authenticated;
revoke all on table public.knowledge_posts from anon, authenticated;
revoke all on table public.lead_db_types from anon, authenticated;
revoke all on table public.lead_purchases from anon, authenticated;
revoke all on table public.lead_transfers from anon, authenticated;
revoke all on table public.lead_vendors from anon, authenticated;
revoke all on table public.leads from anon, authenticated;
revoke all on table public.monthly_sales_targets from anon, authenticated;
revoke all on table public.notices from anon, authenticated;
revoke all on table public.objection_practice from anon, authenticated;
revoke all on table public.otp_codes from anon, authenticated;
revoke all on table public.otp_devices from anon, authenticated;
revoke all on table public.password_reset_requests from anon, authenticated;
revoke all on table public.performance_entries from anon, authenticated;
revoke all on table public.performance_records from anon, authenticated;
revoke all on table public.plan_request_templates from anon, authenticated;
revoke all on table public.plan_requests from anon, authenticated;
revoke all on table public.policy_exemptions from anon, authenticated;
revoke all on table public.policy_terms from anon, authenticated;
revoke all on table public.profiles from anon, authenticated;
revoke all on table public.push_subscriptions from anon, authenticated;
revoke all on table public.referral_actions from anon, authenticated;
revoke all on table public.referrals from anon, authenticated;
revoke all on table public.salary_calculations from anon, authenticated;
revoke all on table public.sales_customer_rows from anon, authenticated;
revoke all on table public.sales_recruit_rows from anon, authenticated;
revoke all on table public.schedule_events from anon, authenticated;
revoke all on table public.shared_files from anon, authenticated;
revoke all on table public.shared_schedules from anon, authenticated;
revoke all on table public.sj_marketing_commands from anon, authenticated;
revoke all on table public.sj_marketing_companies from anon, authenticated;
revoke all on table public.sj_marketing_docs from anon, authenticated;
revoke all on table public.sj_marketing_status from anon, authenticated;
revoke all on table public.staff_family_birthdays from anon, authenticated;
revoke all on table public.staff_invite_codes from anon, authenticated;
revoke all on table public.staff_login_accounts from anon, authenticated;
revoke all on table public.staff_memos from anon, authenticated;
revoke all on table public.teams from anon, authenticated;
revoke all on table public.training_materials from anon, authenticated;
revoke all on table public.underwriting_analyses from anon, authenticated;
revoke all on table public.underwriting_diseases from anon, authenticated;
revoke all on table public.underwriting_exceptions from anon, authenticated;
revoke all on table public.underwriting_rules from anon, authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.alimtalk_logs to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.alimtalk_logs to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.announcement_reads to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.announcement_reads to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.announcements to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.announcements to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.app_settings to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.app_settings to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.app_shared_logins to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.app_shared_logins to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.attendance_pauses to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.attendance_pauses to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.attendance_records to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.attendance_records to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.birthday_alerts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.birthday_alerts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.board_comments to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.board_comments to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.board_meeting_reports to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.board_meeting_reports to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.board_posts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.board_posts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.chat_conversations to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.chat_conversations to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.chat_messages to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.chat_messages to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.chat_participants to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.chat_participants to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_analyses to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_analyses to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_fax_submissions to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_fax_submissions to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_fax_targets to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_fax_targets to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_finder_reviews to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_finder_reviews to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_finder_runs to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.claim_finder_runs to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.coaching_notes to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.coaching_notes to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.commission_rates to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.commission_rates to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.company_contacts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.company_contacts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.company_scripts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.company_scripts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.consultations to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.consultations to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.contact_logs to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.contact_logs to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.content_items to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.content_items to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.coverage_analyses to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.coverage_analyses to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.coverage_ba_analyses to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.coverage_ba_analyses to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.customer_policies to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.customer_policies to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.customer_registrations to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.customer_registrations to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.customers to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.customers to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.dev_requests to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.dev_requests to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.display_overrides to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.display_overrides to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.exemption_alerts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.exemption_alerts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.fc_regions to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.fc_regions to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.health_record_requests to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.health_record_requests to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.insurance_analyses to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.insurance_analyses to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.insurer_claim_forms to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.insurer_claim_forms to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.insurer_fax to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.insurer_fax to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.jikchul_reports to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.jikchul_reports to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.knowledge_posts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.knowledge_posts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_db_types to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_db_types to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_purchases to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_purchases to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_transfers to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_transfers to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_vendors to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.lead_vendors to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.leads to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.leads to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.monthly_sales_targets to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.monthly_sales_targets to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.notices to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.notices to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.objection_practice to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.objection_practice to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.otp_codes to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.otp_codes to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.otp_devices to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.otp_devices to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.password_reset_requests to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.password_reset_requests to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.performance_entries to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.performance_entries to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.performance_records to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.performance_records to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.plan_request_templates to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.plan_request_templates to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.plan_requests to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.plan_requests to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.policy_exemptions to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.policy_exemptions to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.policy_terms to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.policy_terms to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.profiles to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.profiles to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.push_subscriptions to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.push_subscriptions to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.referral_actions to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.referral_actions to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.referrals to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.referrals to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.salary_calculations to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.salary_calculations to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.sales_customer_rows to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.sales_customer_rows to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.sales_recruit_rows to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.sales_recruit_rows to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.schedule_events to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.schedule_events to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.shared_files to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.shared_files to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.shared_schedules to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.shared_schedules to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.staff_family_birthdays to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.staff_family_birthdays to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.staff_login_accounts to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.staff_login_accounts to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.staff_memos to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.staff_memos to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.teams to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.teams to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.training_materials to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.training_materials to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_analyses to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_analyses to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_diseases to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_diseases to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_exceptions to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_exceptions to authenticated;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_rules to anon;
grant DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.underwriting_rules to authenticated;
grant INSERT, SELECT on table public.sj_marketing_commands to authenticated;
grant SELECT on table public.sj_marketing_companies to authenticated;
grant SELECT on table public.sj_marketing_docs to authenticated;
grant SELECT on table public.sj_marketing_status to authenticated;

-- ===== fngrants =====
revoke all on function board_meeting_snapshot() from public, anon, authenticated;
revoke all on function check_cron_secret(text) from public, anon, authenticated;
revoke all on function claim_fax_usage(date) from public, anon, authenticated;
revoke all on function claim_finder_run_accessible(uuid) from public, anon, authenticated;
revoke all on function claim_finder_run_link_ok(uuid,uuid) from public, anon, authenticated;
revoke all on function claim_finder_run_valid(boolean,uuid,uuid) from public, anon, authenticated;
revoke all on function claim_finder_runs_guard() from public, anon, authenticated;
revoke all on function claim_push_subscription(text,text,text,text) from public, anon, authenticated;
revoke all on function company_contacts_touch() from public, anon, authenticated;
revoke all on function current_user_role() from public, anon, authenticated;
revoke all on function current_user_team_id() from public, anon, authenticated;
revoke all on function ensure_sales_month(text) from public, anon, authenticated;
revoke all on function expire_stale_health_requests() from public, anon, authenticated;
revoke all on function get_health_record_claim_states(uuid) from public, anon, authenticated;
revoke all on function handle_new_user() from public, anon, authenticated;
revoke all on function health_record_autolink_customer() from public, anon, authenticated;
revoke all on function health_record_requests_touch() from public, anon, authenticated;
revoke all on function insurer_fax_touch() from public, anon, authenticated;
revoke all on function is_active_staff() from public, anon, authenticated;
revoke all on function is_backoffice() from public, anon, authenticated;
revoke all on function is_chat_member(uuid) from public, anon, authenticated;
revoke all on function is_fc() from public, anon, authenticated;
revoke all on function is_owner_or_admin() from public, anon, authenticated;
revoke all on function is_team_leader() from public, anon, authenticated;
revoke all on function notify_push_registration() from public, anon, authenticated;
revoke all on function phone_login_gate(text) from public, anon, authenticated;
revoke all on function policy_exemptions_touch() from public, anon, authenticated;
revoke all on function profiles_guard_privileged() from public, anon, authenticated;
revoke all on function replace_company_contacts(jsonb) from public, anon, authenticated;
revoke all on function request_shared_file_delete(uuid,boolean) from public, anon, authenticated;
revoke all on function run_birthday_alerts() from public, anon, authenticated;
revoke all on function run_exemption_alerts() from public, anon, authenticated;
revoke all on function sales_rows_touch() from public, anon, authenticated;
revoke all on function set_health_record_claim_states(uuid,text[],text) from public, anon, authenticated;
revoke all on function set_policy_coverages(uuid,jsonb) from public, anon, authenticated;
revoke all on function staff_family_birthdays_touch() from public, anon, authenticated;
revoke all on function sync_profile_status_from_login() from public, anon, authenticated;
revoke all on function transfer_leads(uuid[],uuid,text) from public, anon, authenticated;
grant execute on function claim_fax_usage(date) to authenticated;
grant execute on function claim_finder_run_accessible(uuid) to authenticated;
grant execute on function claim_finder_run_link_ok(uuid,uuid) to authenticated;
grant execute on function claim_finder_run_valid(boolean,uuid,uuid) to authenticated;
grant execute on function claim_finder_runs_guard() to authenticated;
grant execute on function claim_finder_runs_guard() to public;
grant execute on function claim_finder_runs_guard() to anon;
grant execute on function claim_push_subscription(text,text,text,text) to authenticated;
grant execute on function company_contacts_touch() to authenticated;
grant execute on function company_contacts_touch() to public;
grant execute on function company_contacts_touch() to anon;
grant execute on function current_user_role() to authenticated;
grant execute on function current_user_team_id() to authenticated;
grant execute on function ensure_sales_month(text) to anon;
grant execute on function ensure_sales_month(text) to public;
grant execute on function ensure_sales_month(text) to authenticated;
grant execute on function get_health_record_claim_states(uuid) to authenticated;
grant execute on function health_record_requests_touch() to public;
grant execute on function health_record_requests_touch() to authenticated;
grant execute on function health_record_requests_touch() to anon;
grant execute on function insurer_fax_touch() to public;
grant execute on function insurer_fax_touch() to authenticated;
grant execute on function insurer_fax_touch() to anon;
grant execute on function is_active_staff() to authenticated;
grant execute on function is_backoffice() to authenticated;
grant execute on function is_chat_member(uuid) to authenticated;
grant execute on function is_fc() to authenticated;
grant execute on function is_owner_or_admin() to authenticated;
grant execute on function is_team_leader() to authenticated;
grant execute on function phone_login_gate(text) to anon;
grant execute on function phone_login_gate(text) to authenticated;
grant execute on function policy_exemptions_touch() to authenticated;
grant execute on function policy_exemptions_touch() to anon;
grant execute on function policy_exemptions_touch() to public;
grant execute on function replace_company_contacts(jsonb) to authenticated;
grant execute on function request_shared_file_delete(uuid,boolean) to authenticated;
grant execute on function sales_rows_touch() to public;
grant execute on function sales_rows_touch() to authenticated;
grant execute on function sales_rows_touch() to anon;
grant execute on function set_health_record_claim_states(uuid,text[],text) to authenticated;
grant execute on function set_policy_coverages(uuid,jsonb) to authenticated;
grant execute on function staff_family_birthdays_touch() to authenticated;
grant execute on function staff_family_birthdays_touch() to public;
grant execute on function staff_family_birthdays_touch() to anon;
grant execute on function transfer_leads(uuid[],uuid,text) to authenticated;

-- ===== storage =====
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('attendance-photos', 'attendance-photos', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('board-media', 'board-media', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('claim-fax', 'claim-fax', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('claim-forms', 'claim-forms', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('customer-files', 'customer-files', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('customer-policies', 'customer-policies', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('knowledge-files', 'knowledge-files', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('policy-terms', 'policy-terms', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('shared-files', 'shared-files', 'f', null, null) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('training-videos', 'training-videos', 'f', null, null) on conflict (id) do nothing;

-- ===== realtime =====
alter publication supabase_realtime add table public.announcements;
alter publication supabase_realtime add table public.attendance_records;
alter publication supabase_realtime add table public.birthday_alerts;
alter publication supabase_realtime add table public.chat_conversations;
alter publication supabase_realtime add table public.chat_messages;
alter publication supabase_realtime add table public.claim_fax_targets;
alter publication supabase_realtime add table public.company_contacts;
alter publication supabase_realtime add table public.consultations;
alter publication supabase_realtime add table public.customer_registrations;
alter publication supabase_realtime add table public.customers;
alter publication supabase_realtime add table public.exemption_alerts;
alter publication supabase_realtime add table public.lead_db_types;
alter publication supabase_realtime add table public.lead_purchases;
alter publication supabase_realtime add table public.lead_transfers;
alter publication supabase_realtime add table public.leads;
alter publication supabase_realtime add table public.notices;
alter publication supabase_realtime add table public.otp_codes;
alter publication supabase_realtime add table public.performance_entries;
alter publication supabase_realtime add table public.performance_records;
alter publication supabase_realtime add table public.profiles;
alter publication supabase_realtime add table public.sales_customer_rows;
alter publication supabase_realtime add table public.sales_recruit_rows;
alter publication supabase_realtime add table public.schedule_events;
alter publication supabase_realtime add table public.shared_schedules;
alter publication supabase_realtime add table public.sj_marketing_commands;
alter publication supabase_realtime add table public.sj_marketing_companies;
alter publication supabase_realtime add table public.sj_marketing_status;
alter publication supabase_realtime add table public.teams;
alter publication supabase_realtime add table public.underwriting_diseases;
alter publication supabase_realtime add table public.underwriting_rules;
alter table public.announcements replica identity full;
alter table public.attendance_records replica identity full;
alter table public.consultations replica identity full;
alter table public.customer_registrations replica identity full;
alter table public.customers replica identity full;
alter table public.notices replica identity full;
alter table public.performance_entries replica identity full;
alter table public.performance_records replica identity full;
alter table public.profiles replica identity full;
alter table public.schedule_events replica identity full;
alter table public.teams replica identity full;
