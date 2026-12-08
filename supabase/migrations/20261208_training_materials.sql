-- AI 교육자료 스튜디오 — 영상/링크/텍스트를 AI가 분석해 FC 교육자료로.
-- 전 직원이 열람하는 '교육 라이브러리'. 생성은 본인, 수정/삭제는 작성자·관리자.

create table if not exists public.training_materials (
  id uuid primary key default gen_random_uuid(),
  owner_staff_id uuid not null default auth.uid() references public.profiles(id) on delete set null,
  owner_name text,
  title text not null,
  source_type text not null check (source_type in ('video', 'youtube', 'text')),
  source_url text,            -- 유튜브 URL
  storage_path text,          -- 업로드 영상 경로 (training-videos 버킷)
  transcript text,            -- 전체 전사/원문
  analysis jsonb,             -- AI 분석 결과(슬라이드 구조)
  status text not null default 'ready' check (status in ('ready', 'failed')),
  created_at timestamptz not null default now()
);

alter table public.training_materials enable row level security;

drop policy if exists training_materials_select on public.training_materials;
create policy training_materials_select on public.training_materials
  for select to authenticated using (true); -- 전 직원 열람(교육 공유)

drop policy if exists training_materials_insert on public.training_materials;
create policy training_materials_insert on public.training_materials
  for insert to authenticated with check (owner_staff_id = auth.uid() or public.is_owner_or_admin());

drop policy if exists training_materials_modify on public.training_materials;
create policy training_materials_modify on public.training_materials
  for update to authenticated using (owner_staff_id = auth.uid() or public.is_owner_or_admin())
  with check (owner_staff_id = auth.uid() or public.is_owner_or_admin());

drop policy if exists training_materials_delete on public.training_materials;
create policy training_materials_delete on public.training_materials
  for delete to authenticated using (owner_staff_id = auth.uid() or public.is_owner_or_admin());

create index if not exists training_materials_created_idx on public.training_materials (created_at desc);

-- 업로드 영상 버킷 (비공개). 엣지 함수(training-analyze)가 service_role로 내려받아 전사한다.
insert into storage.buckets (id, name, public)
values ('training-videos', 'training-videos', false)
on conflict (id) do nothing;

drop policy if exists training_videos_rw on storage.objects;
create policy training_videos_rw on storage.objects
  for all to authenticated
  using (bucket_id = 'training-videos')
  with check (bucket_id = 'training-videos');
