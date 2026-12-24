-- AI 설계매니저 PR 1 — 고객별 설계 플랜 체크(정규화 코드) 컬럼
--   값: driver(운전자) · comprehensive(종합) · surgery(수술비) · cancer(암) · nursing(간병) · dental(치아)
--   멱등: 이미 컬럼이 있으면 아무 일도 하지 않는다(add column if not exists).
--   ★ 미적용이어도 프론트는 깨지지 않는다 — customers.tags 의 `plan:<code>` 태그로 폴백 저장·복원한다.
--   ★ 기존 RLS(직원별 격리: owner_staff_id 기준)는 이 컬럼으로 바뀌지 않는다.

alter table public.customers
  add column if not exists requested_plans text[] not null default '{}'::text[];

comment on column public.customers.requested_plans is
  'AI 설계매니저 설계 플랜 코드 목록(driver/comprehensive/surgery/cancer/nursing/dental). 컬럼 미적용 시 tags의 plan:<code> 태그로 폴백.';

-- 폴백 태그(plan:<code>)로 이미 저장된 값이 있으면 컬럼으로 1회 이관(재실행해도 안전).
update public.customers c
set requested_plans = coalesce((
  select array_agg(distinct substring(t from 6))
  from unnest(c.tags) as t
  where t like 'plan:%'
), '{}'::text[])
where (c.requested_plans is null or cardinality(c.requested_plans) = 0)
  and exists (select 1 from unnest(c.tags) t where t like 'plan:%');
