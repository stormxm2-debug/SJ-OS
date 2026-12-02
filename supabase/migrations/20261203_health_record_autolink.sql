-- 건강기록 조회 결과를 고객과 자동 연결 — 보험금 발굴이 고객을 고르면 바로 진료기록을 찾게.
-- 고객을 고르지 않고 이름만 쳐서 조회한 경우: 같은 FC(staff_id)의 고객 중 이름이 '정확히 1명' 일치하면 연결.
-- 동명이인(2명 이상)이나 없는 경우는 건드리지 않는다.

create or replace function public.health_record_autolink_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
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
$$;

drop trigger if exists trg_health_record_autolink on public.health_record_requests;
create trigger trg_health_record_autolink
before insert or update of customer_name, status on public.health_record_requests
for each row execute function public.health_record_autolink_customer();
