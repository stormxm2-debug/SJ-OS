-- FC끼리 DB(리드) 넘기기 — 일정 때문에 소화 못 하는 DB를 다른 FC에게 넘기고, 몇 건 넘겼는지 기록한다.
-- leads RLS 상 FC는 담당자를 남으로 바꿀 수 없으므로(with check), 검증된 서버 함수로만 넘긴다.

create table if not exists public.lead_transfers (
  id uuid primary key default gen_random_uuid(),
  from_fc_id uuid not null references auth.users(id) on delete cascade,
  from_fc_name text not null default '',
  to_fc_id uuid not null references auth.users(id) on delete cascade,
  to_fc_name text not null default '',
  lead_count int not null,
  lead_ids uuid[] not null default '{}',
  note text,
  created_at timestamptz not null default now()
);
create index if not exists lead_transfers_from_idx on public.lead_transfers (from_fc_id, created_at desc);
create index if not exists lead_transfers_to_idx on public.lead_transfers (to_fc_id, created_at desc);

alter table public.lead_transfers enable row level security;
-- 조회: 넘긴 사람·받은 사람·대표/관리자. 쓰기는 함수로만(정책 없음 = 직접 insert 불가).
drop policy if exists lead_transfers_select on public.lead_transfers;
create policy lead_transfers_select on public.lead_transfers for select to authenticated
  using (public.is_owner_or_admin() or from_fc_id = auth.uid() or to_fc_id = auth.uid());

create or replace function public.transfer_leads(p_lead_ids uuid[], p_to_fc uuid, p_note text default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := public.is_owner_or_admin();
  v_from_name text;
  v_to_name text;
  v_ids uuid[];
  v_count int;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_to_fc is null or p_to_fc = v_me then raise exception '받을 FC를 골라 주세요'; end if;
  select name into v_to_name from profiles where id = p_to_fc and status = 'active' and role in ('fc', 'team-leader', 'owner');
  if v_to_name is null then raise exception '받을 FC가 영업 직원이 아닙니다'; end if;
  select coalesce(name, '') into v_from_name from profiles where id = v_me;

  -- 내 DB만 (대표·관리자는 누구 것이든) — 남의 DB가 섞이면 그 건은 빠진다
  select array_agg(id) into v_ids from leads
   where id = any(coalesce(p_lead_ids, '{}')) and (v_admin or assigned_fc_id = v_me) and assigned_fc_id is distinct from p_to_fc;
  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count = 0 then return 0; end if;

  update leads set assigned_fc_id = p_to_fc, assigned_fc_name = v_to_name, assigned_at = now(),
         memo = left(coalesce(nullif(memo, '') || ' / ', '') || '넘겨받음: ' || v_from_name || ' → ' || v_to_name || ' (' || to_char(now() at time zone 'Asia/Seoul', 'MM-DD HH24:MI') || ')', 1000)
   where id = any(v_ids);

  insert into lead_transfers (from_fc_id, from_fc_name, to_fc_id, to_fc_name, lead_count, lead_ids, note)
  values (v_me, v_from_name, p_to_fc, v_to_name, v_count, v_ids, nullif(btrim(coalesce(p_note, '')), ''));
  return v_count;
end;
$$;
revoke all on function public.transfer_leads(uuid[], uuid, text) from public, anon;
grant execute on function public.transfer_leads(uuid[], uuid, text) to authenticated;

-- 받은 FC에게 실시간 알림이 가도록
do $$ begin
  alter publication supabase_realtime add table public.lead_transfers;
exception when duplicate_object then null; when undefined_object then null; end $$;
