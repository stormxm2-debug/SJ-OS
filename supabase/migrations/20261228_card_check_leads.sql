-- SJ INVEST — 지점장 명함 QR '1분 무료체크' 신청 리드 (card_check_leads)
--
-- 흐름
--   11명 지점장의 개별 구글 폼 응답이 통합 구글 시트
--   'SJ-INVEST-팀-1분무료체크-통합응답'(1DEM9IKcxNYBs8S4KY6SMlLIfdafrTSMi0z0evJBBkK4)의
--   탭({이름})에 쌓인다 → Apps Script(docs/card-check-apps-script.gs)가 새 행을
--   Edge Function ingest-card-check-lead 로 POST → 이 표에 멱등 저장 → SJ-OS '영업·관리 → 명함 리드' 화면.
--
-- ── 저장 구조 ───────────────────────────────────────────────────────────────────
--   · source_key   — 중복 저장 방지 멱등 키(unique). 기본값 `{form_id}:{submitted_at(ISO)}`
--                    (시각을 읽지 못하면 `{form_id}:row:{행번호}` 또는 지문 해시로 대체).
--   · answers      — 12문항 예/아니요 + '예 선택 시' 금액·내용 5칸 + 자유작성 + 동의를 구조화한 jsonb.
--                    { version: 1, items: [{ key, no, category, question, answer: yes|no|unknown, detail }],
--                      freeText, consent, consentText? }
--   · yes_count / no_count — answers.items 의 예/아니요 개수 합계(화면 빠른 표시용).
--   · status       — new(신규) · contacted(연락됨) · consulting(상담중) · contracted(계약) · hold(보류).
--   · memo         — 상담 메모(2000자 이내).
--
-- ── 권한 (RLS) ───────────────────────────────────────────────────────────────────
--   · 쓰기(INSERT)는 service_role 을 쓰는 Edge Function(ingest-card-check-lead)만.
--     클라이언트 INSERT/DELETE 정책·권한 없음.
--   · 재직 직원(is_active_staff)만 SELECT, UPDATE 는 status · memo 두 칸만 가능.
--     (컬럼 단위 GRANT + RLS 정책 — owner_name·연락처·answers 원본은 직원도 못 고친다.)
--   · anon 은 표에 직접 접근할 수 없다(권한 전부 회수 + RLS).
--
-- ── 적용 ─────────────────────────────────────────────────────────────────────────
--   main 병합 시 Supabase 배포 워크플로가 '새로 추가된 SQL'만 자동 실행한다.
--   손으로 적용할 때는 Supabase SQL 편집기에서 이 파일 전체를 1회 실행한다. 멱등 — 다시 실행해도 안전하다.

create table if not exists public.card_check_leads (
  id uuid primary key default gen_random_uuid(),
  -- '{form_id}:{submitted_at}' 등 멱등 키 — 같은 응답이 다시 와도 한 번만 저장된다.
  source_key text not null check (char_length(btrim(source_key)) between 1 and 200),
  form_id text check (form_id is null or char_length(form_id) between 1 and 200),
  sheet_tab text check (sheet_tab is null or char_length(sheet_tab) between 1 and 80),
  -- 담당 지점장 이름 (통합 시트 탭 이름 = 지점장 이름: 오창연 등)
  owner_name text not null check (char_length(btrim(owner_name)) between 1 and 40),
  owner_phone text check (owner_phone is null or char_length(owner_phone) between 8 and 20),
  customer_name text check (customer_name is null or char_length(customer_name) between 1 and 60),
  customer_phone text check (customer_phone is null or char_length(customer_phone) between 8 and 20),
  -- 12문항 예/아니요 + 금액/내용 5칸 + 자유작성 + 동의 원본 구조화 저장
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  yes_count integer not null default 0 check (yes_count >= 0 and yes_count <= 100),
  no_count integer not null default 0 check (no_count >= 0 and no_count <= 100),
  status text not null default 'new' check (status in ('new', 'contacted', 'consulting', 'contracted', 'hold')),
  memo text check (memo is null or char_length(memo) <= 2000),
  submitted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint card_check_leads_source_key_unique unique (source_key)
);

create index if not exists card_check_leads_submitted_idx
  on public.card_check_leads (submitted_at desc);
create index if not exists card_check_leads_owner_submitted_idx
  on public.card_check_leads (owner_name, submitted_at desc);
create index if not exists card_check_leads_status_idx
  on public.card_check_leads (status);

-- ── updated_at 자동 갱신 ──────────────────────────────────────────────────────────
create or replace function public.touch_card_check_lead_updated_at()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_card_check_leads_touch on public.card_check_leads;
create trigger trg_card_check_leads_touch
  before update on public.card_check_leads
  for each row execute function public.touch_card_check_lead_updated_at();

-- ── RLS · 권한 ────────────────────────────────────────────────────────────────────
alter table public.card_check_leads enable row level security;

revoke all on table public.card_check_leads from anon, authenticated;
-- 직원은 조회 + 상태·메모만 수정. 나머지 컬럼·INSERT·DELETE 는 service_role(엣지 함수)만.
grant select on table public.card_check_leads to authenticated;
grant update (status, memo) on table public.card_check_leads to authenticated;
grant all on table public.card_check_leads to service_role;

drop policy if exists card_check_leads_select on public.card_check_leads;
create policy card_check_leads_select on public.card_check_leads
  for select to authenticated
  using (public.is_active_staff());

drop policy if exists card_check_leads_update on public.card_check_leads;
create policy card_check_leads_update on public.card_check_leads
  for update to authenticated
  using (public.is_active_staff())
  with check (public.is_active_staff());

comment on table public.card_check_leads is
  '지점장 명함 QR 1분 무료체크 신청 리드. 통합 구글 시트 → Apps Script → Edge Function ingest-card-check-lead 가 source_key(멱등 키) 기준으로 한 번만 저장한다. 재직 직원은 조회와 status·memo 수정만, 원본 컬럼 쓰기는 service_role 만. anon 직접 접근 불가.';
comment on column public.card_check_leads.source_key is
  '중복 저장 방지 멱등 키. 기본 {form_id}:{submitted_at ISO}. 시각을 읽지 못하면 {form_id}:row:{행번호} 또는 지문 해시.';
comment on column public.card_check_leads.answers is
  '원본 구조화 jsonb: 12문항 예/아니요(items), 금액·내용 5칸(detail), 자유작성(freeText), 동의(consent).';
comment on column public.card_check_leads.status is
  'new 신규 / contacted 연락됨 / consulting 상담중 / contracted 계약 / hold 보류.';
