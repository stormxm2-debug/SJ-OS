-- 소개/갱신 임박 FC 푸시 다이제스트 — 매일 08:00(KST) referral-digest 엣지함수 호출.
-- x-cron-secret 은 Vault 'board_cron_secret' 를 재사용(하드코딩 금지). anon 키는 공개값.
select cron.schedule('sj-referral-digest', '0 23 * * *', $$
  select net.http_post(
    url := 'https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/referral-digest',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imttam5sdXViamd5eGtwcHh4amVsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMxNzQ1MjMsImV4cCI6MjA5ODc1MDUyM30.7bCGFTRIx-GwZg7h4V015O1QZnKGKXumeFgqEcvbHPw',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name='board_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
