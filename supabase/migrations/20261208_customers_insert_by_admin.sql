-- 총무(back-office)·관리자·대표가 "특정 FC 소유"로 고객을 등록할 수 있게 하는 추가 INSERT 정책.
--
-- 배경: 기존 customers INSERT 정책은 owner_staff_id = auth.uid() 를 강제해,
-- 총무가 고객을 등록하면 총무 본인 고객으로만 들어갔다. 총무가 담당 FC를 골라
-- 그 FC 고객으로 등록할 수 있어야 한다는 요청(대표).
--
-- 방식: 기존 FC용 정책은 그대로 두고, permissive 정책을 OR 로 "추가"한다.
-- (PostgreSQL 은 permissive 정책들을 OR 로 결합하므로, 관리자/총무는 어떤
--  owner_staff_id 로도 insert 가능해지고, 일반 FC 는 기존대로 본인 것만 가능.)
-- is_owner_or_admin(), is_backoffice() 헬퍼는 기존 마이그레이션에서 정의됨.

drop policy if exists customers_insert_admin_backoffice on public.customers;
create policy customers_insert_admin_backoffice on public.customers
  for insert to authenticated
  with check (public.is_owner_or_admin() or public.is_backoffice());
