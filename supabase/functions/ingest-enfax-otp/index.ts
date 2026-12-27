// SJ INVEST — 엔팩스 인증번호 문자 수신 (ingest-enfax-otp)
//
// 안드로이드 폰의 MacroDroid 가 엔팩스 문자가 오면 이 함수로 원문을 POST 한다.
// 서버는 **인증번호 숫자만** 뽑아 enfax_otp_inbox 에 3분짜리로 넣고, PC 워커가 열린 엔팩스
// 보안로그인 창에 그 값을 입력한다(claim_latest_enfax_otp — 1회 소비).
//
// 요청 (MacroDroid · 로그인 없음)
//   POST /functions/v1/ingest-enfax-otp
//   { "text": "{sms_message}", "token": "<기기 토큰>" }      또는  Authorization: Bearer <기기 토큰>
//   → 200 { ok: true, reason: "ok", expiresIn: 180 }        (인증번호는 응답에 넣지 않는다)
//   → 200 { ok: false, reason: "not_enfax" | "no_code" }    (엔팩스 문자가 아니면 MacroDroid 가 조용히 넘어가게)
//   → 401 { ok: false, reason: "no_token" | "bad_token" }
//   → 429 { ok: false, reason: "too_many" }
//
// 토큰 발급 (직원 1회 · 로그인한 SJ-OS 계정 JWT 필요)
//   POST /functions/v1/ingest-enfax-otp   { "action": "issue" }
//   Authorization: Bearer <SJ-OS access token>
//   → 200 { ok: true, token: "<staff_id>:<secret>", expiresNote: ... }  ← 이 응답에서 한 번만 보인다
//   서버에는 sha256(secret) 만 남는다(worker_otp_tokens). 다시 발급하면 이전 토큰은 즉시 무효.
//   PC 워커에서 `npm run enfax-otp-token` 으로 발급·확인한다.
//
// 보안
//   - 문자 원문·발신번호·문자 내용은 DB·로그·응답 어디에도 남기지 않는다. 남는 것은 4~8자리 숫자뿐.
//   - 인증번호는 3분 만료 + 1회 소비(꺼내는 즉시 code = NULL).
//   - 기기 토큰 비교는 상수 시간. 토큰 해시는 로그에 남기지 않는다.
//   - 로그에는 결과 코드(ok · no_code …)와 직원 ID 앞 8자만 남긴다.
// Deploy: supabase functions deploy ingest-enfax-otp --no-verify-jwt
//         (MacroDroid 는 Supabase JWT 가 없으므로 JWT 검사를 끄고, 이 함수가 기기 토큰으로 직접 인증한다.)

import { createClient } from 'jsr:@supabase/supabase-js@2'
import {
  buildEnfaxOtpToken,
  constantTimeEquals,
  extractEnfaxOtp,
  parseEnfaxOtpToken,
  randomEnfaxOtpSecret,
  sha256Hex,
  ENFAX_OTP_SOURCE,
  ENFAX_OTP_TABLE,
  ENFAX_OTP_TOKEN_TABLE,
  ENFAX_OTP_TTL_MINUTES,
  type EnfaxOtpReason
} from '../../../src/shared/insurance/enfaxOtpRelay.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-enfax-otp-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function fail(reason: EnfaxOtpReason, status: number): Response {
  return json({ ok: false, reason }, status)
}

/** 문자 원문 최대 길이 — MacroDroid 는 문자 1건만 보낸다. 더 길면 잘라서 보지 않고 거절한다. */
const MAX_TEXT_CHARS = 2000
/** 같은 직원에게 10분 안에 이만큼 넘게 들어오면 잠시 막는다(오작동·반복 전송 방어). */
const RATE_WINDOW_MINUTES = 10
const RATE_MAX_ROWS = 20

/** 요청 본문에서 기기 토큰을 꺼낸다 — body.token 이 먼저, 없으면 Authorization · x-enfax-otp-token. */
function tokenFrom(req: Request, body: Record<string, unknown>): string {
  const fromBody = String(body.token ?? '').trim()
  if (fromBody) return fromBody
  const header = String(req.headers.get('authorization') ?? '').trim()
  if (/^bearer\s+/i.test(header)) return header.replace(/^bearer\s+/i, '').trim()
  return String(req.headers.get('x-enfax-otp-token') ?? '').trim()
}

/**
 * 기기 토큰 검증 — 토큰에 담긴 직원 ID 로 그 직원의 해시를 읽고 상수 시간으로 비교한다.
 * 어떤 실패도 이유를 세분화해 알려 주지 않는다(토큰이 있는지·직원이 있는지 구분해 주지 않는다).
 */
async function verifyDeviceToken(
  admin: { from: (table: string) => any },
  token: string
): Promise<{ ok: boolean; staffId: string | null }> {
  const parsed = parseEnfaxOtpToken(token)
  if (!parsed) return { ok: false, staffId: null }
  const { data, error } = await admin
    .from(ENFAX_OTP_TOKEN_TABLE)
    .select('staff_id, token_hash')
    .eq('staff_id', parsed.staffId)
    .maybeSingle()
  if (error || !data) return { ok: false, staffId: null }
  const hash = await sha256Hex(parsed.secret)
  const match = constantTimeEquals(hash, String((data as { token_hash?: string }).token_hash ?? ''))
  return match ? { ok: true, staffId: parsed.staffId } : { ok: false, staffId: null }
}

