-- FC별 팩스 사용료 정산 — 발송 장수 기록 + 월별 집계 RPC
-- 단가는 앱에서 곱한다(장당 110원, VAT 포함 — faxPages.ts FAX_PRICE_PER_PAGE).

alter table public.claim_fax_targets add column if not exists page_count integer;

-- 월별 FC 사용량: 대표·관리자·총무는 전 직원, 그 외는 본인 것만.
create or replace function public.claim_fax_usage(p_month date)
returns table (staff_id uuid, staff_name text, sends bigint, pages bigint)
language sql
stable
security definer
set search_path = public
as $$
  select s.staff_id,
         coalesce(p.name, '이름 없음') as staff_name,
         count(*) as sends,
         coalesce(sum(coalesce(t.page_count, 1)), 0) as pages
  from public.claim_fax_targets t
  join public.claim_fax_submissions s on s.id = t.submission_id
  left join public.profiles p on p.id = s.staff_id
  where t.status = 'sent'
    and t.sent_at >= date_trunc('month', p_month)
    and t.sent_at < date_trunc('month', p_month) + interval '1 month'
    and (public.is_owner_or_admin() or public.is_backoffice() or s.staff_id = auth.uid())
  group by s.staff_id, p.name
  order by pages desc
$$;

revoke all on function public.claim_fax_usage(date) from public, anon;
grant execute on function public.claim_fax_usage(date) to authenticated;
