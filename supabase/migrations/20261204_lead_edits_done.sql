-- DB 카드: FC가 고친 고객 정보(원본 메모는 그대로 두고 따로 저장) + 처리 완료 표시
alter table public.leads add column if not exists fc_edits jsonb;
alter table public.leads add column if not exists fc_done_at timestamptz;
