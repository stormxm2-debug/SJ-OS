// SJ INVEST — 하이픈(Hyphen) TR슬림 '내 진료내역 조회(심평원)' 고객 간편인증 공개 링크 (hyphen-health-public)
//
// 설계사가 링크를 만들어(?hira-auth=1&r=<id>&t=<token>) 카톡으로 보내면, 로그인 없는 고객이
//  ① 민감정보(제3자 제공 포함) 동의 → ② 성명·주민등록번호·휴대폰 + 간편인증(카톡 기본) 요청
//  → ③ 카톡 [확인] 후 [확인했어요] → 진료내역(상병코드 포함)을 자동으로 받아 담당 설계사에게 전달한다.
//
// modes:
//  - invite   (설계사 로그인 필요): { customerId?, customerName, appOrigin, periodMonths? }
//             → health_record_requests 에 provider='hyphen-link' 행 생성 + 24시간 랜덤 토큰(해시만 저장) → { url }
//  - info     (공개): { r, t } → { customerName, periodMonths, expiresAt, configured }
//  - consent  (공개): { r, t } → STEP 1 동의 즉시 status='consented'·consent_at 기록 + 담당 설계사 실시간 알림(멱등)
//  - start    (공개): { r, t, name, ssn1, ssn2, mobileNo, step } → 횟수(startCount)를 먼저 원자적으로 올려 자리를 잡고
//             → 하이픈 POST /in0165001213 1차(간편인증 요청). 하이픈은 고객이 휴대폰에서 승인할 때까지 기다렸다가 응답한다.
//               · 응답에 진료내역이 바로 오면 confirm 과 똑같이 저장·완료 → { ok, done:true, requestId, count, dxCount }
//               · step_data 만 오면 two_way 에 { step_data, userTrNo } 임시 보관 → { ok, stepData } → confirm 으로 이어진다
//             자리를 못 잡으면(동시 요청·진행 중) 하이픈을 부르지 않는다 → START_IN_PROGRESS / TOO_MANY
//  - confirm  (공개): 같은 입력 + (step_data) → 인증 세션(two_way)의 횟수(confirmCount)를 먼저 원자적으로 올려 자리를 잡고
//             → 같은 API 2차(승인 확인, 1차 user-tr-no 재사용) → CODEF 호환 result 정규화
//             → 새 행 provider='hyphen' · product='hira:medical-history' · status='completed' 저장
//             → 링크 잠금 · two_way 제거 · 담당 설계사 알림 → { ok, requestId, count, dxCount }
//             자리를 못 잡으면 하이픈을 부르지 않는다 → CONFIRM_IN_PROGRESS / TOO_MANY (1차 1번당 3회)
//  - sms-start   (공개): 같은 입력 + mobileCo(SK/SM/KT/KM/LG/LM) → 하이픈 SMS 1차(step:'captcha')
//             → 보안문자 이미지(captcha_img)가 오면 two_way 에 {authMethod:'SMS', phase:'captcha', userData, userTrNo} 보관 → { ok, next:'captcha', captchaImage }
//             → 보안문자 없이 userData 만 오면 문자 발송됨 → { ok, next:'sms' } · 진료내역이 바로 오면 done
//             자리를 못 잡으면 하이픈을 부르지 않는다 → SMS_IN_PROGRESS / TOO_MANY (링크당 3회)
//  - sms-confirm (공개): 같은 입력 + input(보안문자 또는 SMS 인증번호) → 저장된 세션의 phase 에 따라
//             captcha → step:'captcha' + step_input(보안문자) + userData / sms → step:'identityCheck' + step_input(인증번호) + userData
//             → 보안문자 통과 시 { ok, next:'sms' } · 틀리면 새 보안문자와 CAPTCHA_WRONG · 인증 성공 시 confirm 과 같이 저장·잠금·알림
//             자리를 못 잡으면 하이픈을 부르지 않는다 → SMS_CONFIRM_IN_PROGRESS / TOO_MANY (세션당 5회)
//  - sms-refresh (공개): 보관된 보안문자 세션으로 step:'captchaRefresh' → 새 보안문자 이미지
//
// 보안:
//  - 하이픈 키는 Deno.env 의 HYPHEN_USER_ID · HYPHEN_HKEY (선택 HYPHEN_USE_TESTBED) 만 사용한다. 코드·로그·DB에 절대 남기지 않는다.
//  - 성명·주민등록번호(ssn1/ssn2)·휴대폰번호·통신사는 하이픈 요청 본문에만 쓰고 DB·로그·에러 메시지에 남기지 않는다.
//    two_way 에는 세션값(step_data 또는 문자인증 userData)·거래고유번호(userTrNo)·인증 단계·확인 횟수와 시각만 임시 보관하고, 결과를 저장하면 지운다.
//    보안문자 이미지(captcha_img)는 브라우저에만 돌려주고 DB·로그에 남기지 않는다.
//  - 토큰은 24바이트 랜덤, DB에는 sha256(`${id}:${token}`) 해시만. 24시간 만료 · 성공 시 1회 잠금.
//  - 로그에는 건수·오류 코드만 남기고 고객명·토큰·주민번호·휴대폰·입력 본문은 남기지 않는다.
//
// Deploy:
//   supabase secrets set HYPHEN_USER_ID=… HYPHEN_HKEY=…            # 값은 PC .env/터미널에서만, 채팅 금지
//   # (테스트베드 무료 100건/월 쓸 때만) supabase secrets set HYPHEN_USE_TESTBED=Y
//   supabase functions deploy hyphen-health-public --no-verify-jwt
//
// 새 SQL 마이그레이션 없음 — 기존 health_record_requests 컬럼·상태(awaiting_customer/consented/completed)를 재사용한다.
// provider 값: 'hyphen-link'(링크 행) / 'hyphen'(결과 행)

