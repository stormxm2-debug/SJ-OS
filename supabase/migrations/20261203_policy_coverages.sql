-- 증권 보관함 담보 목록(AI 판독) — 보험금 발굴의 '가입 담보' 출처로 쓴다.
-- 증권 PDF에서 담보명·가입금액을 한 번 읽어 저장해 두고 재사용(AI 비용 절약).

alter table public.customer_policies add column if not exists coverages jsonb;
alter table public.customer_policies add column if not exists coverages_extracted_at timestamptz;

-- 저장: 이 증권을 볼 수 있는 사람(대표·관리자·총무·담당 FC)만. FC는 표 쓰기 권한이 없어 이 함수로만 저장.
create or replace function public.set_policy_coverages(p_policy_id uuid, p_coverages jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if jsonb_typeof(p_coverages) <> 'object' then
    raise exception 'coverages must be an object';
  end if;
  if not (
    public.is_owner_or_admin() or public.is_backoffice() or exists (
      select 1 from public.customer_policies p join public.customers c on c.id = p.customer_id
      where p.id = p_policy_id and c.owner_staff_id = auth.uid()
    )
  ) then
    raise exception 'not allowed';
  end if;
  update public.customer_policies
     set coverages = p_coverages, coverages_extracted_at = now()
   where id = p_policy_id;
  return found;
end;
$$;

revoke all on function public.set_policy_coverages(uuid, jsonb) from public, anon;
grant execute on function public.set_policy_coverages(uuid, jsonb) to authenticated;
