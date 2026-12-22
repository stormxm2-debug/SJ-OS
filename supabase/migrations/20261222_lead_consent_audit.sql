-- 셀프 유입 퍼널(public-lead-submit) 개인정보 수집·이용 동의 기록.
--  - consent    : 신청 시 개인정보 수집·이용에 동의했는지 (필수 — 함수가 true만 접수)
--  - consent_at : 동의 시각 (서버 시각, timestamptz)
-- 추가만 하는 변경(기존 리드 행은 null로 남는다 — 다른 경로로 들어온 리드는 동의 이력이 없으므로 false로 단정하지 않는다).
-- public-lead-submit 은 이 컬럼들이 없어도 기존 방식으로 접수하도록 방어되어 있어,
-- 이 마이그레이션을 먼저 적용하든 함수를 먼저 배포하든 접수가 깨지지 않는다.
-- 운영 DB(Supabase)에는 이 파일을 직접 적용하지 않았고, 배포 시 Supabase SQL Editor / CLI 로 적용해야 한다.

alter table public.leads add column if not exists consent boolean;
alter table public.leads add column if not exists consent_at timestamptz;

comment on column public.leads.consent is '셀프 유입 신청 개인정보 수집·이용 동의 여부 (public-lead-submit)';
comment on column public.leads.consent_at is '셀프 유입 신청 개인정보 수집·이용 동의 시각 (서버 시각, public-lead-submit)';
