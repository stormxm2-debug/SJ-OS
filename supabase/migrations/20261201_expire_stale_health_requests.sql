-- 고객이 간편인증을 승인하지 않고 끝난 건강기록 요청을 자동 정리한다.
--  - awaiting_auth: 간편인증 요청 후 30분 지나도 미승인 (CODEF 인증 세션은 몇 분이면 끊김)
--  - awaiting_customer: 고객 입력 링크(30분 유효)가 만료되고 5분 지남
-- 상태를 'expired'로 바꾸고 인증 세션 정보(two_way)는 지운다. 10분마다 실행.
create or replace function public.expire_stale_health_requests() returns int
language plpgsql security definer set search_path = public as $$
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
end $$;
revoke all on function public.expire_stale_health_requests() from public, anon, authenticated;

select cron.unschedule('expire-stale-health-requests') where exists (select 1 from cron.job where jobname = 'expire-stale-health-requests');
select cron.schedule('expire-stale-health-requests', '*/10 * * * *', $$ select public.expire_stale_health_requests(); $$);