import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'
import {
  HYPHEN_API_URL,
  HYPHEN_DEFAULT_PERIOD_MONTHS,
  HYPHEN_LINK_TTL_MS,
  HYPHEN_MAX_PERIOD_MONTHS,
  buildHyphenBody,
  canClaimLink,
  canConfirmAttempt,
  canSmsConfirmAttempt,
  canSmsStartAttempt,
  canStartAttempt,
  captchaLogMeta,
  classifyHyphenResult,
  classifyHyphenSms,
  classifyHyphenStart,
  consentDecision,
  hyphenConfigError,
  hyphenCounts,
  hyphenHeaders,
  hyphenLogMeta,
  hyphenNotifyMessage,
  isConfirmInFlight,
  isSmsConfirmInFlight,
  isSmsSession,
  isSmsStartInFlight,
  isStartInFlight,
  isTestbedFlag,
  isUuid,
  issueLinkToken,
  mapHyphenResult,
  normalizeName,
  normalizeStepInput,
  periodRange,
  reuseUserTrNo,
  sanitizeOrigin,
  sha256Hex,
  validateHyphenInput
} from './rules.ts'
import type { HyphenCallResult, HyphenSmsPhase } from './rules.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// ── 담당 설계사 알림(기존 웹 푸시 인프라 재사용 — health-upload-public 과 같은 방식) ─────────────
// VAPID 시크릿·구독이 없으면 조용히 스킵한다. 어떤 실패도 고객 흐름을 막지 않는다(최대 1.5초).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = any
async function pushToStaff(admin: AdminClient, staffId: string, kind: 'consent' | 'upload', customerName: string): Promise<void> {
  try {
    const pub = Deno.env.get('VAPID_PUBLIC_KEY') ?? ''
    const priv = Deno.env.get('VAPID_PRIVATE_KEY') ?? ''
    if (!pub || !priv || !staffId) return
    const { data } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('user_id', staffId)
    const subs = (data ?? []) as { id: string; endpoint: string; p256dh: string; auth: string }[]
    if (subs.length === 0) return
    const subject = Deno.env.get('VAPID_SUBJECT') ?? 'https://sj-invest.pages.dev'
    webpush.setVapidDetails(subject, pub, priv)
    const msg = hyphenNotifyMessage(kind, customerName)
    const payload = JSON.stringify({ ...msg, url: '/', tag: `hyphen-${kind}-${Date.now()}` })
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 })
        } catch (e) {
          const code = (e as { statusCode?: number })?.statusCode
          if (code === 404 || code === 410) await admin.from('push_subscriptions').delete().eq('id', s.id)
        }
      })
    )
  } catch {
    console.error('[hyphen] push skipped')
  }
}
async function notifyStaffSafe(admin: AdminClient, staffId: string, kind: 'consent' | 'upload', customerName: string): Promise<void> {
  try {
    await Promise.race([pushToStaff(admin, staffId, kind, customerName), new Promise<void>((resolve) => setTimeout(resolve, 1500))])
  } catch {
    /* 알림 실패는 무시 — 고객 흐름은 계속 진행 */
  }
}

interface LinkRow {
  id: string
  staff_id: string
  customer_id: string | null
  customer_name: string | null
  provider: string | null
  status: string
  request_meta: Record<string, unknown> | null
  consent_at: string | null
  two_way: Record<string, unknown> | null
  link_token_hash: string | null
  link_expires_at: string | null
  link_used_at: string | null
}

/** 비교 후 저장 조건 — path 의 값이 앞에서 읽은 값 그대로일 때만 저장한다(값이 없었으면 여전히 없을 때만). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function whereUnchanged(query: any, path: string, readValue: unknown): any {
  return readValue === undefined || readValue === null ? query.is(path, null) : query.eq(path, String(readValue))
}

/** 하이픈 1차/2차 호출 — 응답 메타·JSON 만 돌려준다(원문 본문·키는 로그·저장하지 않는다). */
async function callHyphen(body: Record<string, unknown>, userTrNo: string): Promise<HyphenCallResult> {
  const userId = (Deno.env.get('HYPHEN_USER_ID') ?? '').trim()
  const hkey = (Deno.env.get('HYPHEN_HKEY') ?? '').trim()
  const useTestbed = isTestbedFlag(Deno.env.get('HYPHEN_USE_TESTBED'))
  try {
    const res = await fetch(HYPHEN_API_URL, {
      method: 'POST',
      headers: hyphenHeaders({ userId, hkey, userTrNo, useTestbed }),
      body: JSON.stringify(body)
    })
    const contentType = (res.headers.get('content-type') ?? '').trim().toLowerCase()
    const text = await res.text().catch(() => '')
    let payload: unknown = null
    let isJson = false
    let jsonError = ''
    if (!text.trim()) {
      jsonError = 'EMPTY_BODY'
    } else if (contentType.includes('html')) {
      jsonError = 'INVALID_JSON'
    } else {
      try {
        payload = JSON.parse(text)
        isJson = true
      } catch {
        // JSON.parse 오류 문구에는 응답 본문 일부가 들어갈 수 있어 그대로 남기지 않는다.
        payload = null
        isJson = false
        jsonError = 'INVALID_JSON'
      }
    }
    return { ok: res.ok, status: res.status, contentType, isJson, jsonError, payload }
  } catch {
    return { ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null }
  }
}

