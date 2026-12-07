-- 보안 진단(advisor) 조치: 트리거 전용 함수를 API로 직접 호출하지 못하게 (트리거 동작에는 영향 없음)
revoke execute on function public.health_record_autolink_customer() from public, anon, authenticated;
revoke execute on function public.notify_push_registration() from public, anon, authenticated;
revoke execute on function public.sync_profile_status_from_login() from public, anon, authenticated;
