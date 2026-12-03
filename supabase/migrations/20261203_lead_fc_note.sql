-- DB(리드) 카드에 FC 메모 — 통화 내용·다음 약속 등을 남긴다. 원본 메모(memo, 업체가 준 정보)와 분리.
alter table public.leads add column if not exists fc_note text;
alter table public.leads add column if not exists fc_note_at timestamptz;