/**
 * 고객이 승인하려고 카톡·PASS 앱으로 넘어가면 휴대폰 브라우저가 연결을 끊을 수 있다.
 * 그래도 이미 보낸 조회(과금)의 결과 저장까지 마치도록 런타임에 맡긴다.
 */
function keepAlive<T>(work: Promise<T>): Promise<T> {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime
  runtime?.waitUntil?.(work.catch(() => undefined))
  return work
}

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST 요청만 지원합니다.' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!su || !anonKey || !serviceKey) return json({ ok: false, error: '서버 설정 오류.' }, 500)
  const admin = createClient(su, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object') throw new Error('bad')
    body = parsed as Record<string, unknown>
  } catch {
    return json({ ok: false, error: '요청 형식이 올바르지 않습니다.' }, 400)
  }
  const mode = String(body.mode ?? '')

  // ── 1) 설계사: 고객용 간편인증 링크 발급 ─────────────────────────────────────
  if (mode === 'invite') {
    const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const caller = createClient(su, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } })
    const uid = (await caller.auth.getUser()).data?.user?.id
    if (!uid) return json({ ok: false, error: '로그인 후 사용할 수 있습니다.' }, 401)

    const customerName = normalizeName(body.customerName, '')
    if (!customerName) return json({ ok: false, error: '고객 이름을 먼저 입력해 주세요.' }, 400)
    const origin = sanitizeOrigin(String(body.appOrigin ?? ''))
    if (!origin) return json({ ok: false, error: '링크 주소를 만들 수 없습니다.' }, 400)
    const customerId = isUuid(body.customerId) ? String(body.customerId) : null
    const pmRaw = Number(body.periodMonths ?? HYPHEN_DEFAULT_PERIOD_MONTHS)
    const periodMonths = Math.min(HYPHEN_MAX_PERIOD_MONTHS, Math.max(1, Math.round(Number.isFinite(pmRaw) ? pmRaw : HYPHEN_DEFAULT_PERIOD_MONTHS)))
    const expiresAt = new Date(Date.now() + HYPHEN_LINK_TTL_MS).toISOString()

    const ins = await admin
      .from('health_record_requests')
      .insert({
        staff_id: uid,
        customer_id: customerId,
        customer_name: customerName,
        provider: 'hyphen-link',
        product: 'hyphen:hira',
        status: 'awaiting_customer',
        request_meta: { kind: 'medical-history', periodMonths, source: 'customer-link', consent: false },
        link_expires_at: expiresAt
      })
      .select('id')
      .single()
    const linkId = (ins.data as { id?: string } | null)?.id
    if (ins.error || !linkId) {
      console.error('[hyphen] invite insert failed', { code: ins.error?.code ?? '' })
      return json({ ok: false, error: '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    const { token, tokenHash } = await issueLinkToken(linkId)
    const upd = await admin.from('health_record_requests').update({ link_token_hash: tokenHash }).eq('id', linkId)
    if (upd.error) {
      await admin.from('health_record_requests').delete().eq('id', linkId)
      return json({ ok: false, error: '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    console.log('[hyphen] link issued', { periodMonths })
    return json({ ok: true, requestId: linkId, url: `${origin}/?hira-auth=1&r=${linkId}&t=${token}`, expiresAt, customerName, periodMonths })
  }

  // ── 공개 모드: 링크 토큰 검증 ───────────────────────────────────────────────
  const id = String(body.r ?? '')
  const token = String(body.t ?? '')
  if (!isUuid(id) || !token) return json({ ok: false, code: 'LINK_INVALID', error: '링크가 유효하지 않거나 만료되었습니다.' }, 400)

  const { data } = await admin
    .from('health_record_requests')
    .select('id, staff_id, customer_id, customer_name, provider, status, request_meta, consent_at, two_way, link_token_hash, link_expires_at, link_used_at')
    .eq('id', id)
    .maybeSingle()
  const row = data as LinkRow | null
  const INVALID = json({ ok: false, code: 'LINK_INVALID', error: '링크가 유효하지 않거나 만료되었습니다. 담당 설계사에게 새 링크를 요청해 주세요.' }, 400)
  // 이 함수로 만든 링크(provider='hyphen-link')만 — 다른 요청(업로드 링크·CODEF 링크)의 토큰을 재사용하지 못한다.
  if (!row || !row.staff_id || !row.link_token_hash || row.provider !== 'hyphen-link') return INVALID
  if ((await sha256Hex(`${id}:${token}`)) !== row.link_token_hash) return INVALID

  const claim = canClaimLink(row.status, row.link_used_at, row.link_expires_at, Date.now())
  if (!claim.ok) return json({ ok: false, code: claim.code, error: claim.error }, claim.code === 'LINK_USED' ? 409 : 400)

  const meta = (row.request_meta ?? {}) as Record<string, unknown>
  const periodMonths = Math.min(
    HYPHEN_MAX_PERIOD_MONTHS,
    Math.max(1, Math.round(Number(meta.periodMonths ?? HYPHEN_DEFAULT_PERIOD_MONTHS) || HYPHEN_DEFAULT_PERIOD_MONTHS))
  )
  const configError = hyphenConfigError({ userId: Deno.env.get('HYPHEN_USER_ID'), hkey: Deno.env.get('HYPHEN_HKEY') })

  if (mode === 'info') {
    return json({
      ok: true,
      customerName: row.customer_name ?? '',
      periodMonths,
      expiresAt: row.link_expires_at,
      configured: !configError
    })
  }

  // ── 1.5) 고객: STEP 1 민감정보(제3자 제공 포함) 동의 → 즉시 기록 + 담당 설계사 알림 ──
  if (mode === 'consent') {
    const decision = consentDecision(row, Date.now())
    if (!decision.ok) return json({ ok: false, code: decision.code, error: decision.error }, decision.code === 'LINK_USED' ? 409 : 400)
    if (decision.already) {
      return json({ ok: true, alreadyConsented: true, consentAt: decision.consentAt, customerName: row.customer_name ?? '' })
    }
    const consentAt = decision.consentAt
    const upd = await admin
      .from('health_record_requests')
      .update({
        status: 'consented',
        consent_at: consentAt,
        request_meta: { ...meta, kind: 'medical-history', consent: true, consentAt }
      })
      .eq('id', id)
      .eq('status', 'awaiting_customer')
      .select('id')
    if (upd.error) {
      console.error('[hyphen] consent update failed', { code: upd.error.code ?? '' })
      return json({ ok: false, error: '동의 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    if (!Array.isArray(upd.data) || upd.data.length === 0) {
      // 동시 호출로 다른 요청이 먼저 기록했는지 확인 — 이미 기록됐으면 중복 알림을 보내지 않는다.
      const { data: fresh } = await admin.from('health_record_requests').select('status, consent_at').eq('id', id).maybeSingle()
      const freshRow = fresh as { status?: string | null; consent_at?: string | null } | null
      if (freshRow && (freshRow.status === 'consented' || freshRow.status === 'completed')) {
        return json({ ok: true, alreadyConsented: true, consentAt: freshRow.consent_at ?? consentAt, customerName: row.customer_name ?? '' })
      }
      return json({ ok: false, code: 'LINK_USED', error: '이미 진료내역을 가져온 링크입니다.' }, 409)
    }
    await notifyStaffSafe(admin, row.staff_id, 'consent', row.customer_name ?? '')
    console.log('[hyphen] consented')
    return json({ ok: true, consentAt, customerName: row.customer_name ?? '' })
  }

  // ── start / confirm / sms-start / sms-confirm / sms-refresh 공통: 동의 확인 + 하이픈 키 설정 확인 + 입력 검증 ──
  const isSmsMode = mode === 'sms-start' || mode === 'sms-confirm' || mode === 'sms-refresh'
  if (mode === 'start' || mode === 'confirm' || isSmsMode) {
    if (row.status !== 'consented') {
      return json({ ok: false, code: 'NEED_CONSENT', error: 'STEP 1. 민감정보 수집·이용·제3자 제공 동의에 먼저 체크해 주세요.' }, 400)
    }
    if (configError) {
      return json({ ok: false, code: 'HYPHEN_NOT_CONFIGURED', error: configError }, 503)
    }
    const v = isSmsMode ? validateHyphenInput({ ...body, authMethod: 'sms' }) : validateHyphenInput(body)
    if (!v.ok) return json({ ok: false, code: 'INPUT_INVALID', error: v.error }, 400)
    const input = v.value
    const { sdate, edate } = periodRange(Date.now(), periodMonths)

    /** 받은 진료내역을 정규화·저장하고 링크를 잠근다(1차·2차 공용). 저장에 실패하면 잠금만 되돌리고 5xx 를 돌려준다. */
    const completeLink = async (data: Record<string, unknown>): Promise<Response> => {
      // 테스트베드 응답은 실제 고객의 내역이 아닐 수 있다 — 링크를 잠그지도, 고객 기록으로 저장하지도 않는다.
      if (isTestbedFlag(Deno.env.get('HYPHEN_USE_TESTBED'))) {
        console.error('[hyphen] testbed result not saved')
        return json(
          { ok: false, code: 'TESTBED', error: '지금은 시험 모드라 진료내역을 저장하지 않았어요. 담당 설계사에게 알려 주시고, [대신 심평원 PDF로 올리기]를 이용해 주세요.' },
          503
        )
      }
      const nowIso = new Date().toISOString()
      const result = mapHyphenResult(data, nowIso)
      const { count, dxCount } = hyphenCounts(result)

      // 링크 1회 잠금 — 먼저 잠그고(동시 확인 차단), 결과 저장이 실패하면 되돌린다.
      // request_meta 는 여기서 건드리지 않는다: 위에서 읽은 meta 는 하이픈 응답을 기다린 만큼 오래된 값이라,
      // 그대로 되돌려 쓰면 그 사이 올라간 startCount 가 줄어든다. two_way(인증 세션·2차 횟수)도 같은 이유로 그대로 두고,
      // 결과를 저장한 뒤에 지운다 — 잠긴 동안에는 상태가 completed 라 아무도 쓰거나 바꾸지 못한다.
      const lock = await admin
        .from('health_record_requests')
        .update({ status: 'completed', link_used_at: nowIso })
        .eq('id', id)
        .eq('status', 'consented')
        .select('id, request_meta')
      if (lock.error) return json({ ok: false, error: '결과 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
      if (!Array.isArray(lock.data) || lock.data.length === 0) {
        return json({ ok: false, code: 'LINK_USED', error: '이미 진료내역을 가져온 링크입니다.' }, 409)
      }
      const lockedMeta = (lock.data[0] as { request_meta?: Record<string, unknown> | null }).request_meta ?? meta

      const ins = await admin
        .from('health_record_requests')
        .insert({
          staff_id: row.staff_id,
          customer_id: row.customer_id,
          customer_name: row.customer_name ?? '',
          provider: 'hyphen',
          product: 'hira:medical-history',
          status: 'completed',
          consent_at: row.consent_at ?? nowIso,
          result,
          request_meta: {
            kind: 'medical-history',
            source: 'customer-link',
            linkRequestId: id,
            periodMonths,
            count,
            dxCount,
            extractedAt: nowIso
          }
        })
        .select('id')
        .single()
      const resultId = (ins.data as { id?: string } | null)?.id
      if (ins.error || !resultId) {
        await admin
          .from('health_record_requests')
          .update({ status: 'consented', link_used_at: null })
          .eq('id', id)
        console.error('[hyphen] result insert failed', { code: ins.error?.code ?? '' })
        return json({ ok: false, error: '결과 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
      }
      const cleanup = await admin
        .from('health_record_requests')
        .update({ two_way: null, request_meta: { ...lockedMeta, startingAt: null, smsStartingAt: null, completedAt: nowIso, completedRequestId: String(resultId) } })
        .eq('id', id)
      if (cleanup.error) console.error('[hyphen] cleanup failed', { code: cleanup.error.code ?? '' })
      await notifyStaffSafe(admin, row.staff_id, 'upload', row.customer_name ?? '')
      console.log('[hyphen] completed', { count, dxCount })
      return json({ ok: true, done: true, requestId: resultId, count, dxCount })
    }

    // ── 문자(SMS) 인증: 요청(보안문자) → 보안문자 확인 → 인증번호 확인 ─────────────
    if (isSmsMode) {
      const smsNoSession = (): Response =>
        json({ ok: false, code: 'NO_SMS_SESSION', error: '문자인증 요청이 없어요. [문자(SMS)로 인증 요청]을 먼저 눌러 주세요.' }, 400)
      const smsInProgress = (): Response =>
        json({ ok: false, code: 'SMS_IN_PROGRESS', error: '문자 인증 요청을 보내는 중이에요. 잠시만 기다려 주세요.' }, 409)
      const smsConfirmInProgress = (): Response =>
        json({ ok: false, code: 'SMS_CONFIRM_IN_PROGRESS', error: '인증 결과를 확인하는 중이에요. 잠시 후 다시 눌러 주세요.' }, 409)

      // 1) 문자인증 요청 — 하이픈 SMS 1차(step:'captcha') → 보안문자 이미지 또는 문자 발송
      if (mode === 'sms-start') {
        if (isSmsStartInFlight(meta, Date.now())) return smsInProgress()
        if (!canSmsStartAttempt(meta)) {
          return json(
            {
              ok: false,
              code: 'TOO_MANY',
              error: '문자인증 요청이 많습니다. [대신 심평원 PDF로 올리기]를 이용하시거나 담당 설계사에게 새 링크를 요청해 주세요.'
            },
            429
          )
        }
        // 하이픈을 부르기 전에 자리부터 잡는다 — 읽은 smsStartCount 가 그대로일 때만 +1(비교 후 저장).
        const smsStartCount = Number(meta.smsStartCount ?? 0) + 1
        const nextMeta = { ...meta, kind: 'medical-history', consent: true, smsStartCount, smsStartingAt: null }
        const slotQuery = admin
          .from('health_record_requests')
          .update({ request_meta: { ...nextMeta, smsStartingAt: new Date().toISOString() } })
          .eq('id', id)
          .eq('status', 'consented')
        const slot = await whereUnchanged(slotQuery, 'request_meta->>smsStartCount', meta.smsStartCount).select('id')
        if (slot.error) {
          console.error('[hyphen] sms start slot failed', { code: slot.error.code ?? '' })
          return json({ ok: false, error: '문자인증 요청을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
        }
        if (!Array.isArray(slot.data) || slot.data.length === 0) return smsInProgress()

        const userTrNo = crypto.randomUUID()
        const call = await callHyphen(buildHyphenBody({ ...input, sdate, edate, smsStep: 'captcha' }), userTrNo)
        const cls = classifyHyphenSms(call, 'start')
        const capMeta = captchaLogMeta(call)
        if (capMeta.field !== 'none') console.log('[hyphen] sms captcha', capMeta)
        const finishSmsStart = (patch: Record<string, unknown>) =>
          whereUnchanged(
            admin
              .from('health_record_requests')
              .update(patch)
              .eq('id', id)
              .eq('status', 'consented')
              .eq('request_meta->>smsStartCount', String(smsStartCount)),
            'request_meta->>startCount',
            meta.startCount
          ).select('id')
        if (cls.kind === 'done') {
          const res = await completeLink(cls.data)
          if (res.status >= 500) await finishSmsStart({ request_meta: nextMeta })
          return res
        }
        if (cls.kind === 'error') {
          await finishSmsStart({ request_meta: nextMeta })
          console.error('[hyphen] sms start failed', hyphenLogMeta(call, cls.code, cls.errCd))
          return json({ ok: false, code: cls.code, error: cls.message }, 502)
        }
        const phase: HyphenSmsPhase = cls.kind === 'captcha' ? 'captcha' : 'sms'
        const session = { authMethod: 'SMS', phase, userData: cls.userData, userTrNo, smsConfirmCount: 0 }
        const upd = await finishSmsStart({ request_meta: nextMeta, two_way: session })
        if (upd.error) {
          console.error('[hyphen] sms start save failed', { code: upd.error.code ?? '' })
          return json({ ok: false, error: '문자인증 세션을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
        }
        if (!Array.isArray(upd.data) || upd.data.length === 0) {
          console.error('[hyphen] sms start superseded')
          return json({ ok: false, code: 'START_SUPERSEDED', error: '이 링크에서 다른 인증이 먼저 처리됐어요. 화면을 새로고침한 뒤 다시 확인해 주세요.' }, 409)
        }
        console.log('[hyphen] sms started', { phase })
        if (cls.kind === 'captcha') return json({ ok: true, next: 'captcha', captchaImage: cls.captchaImage })
        return json({ ok: true, next: 'sms' })
      }

      // 2) 보안문자 확인 · 인증번호 확인 · 보안문자 새로고침 — 저장된 문자인증 세션이 있어야 한다
      const session = (row.two_way ?? {}) as Record<string, unknown>
      if (!isSmsSession(session)) return smsNoSession()
      if (mode === 'sms-refresh' && session.phase !== 'captcha') {
        return json({ ok: false, code: 'NO_SMS_SESSION', error: '보안문자를 새로 불러올 수 없어요. [문자(SMS)로 인증 요청]을 먼저 눌러 주세요.' }, 400)
      }
      const smsPhase = session.phase as HyphenSmsPhase
      let stepInput = ''
      if (mode === 'sms-confirm') {
        stepInput = normalizeStepInput(body.input)
        if (!stepInput) {
          return json(
            {
              ok: false,
              code: 'INPUT_INVALID',
              error: smsPhase === 'sms' ? '문자로 받은 인증번호를 다시 확인해 주세요.' : '보안문자를 다시 확인해 주세요.'
            },
            400
          )
        }
      }
      if (isSmsConfirmInFlight(session, Date.now())) return smsConfirmInProgress()
      if (!canSmsConfirmAttempt(session)) {
        return json(
          {
            ok: false,
            code: 'TOO_MANY',
            error: '확인 횟수를 모두 사용했어요. 문자 인증을 처음부터 다시 요청하시거나 [대신 심평원 PDF로 올리기]를 이용해 주세요.'
          },
          429
        )
      }
      const userTrNo = reuseUserTrNo(row.two_way)
      const smsConfirmCount = Number(session.smsConfirmCount ?? 0) + 1
      const claimed = { ...session, userTrNo, smsConfirmCount }
      const slotQuery = admin
        .from('health_record_requests')
        .update({ two_way: { ...claimed, smsConfirmingAt: new Date().toISOString() } })
        .eq('id', id)
        .eq('status', 'consented')
      const slot = await whereUnchanged(
        whereUnchanged(slotQuery, 'two_way->>userTrNo', session.userTrNo),
        'two_way->>smsConfirmCount',
        session.smsConfirmCount
      ).select('id')
      if (slot.error) {
        console.error('[hyphen] sms confirm slot failed', { code: slot.error.code ?? '' })
        return json({ ok: false, error: '인증 확인을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
      }
      if (!Array.isArray(slot.data) || slot.data.length === 0) return smsConfirmInProgress()

      const updateSession = (patch: Record<string, unknown>) =>
        admin
          .from('health_record_requests')
          .update({ two_way: { ...claimed, ...patch, smsConfirmingAt: null } })
          .eq('id', id)
          .eq('status', 'consented')
          .eq('two_way->>userTrNo', userTrNo)
          .eq('two_way->>smsConfirmCount', String(smsConfirmCount))

      const step = mode === 'sms-refresh' ? 'captchaRefresh' : smsPhase === 'sms' ? 'identityCheck' : 'captcha'
      const call = await callHyphen(
        buildHyphenBody({
          ...input,
          sdate,
          edate,
          smsStep: step,
          ...(stepInput ? { stepInput } : {}),
          ...(session.userData ? { userData: String(session.userData) } : {})
        }),
        userTrNo
      )
      const cls = classifyHyphenSms(call, mode === 'sms-refresh' ? 'captcha' : smsPhase)
      const capMeta = captchaLogMeta(call)
      if (capMeta.field !== 'none') console.log('[hyphen] sms captcha', capMeta)
      if (cls.kind === 'done') {
        const res = await completeLink(cls.data)
        if (res.status >= 500) await updateSession({})
        return res
      }
      if (cls.kind === 'error') {
        await updateSession({})
        console.error('[hyphen] sms confirm failed', hyphenLogMeta(call, cls.code, cls.errCd))
        return json({ ok: false, code: cls.code, error: cls.message }, 502)
      }
      if (cls.kind === 'captcha') {
        await updateSession({ phase: 'captcha', userData: cls.userData || String(session.userData ?? '') })
        if (mode === 'sms-refresh') return json({ ok: true, next: 'captcha', captchaImage: cls.captchaImage })
        const message =
          cls.message ||
          (mode === 'sms-confirm' && smsPhase === 'captcha'
            ? '보안문자가 일치하지 않아요. 새 보안문자를 다시 입력해 주세요.'
            : '보안문자를 다시 입력해 주세요.')
        return json({ ok: false, code: 'CAPTCHA_WRONG', error: message, captchaImage: cls.captchaImage })
      }
      // cls.kind === 'sms' — 보안문자를 통과해 문자를 보냈다(다음 단계는 identityCheck)
      if (mode === 'sms-refresh') {
        await updateSession({})
        return json({ ok: false, code: 'NO_CHALLENGE', error: '보안문자를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.' }, 502)
      }
      await updateSession({ phase: 'sms', userData: cls.userData })
      console.log('[hyphen] sms sent')
      return json({ ok: true, next: 'sms' })
    }

    // ── 2) 1차: 간편인증 요청 ───────────────────────────────────────────────
    if (mode === 'start') {
      const inProgress = (): Response =>
        json({ ok: false, code: 'START_IN_PROGRESS', error: '인증 요청을 보내는 중이에요. 잠시만 기다려 주세요.' }, 409)
      if (isStartInFlight(meta, Date.now())) return inProgress()
      if (!canStartAttempt(meta)) {
        return json(
          { ok: false, code: 'TOO_MANY', error: '인증 요청이 많습니다. [대신 심평원 PDF로 올리기]를 이용하시거나 담당 설계사에게 새 링크를 요청해 주세요.' },
          429
        )
      }
      // 하이픈을 부르기 전에 자리부터 잡는다 — 읽은 startCount 가 그대로일 때만 +1(비교 후 저장).
      // 동시에 온 요청은 모두 같은 값을 읽지만, 먼저 저장한 1건만 행이 바뀌고 나머지는 0건이라 거절된다.
      const startCount = Number(meta.startCount ?? 0) + 1
      const nextMeta = { ...meta, kind: 'medical-history', consent: true, startCount, startingAt: null }
      const slotQuery = admin
        .from('health_record_requests')
        .update({ request_meta: { ...nextMeta, startingAt: new Date().toISOString() } })
        .eq('id', id)
        .eq('status', 'consented')
      const slot = await whereUnchanged(slotQuery, 'request_meta->>startCount', meta.startCount).select('id')
      if (slot.error) {
        console.error('[hyphen] start slot failed', { code: slot.error.code ?? '' })
        return json({ ok: false, error: '인증 요청을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
      }
      if (!Array.isArray(slot.data) || slot.data.length === 0) return inProgress()

      // 거래고유번호 — 1차에서 발급해 two_way 에 저장하고, 2차(confirm)는 같은 값을 재사용한다.
      const userTrNo = crypto.randomUUID()
      const call = await callHyphen(buildHyphenBody({ ...input, sdate, edate }), userTrNo)
      const cls = classifyHyphenStart(call)
      // 내가 잡은 자리(startCount)가 그대로일 때만 마무리한다 — 늦게 끝난 요청이 새 요청의 횟수·세션을 덮어쓰지 않게.
      const finishStart = (patch: Record<string, unknown>) =>
        whereUnchanged(
          admin
            .from('health_record_requests')
            .update(patch)
            .eq('id', id)
            .eq('status', 'consented')
            .eq('request_meta->>startCount', String(startCount)),
          'request_meta->>smsStartCount',
          meta.smsStartCount
        ).select('id')
      if (cls.kind === 'done') {
        // 진료내역이 이미 왔다 — 버리지 않고 바로 저장한다. 저장에 실패했을 때만 진행 중 표시를 풀어 다시 시도하게 한다.
        const res = await completeLink(cls.data)
        if (res.status >= 500) await finishStart({ request_meta: nextMeta })
        return res
      }
      if (cls.kind !== 'ok') {
        await finishStart({ request_meta: nextMeta })
        console.error('[hyphen] start failed', hyphenLogMeta(call, cls.code, cls.errCd))
        return json({ ok: false, code: cls.code, error: cls.message }, 502)
      }
      const upd = await finishStart({ request_meta: nextMeta, two_way: { step_data: cls.stepData, userTrNo } })
      if (upd.error) {
        console.error('[hyphen] start save failed', { code: upd.error.code ?? '' })
        return json({ ok: false, error: '인증 세션을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
      }
      if (!Array.isArray(upd.data) || upd.data.length === 0) {
        console.error('[hyphen] start superseded')
        return json({ ok: false, code: 'START_SUPERSEDED', error: '이 링크에서 다른 인증이 먼저 처리됐어요. 화면을 새로고침한 뒤 다시 확인해 주세요.' }, 409)
      }
      console.log('[hyphen] started')
      return json({ ok: true, stepData: cls.stepData })
    }

    // ── 3) 2차: 승인 확인 → 진료내역 수신·정규화·저장 ─────────────────────────
    // 서버에 저장된 1차 인증 세션이 있어야 한다 — 요청 본문의 step_data 만으로는 하이픈을 부르지 않는다.
    const session = (row.two_way ?? {}) as Record<string, unknown>
    const savedStepData = String(session.step_data ?? '').trim()
    if (!savedStepData) {
      return json({ ok: false, code: 'NO_STEP', error: '인증 요청이 없어요. [인증 요청]을 먼저 눌러 주세요.' }, 400)
    }
    const stepData = String(body.step_data ?? '').trim() || savedStepData
    const inProgress = (): Response =>
      json({ ok: false, code: 'CONFIRM_IN_PROGRESS', error: '인증 결과를 확인하는 중이에요. 잠시 후 다시 눌러 주세요.' }, 409)
    if (isConfirmInFlight(session, Date.now())) return inProgress()
    if (!canConfirmAttempt(session)) {
      return json(
        { ok: false, code: 'TOO_MANY', error: '확인 횟수를 모두 사용했어요. 인증 요청부터 다시 하시거나 [대신 심평원 PDF로 올리기]를 이용해 주세요.' },
        429
      )
    }
    // 1차 호출의 user-tr-no 재사용 — 저장된 값이 없거나 형식이 이상할 때만 새 UUID 를 만든다.
    const userTrNo = reuseUserTrNo(row.two_way)
    // 1차와 같은 방식으로 하이픈을 부르기 전에 자리부터 잡는다 — 읽은 세션·confirmCount 가 그대로일 때만 +1.
    // 횟수를 request_meta 가 아닌 two_way 에 두는 이유: 1차가 끝나며 request_meta 를 통째로 다시 써도 줄지 않고,
    // 새 1차 인증을 받으면 세션과 함께 0부터 다시 센다.
    const confirmCount = Number(session.confirmCount ?? 0) + 1
    const claimed = { ...session, userTrNo, confirmCount }
    const slotQuery = admin
      .from('health_record_requests')
      .update({ two_way: { ...claimed, confirmingAt: new Date().toISOString() } })
      .eq('id', id)
      .eq('status', 'consented')
    const slot = await whereUnchanged(
      whereUnchanged(slotQuery, 'two_way->>userTrNo', session.userTrNo),
      'two_way->>confirmCount',
      session.confirmCount
    ).select('id')
    if (slot.error) {
      console.error('[hyphen] confirm slot failed', { code: slot.error.code ?? '' })
      return json({ ok: false, error: '인증 확인을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    if (!Array.isArray(slot.data) || slot.data.length === 0) return inProgress()

    // 진행 중 표시를 푼다(횟수는 그대로) — 내가 잡은 자리일 때만. 늦게 끝난 확인이 새 확인·새 세션을 건드리지 않게.
    const releaseConfirm = () =>
      admin
        .from('health_record_requests')
        .update({ two_way: { ...claimed, confirmingAt: null } })
        .eq('id', id)
        .eq('status', 'consented')
        .eq('two_way->>userTrNo', userTrNo)
        .eq('two_way->>confirmCount', String(confirmCount))

    const call = await callHyphen(buildHyphenBody({ ...input, sdate, edate, stepData }), userTrNo)
    const cls = classifyHyphenResult(call)
    if (cls.kind === 'waiting') {
      await releaseConfirm()
      return json({ ok: false, code: 'WAITING', error: cls.message }, 200)
    }
    if (cls.kind === 'error') {
      await releaseConfirm()
      console.error('[hyphen] confirm failed', hyphenLogMeta(call, cls.code, cls.errCd))
      return json({ ok: false, code: cls.code, error: cls.message }, 502)
    }

    // 저장에 실패했으면 진행 중 표시를 풀어 바로 다시 확인할 수 있게 한다.
    const res = await completeLink(cls.data)
    if (res.status >= 500) await releaseConfirm()
    return res
  }

  return json({ ok: false, error: '잘못된 요청입니다.' }, 400)
}

Deno.serve((req: Request): Promise<Response> => keepAlive(handle(req)))
