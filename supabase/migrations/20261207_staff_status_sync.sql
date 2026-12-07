-- 직원 활동/비활동 연동 (2026-12-07 대표 지시)
-- 직원 관리에서 상태를 바꾸면 staff_login_accounts 만 바뀌고 profiles.status 는
-- 총무 권한으로 막혀(profiles_guard_privileged) 그대로 남던 문제 → DB 배정 등 다른 화면에 비활동 직원이 계속 뜸.
-- 로그인 계정 상태가 바뀌면 서버가 프로필 상태를 같이 바꾼다 (active → active, 그 외 → inactive).

create or replace function public.profiles_guard_privileged()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not coalesce(public.is_owner_or_admin(), false) then
    -- 로그인 계정 상태 연동(아래 트리거)으로 status 만 바뀌는 경우는 허용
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
$$;

create or replace function public.sync_profile_status_from_login()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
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
$$;

drop trigger if exists staff_login_status_sync on public.staff_login_accounts;
create trigger staff_login_status_sync
  after insert or update of status, profile_id on public.staff_login_accounts
  for each row execute function public.sync_profile_status_from_login();

-- 이미 어긋난 직원 맞추기 (마이그레이션은 로그인 사용자가 없어 연동 플래그를 켠다)
select set_config('sj.staff_status_sync', '1', true);
update public.profiles p
   set status = case when a.status = 'active' then 'active' else 'inactive' end, updated_at = now()
  from public.staff_login_accounts a
 where a.profile_id = p.id
   and coalesce(p.role, '') not in ('owner', 'admin')
   and p.status is distinct from (case when a.status = 'active' then 'active' else 'inactive' end);
