-- 약관 보관함: 등록한 사람 또는 대표·관리자가 요약을 갱신(구조화 재판독)할 수 있게.
drop policy if exists policy_terms_update on public.policy_terms;
create policy policy_terms_update on public.policy_terms
for update to authenticated
using (uploaded_by = auth.uid() or public.is_owner_or_admin())
with check (uploaded_by = auth.uid() or public.is_owner_or_admin());