/** 토큰 발급·회전 — 로그인한 직원 본인 계정의 토큰만 만든다. 응답에서 한 번만 보인다. */
async function issueToken(
  req: Request,
  admin: { from: (table: string) => any },
  supabaseUrl: string,
  anonKey: string
): Promise<Response> {
  const header = String(req.headers.get('authorization') ?? '').trim()
  const jwt = /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, '').trim() : ''
  if (!jwt) return fail('no_token', 401)
  // JWT 검사는 이 함수가 직접 한다(배포 시 verify_jwt=false) — 로그인한 본인 계정만 발급받는다.
  const caller = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } })
  const { data: userData, error: userError } = await caller.auth.getUser(jwt)
  const staffId = String(userData?.user?.id ?? '')
  if (userError || !staffId) return fail('bad_token', 401)

  const secret = randomEnfaxOtpSecret()
  const tokenHash = await sha256Hex(secret)
  const now = new Date().toISOString()
  const { error } = await admin
    .from(ENFAX_OTP_TOKEN_TABLE)
    .upsert({ staff_id: staffId, token_hash: tokenHash, label: 'MacroDroid OTP 릴레이', updated_at: now }, { onConflict: 'staff_id' })
  if (error) {
    console.warn(`[ingest-enfax-otp] 토큰 저장 실패 (직원 ${staffId.slice(0, 8)}…)`)
    return fail('server_error', 502)
  }
  console.log(`[ingest-enfax-otp] 기기 토큰 발급 (직원 ${staffId.slice(0, 8)}…)`)
  return json({
    ok: true,
    token: buildEnfaxOtpToken(staffId, secret),
    expiresIn: ENFAX_OTP_TTL_MINUTES * 60,
    note: '이 값은 지금 한 번만 보입니다. 다시 발급하면 이전 토큰은 즉시 쓸 수 없습니다.'
  })
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, reason: 'POST only' }, 405)

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  if (!url || !serviceKey) return fail('server_error', 503)

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('no_text', 400)
    body = parsed as Record<string, unknown>
  } catch {
    return fail('no_text', 400)
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })

  // ── 토큰 발급(직원 1회) ────────────────────────────────────────────────────
  if (String(body.action ?? '').trim().toLowerCase() === 'issue') {
    return await issueToken(req, admin, url, anonKey)
  }

  // ── 문자 수신 ──────────────────────────────────────────────────────────────
  const token = tokenFrom(req, body)
  if (!token) return fail('no_token', 401)
  const verified = await verifyDeviceToken(admin, token)
  if (!verified.ok || !verified.staffId) {
    console.warn('[ingest-enfax-otp] 기기 토큰이 맞지 않아 저장하지 않았습니다.')
    return fail('bad_token', 401)
  }
  const staffId = verified.staffId

  const text = String(body.text ?? body.raw ?? body.message ?? '').trim()
  if (!text) return fail('no_text', 400)
  if (text.length > MAX_TEXT_CHARS) return fail('no_text', 413)

  // 엔팩스 문자가 아니면 조용히 넘어간다(다른 보험사 OTP·택배 문자를 여기에 섞지 않는다).
  const code = extractEnfaxOtp(text)
  if (!code && !/엔\s*팩스|enfax/i.test(text)) return fail('not_enfax', 200)
  if (!code) {
    console.log(`[ingest-enfax-otp] 엔팩스 문자지만 인증번호를 찾지 못했습니다 (직원 ${staffId.slice(0, 8)}…)`)
    return fail('no_code', 200)
  }

  // 반복 전송 방어 — 최근 10분 동안 들어온 행이 너무 많으면 잠시 막는다.
  const since = new Date(Date.now() - RATE_WINDOW_MINUTES * 60 * 1000).toISOString()
  const { data: recent, error: recentError } = await admin
    .from(ENFAX_OTP_TABLE)
    .select('id')
    .eq('staff_id', staffId)
    .gte('created_at', since)
    .limit(RATE_MAX_ROWS + 1)
  if (recentError) {
    console.warn(`[ingest-enfax-otp] 최근 수신 확인 실패 (직원 ${staffId.slice(0, 8)}…)`)
    return fail('server_error', 502)
  }
  if (Array.isArray(recent) && recent.length > RATE_MAX_ROWS) {
    console.warn(`[ingest-enfax-otp] 10분 안에 너무 많이 들어와 잠시 막았습니다 (직원 ${staffId.slice(0, 8)}…)`)
    return fail('too_many', 429)
  }

  const { error } = await admin.from(ENFAX_OTP_TABLE).insert({
    staff_id: staffId,
    source: ENFAX_OTP_SOURCE,
    code,
    status: 'pending'
  })
  if (error) {
    console.warn(`[ingest-enfax-otp] 저장 실패 (직원 ${staffId.slice(0, 8)}…)`)
    return fail('server_error', 502)
  }
  // 인증번호 값은 로그·응답 어디에도 남기지 않는다.
  console.log(`[ingest-enfax-otp] 인증번호 1건 저장 (직원 ${staffId.slice(0, 8)}… · ${ENFAX_OTP_TTL_MINUTES}분 만료)`)
  return json({ ok: true, reason: 'ok', expiresIn: ENFAX_OTP_TTL_MINUTES * 60 })
})
