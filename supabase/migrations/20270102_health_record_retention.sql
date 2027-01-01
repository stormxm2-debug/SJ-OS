-- 진료 자료 30일 보관 뒤 정리 — 매일 낮 12시 30분쯤(KST) 두 가지를 돌린다.
-- 여러 번 적용해도 같은 이름의 예약을 덮어쓸 뿐이다.

-- 1) 조회 결과: 동의한 지 30일이 지나면 받은 내용과 본인확인 임시값을 비운다.
select cron.schedule('expire-health-records-30d', '23 3 * * *', $$
  update public.health_record_requests
     set result = null,
         two_way = null,
         status = case when status = 'completed' then 'expired' else status end
   where created_at < now() - interval '30 days'
     and (status = 'completed' or (status = 'failed' and (result is not null or two_way is not null)))
$$);

-- 2) 고객이 링크로 올린 파일: Storage API 로만 지울 수 있어 엣지 함수를 부른다.
-- x-cron-secret 은 Vault 'board_cron_secret' 를 재사용(하드코딩 금지). anon 키는 공개값.
select cron.schedule('sj-expire-customer-uploads', '33 3 * * *', $$
  select net.http_post(
    url := 'https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/expire-customer-uploads',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imttam5sdXViamd5eGtwcHh4amVsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMxNzQ1MjMsImV4cCI6MjA5ODc1MDUyM30.7bCGFTRIx-GwZg7h4V015O1QZnKGKXumeFgqEcvbHPw',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name='board_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
