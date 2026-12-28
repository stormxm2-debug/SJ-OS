-- SJ INVEST — 엔팩스(EnFax) 인증번호 문자 릴레이 (enfax_otp_inbox · worker_otp_tokens)
--
-- 왜: 엔팩스 보안로그인(휴대폰 인증번호)이 걸리면 지금까지는 사람이 열린 크롬 창에 직접 입력해야 했다.
--     안드로이드 폰의 MacroDroid 가 '엔팩스' 문자를 엣지 함수(ingest-enfax-otp)로 보내면, 서버는
--     **인증번호 숫자만** 3분 동안 보관하고, PC 워커(workers/kb-automation)가 보안로그인 화면을 만나면
--     한 번만 꺼내 열린 창에 입력한다. 문자 원문은 어디에도 저장하지 않는다.
--
-- 흐름
--   · MacroDroid → POST /functions/v1/ingest-enfax-otp  { "text": "<문자 원문>", "token": "<기기 토큰>" }
--       엣지가 원문에서 4~8자리 인증번호만 뽑아 이 표에 status='pending' · expires_at=now()+3분 으로 1행 넣는다.
--       (원문·발신번호·문자 내용은 저장하지 않는다. 응답에도 인증번호를 넣지 않는다.)
--   · PC 워커 — 보안로그인 안내가 보이면 2초마다 claim_latest_enfax_otp(직원 ID) 를 부른다.
--       함수가 만료 행을 expired 로 닫고, 최신 pending 1건을 consumed 로 바꾸면서 code 를 NULL 로 지운 뒤
--       그 값을 한 번만 돌려준다(FOR UPDATE SKIP LOCKED — 워커 두 대가 동시에 불러도 두 번 주지 않는다).
--   · 1회 소비 · 3분 만료 · 회원별 격리(staff_id). 끝난 행(pending 아님)의 code 는 CHECK 제약이 NULL 로 강제한다.
--
-- 권한 (RLS)
--   · 이 표들은 클라이언트(anon · authenticated)가 직접 읽거나 쓸 수 없다 — 권한을 회수하고 RLS 를 켠다.
--     인증번호와 토큰 해시는 앱 화면에 내려보내지 않는다(쓰기는 service_role 엣지 함수,
--     읽기는 SECURITY DEFINER 함수 claim_latest_enfax_otp 로만).
--   · claim_latest_enfax_otp — service_role 은 어떤 직원 것이든, 로그인한 재직 직원은 **자기 계정 것만**.
--   · worker_otp_tokens — 직원당 1행. 서버에는 sha256(secret) 해시만 둔다(토큰 원문 저장 금지).
--     엣지는 상수 시간 비교로 확인하고, 새 토큰을 발급하면 이전 토큰은 즉시 쓸 수 없다(행 갱신).
--
-- 적용: main 병합 시 .github/workflows/supabase-deploy.yml 이 이 파일을 운영 DB 에 자동 실행한다.
--       멱등 — 다시 실행해도 안전하다.

