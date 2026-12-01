-- 고객 증권(PDF) 보관함: 총무가 업로드, 각 FC는 '자기 고객' 증권만 열람.
-- 면책기간(exemption_*)은 2단계(AI 추출)에서 채운다. 신규 테이블/버킷/정책이라 drop 없음.

create table if not exists public.customer_policies (
  id            uuid primary key default gen_random_uuid(),
  customer_id   uuid not null references public.customers(id) on delete cascade,
  fc_id         uuid,
  insurer       text,
  product       text,
  file_path     text not null,
  file_name     text,
  policy_date   date,
  exemption_summary text,
  exemption_end date,
  uploaded_by   uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists customer_policies_customer_idx on public.customer_policies (customer_id, created_at desc);
alter table public.customer_policies enable row level security;

create policy cpol_select on public.customer_policies
  for select to authenticated using (
    public.is_owner_or_admin() or public.is_backoffice()
    or exists (select 1 from public.customers c where c.id = customer_id and c.owner_staff_id = auth.uid())
  );
create policy cpol_write on public.customer_policies
  for all to authenticated
  using (public.is_owner_or_admin() or public.is_backoffice())
  with check (public.is_owner_or_admin() or public.is_backoffice());

insert into storage.buckets (id, name, public)
values ('customer-policies', 'customer-policies', false)
on conflict (id) do nothing;

create policy cpol_storage_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'customer-policies' and (public.is_owner_or_admin() or public.is_backoffice()));

create policy cpol_storage_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'customer-policies' and (public.is_owner_or_admin() or public.is_backoffice()));

create policy cpol_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'customer-policies' and (
      public.is_owner_or_admin() or public.is_backoffice()
      or exists (
        select 1 from public.customer_policies cp
        join public.customers c on c.id = cp.customer_id
        where cp.file_path = name and c.owner_staff_id = auth.uid()
      )
    )
  );
