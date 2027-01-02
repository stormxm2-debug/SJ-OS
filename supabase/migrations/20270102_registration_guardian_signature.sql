-- 만 14세 미만 고객의 고객등록 동의서 — 법정대리인(부모) 서명.
--  - 보험사 동의서의 본인 칸에 '법정대리인란에 서명'이 인쇄되어 나오므로, 부모 서명은 본인 서명과 섞지 않고 따로 둔다.
--  - 부모 서명만 받으면 본인 서명(signature_png)은 비어 있다. 예전 앱·워커는 빈 서명을 쓰지 못하고 멈춘다(잘못된 칸에 찍히지 않는다).
--  - 팩스 접수·완료·반려 때 지우는 기존 트리거가 행 전체를 지우므로 부모 서명도 함께 지워진다.
--  - 적용 순서: 앱 배포보다 먼저.

alter table public.registration_pre_consents
  add column if not exists guardian_name text,
  add column if not exists guardian_relation text,
  add column if not exists guardian_signature_png text;

alter table public.registration_pre_consents alter column signature_png drop not null;

alter table public.registration_pre_consents drop constraint if exists registration_pre_consents_guardian_check;
alter table public.registration_pre_consents add constraint registration_pre_consents_guardian_check check (
  case when guardian_name is null and guardian_relation is null and guardian_signature_png is null
    then signature_png is not null
    else coalesce(
      char_length(btrim(guardian_name)) between 1 and 50
      and guardian_relation in ('부', '모', '후견인')
      and guardian_signature_png like 'data:image/png;base64,%'
      and char_length(guardian_signature_png) <= 400000, false)
  end
);

grant insert (guardian_name, guardian_relation, guardian_signature_png)
  on table public.registration_pre_consents to authenticated;

-- 본인 서명만 받아 둔 요청에 부모 서명을 더한다. 이미 있는 부모 서명은 바꾸지 못한다(다시 받기는 대표·총무만).
create or replace function public.registration_add_guardian_signature(
  p_registration_id uuid, p_name text, p_relation text, p_signature_png text, p_agreed_items smallint[]
) returns boolean
language plpgsql security definer set search_path to 'public'
as $$
begin
  update public.registration_pre_consents c
     set guardian_name = btrim(p_name), guardian_relation = p_relation, guardian_signature_png = p_signature_png,
         agreed_items = p_agreed_items,
         signed_at = now()
   where c.registration_id = p_registration_id
     and c.guardian_signature_png is null
     and exists (
       select 1 from public.customer_registrations r
       where r.id = c.registration_id
         and r.status = 'requested'
         and r.consent_faxed_at is null
         and (r.staff_id = auth.uid() or public.is_owner_or_admin() or public.is_backoffice())
     );
  return found;
end
$$;
revoke all on function public.registration_add_guardian_signature(uuid, text, text, text, smallint[]) from public, anon;
grant execute on function public.registration_add_guardian_signature(uuid, text, text, text, smallint[]) to authenticated;