-- ── 1) 인증번호 받은편지함 ────────────────────────────────────────────────────
create table if not exists public.enfax_otp_inbox (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.profiles(id) on delete cascade,
  -- 어디서 온 인증번호인지 — 지금은 엔팩스뿐(다른 보험사 OTP 는 otp_codes 사용).
  source text not null default 'enfax' check (source = 'enfax'),
  -- 4~8자리 숫자만. 꺼내는 순간(consumed) · 만료(expired) 되면 반드시 NULL.
  code text check (code is null or code ~ '^[0-9]{4,8}$'),
  status text not null default 'pending' check (status in ('pending', 'consumed', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '3 minutes'),
  consumed_at timestamptz,
  -- ① 대기 중인 행만 인증번호를 들고 있다. 끝난 행은 code NULL(+ consumed 는 consumed_at 필수).
  constraint enfax_otp_inbox_code_scrub_check check (
    case
      when status = 'pending' then code is not null and consumed_at is null
      when status = 'consumed' then code is null and consumed_at is not null
      else code is null and consumed_at is null
    end
  ),
  -- ② 수명은 반드시 미래 — 3분보다 길게 잡지 못하게 막는다.
  constraint enfax_otp_inbox_ttl_check check (expires_at > created_at and expires_at <= created_at + interval '10 minutes')
);

create index if not exists enfax_otp_inbox_claim_idx
  on public.enfax_otp_inbox (staff_id, created_at desc)
  where status = 'pending';
create index if not exists enfax_otp_inbox_expiry_idx
  on public.enfax_otp_inbox (expires_at)
  where status = 'pending';

alter table public.enfax_otp_inbox enable row level security;
-- 클라이언트 직접 접근 금지(정책 없음 + 권한 회수) — anon 은 물론 로그인 직원도 표를 직접 읽지 않는다.
revoke all on table public.enfax_otp_inbox from public, anon, authenticated;
grant all on table public.enfax_otp_inbox to service_role;

-- ── 2) 기기 토큰 (직원당 1개 · 해시만 저장) ───────────────────────────────────
create table if not exists public.worker_otp_tokens (
  staff_id uuid primary key references public.profiles(id) on delete cascade,
  -- sha256(secret) 16진수 64자. 토큰 원문은 어디에도 저장하지 않는다.
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  label text check (label is null or char_length(btrim(label)) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.worker_otp_tokens enable row level security;
revoke all on table public.worker_otp_tokens from public, anon, authenticated;
grant all on table public.worker_otp_tokens to service_role;

-- ── 3) 워커: 최신 인증번호 1건을 원자적으로 꺼낸다(1회 소비 · 만료 정리) ────────
create or replace function public.claim_latest_enfax_otp(p_staff_id uuid)
returns table (code text, created_at timestamptz)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_is_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_staff uuid;
  v_id uuid;
  v_code text;
  v_created timestamptz;
begin
  if p_staff_id is null then
    raise exception 'claim_latest_enfax_otp: 직원 ID 가 필요합니다.' using errcode = '22023';
  end if;

  -- service_role(엣지·서버)은 어떤 직원 것이든, 로그인한 재직 직원은 자기 계정 것만.
  if not v_is_service then
    if auth.uid() is null or auth.uid() <> p_staff_id or not public.is_active_staff() then
      raise exception 'claim_latest_enfax_otp: 본인 계정의 인증번호만 꺼낼 수 있습니다.' using errcode = '42501';
    end if;
    v_staff := auth.uid();
  else
    v_staff := p_staff_id;
  end if;

  -- 1) 만료 정리 — 3분이 지난 pending 은 expired 로 닫고 인증번호를 지운다(남겨 두지 않는다).
  update public.enfax_otp_inbox o
     set status = 'expired',
         code = null
   where o.staff_id = v_staff
     and o.status = 'pending'
     and o.expires_at <= now();

  -- 2) 하루 지난 끝난 행은 지운다(표가 무한히 자라지 않게). 대기 중인 행은 건드리지 않는다.
  delete from public.enfax_otp_inbox o
   where o.staff_id = v_staff
     and o.status <> 'pending'
     and o.created_at < now() - interval '1 day';

  -- 3) 가장 최근 pending 1건을 잠근다(다른 워커가 잠근 행은 SKIP LOCKED 로 건너뛴다).
  select o.id, o.code, o.created_at
    into v_id, v_code, v_created
    from public.enfax_otp_inbox o
   where o.staff_id = v_staff
     and o.status = 'pending'
     and o.expires_at > now()
   order by o.created_at desc, o.id desc
   for update skip locked
   limit 1;

  if v_id is null then
    return; -- 아직 온 인증번호가 없다(워커는 다음 차례에 다시 본다).
  end if;

  -- 4) 소비 — 같은 트랜잭션에서 인증번호를 DB 에서 지우고, 그 값을 이 응답으로만 돌려준다.
  update public.enfax_otp_inbox o
     set status = 'consumed',
         code = null,
         consumed_at = now()
   where o.id = v_id;

  code := v_code;
  created_at := v_created;
  return next;
end;
$$;

revoke all on function public.claim_latest_enfax_otp(uuid) from public, anon;
grant execute on function public.claim_latest_enfax_otp(uuid) to authenticated, service_role;
