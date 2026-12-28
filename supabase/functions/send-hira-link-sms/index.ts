// SJ INVEST — 건강기록 조회 고객 링크 솔라피 자동 문자 발송 (send-hira-link-sms)
//
// POST { toPhone, url, customerName?, kind?: 'hyphen_auth' | 'pdf_upload' }
//   - 로그인한 **활성 직원**(profiles.status='active')만 호출할 수 있다.
//   - toPhone: 010 11자리(하이픈·공백 제거, +82 10 → 010). 아니면 400 PHONE_INVALID.
//   - url: 우리 사이트(https://sj-invest.pages.dev · HIRA_SMS_ALLOWED_ORIGINS)의 고객 링크
//     (?hira-auth=1 / ?hira-upload=1 + r·t)만. 임의 주소를 대신 보내 주는 오픈 릴레이(피싱 문자)를 막는다.
//   - 솔라피 POST https://api.solapi.com/messages/v4/send — 90바이트 이하면 SMS, 넘으면 LMS.
//   - 시크릿 SOLAPI_API_KEY / SOLAPI_API_SECRET / SOLAPI_SENDER_PHONE (기존 send-mms·alimtalk·send-claim-fax 와 같은 이름).
//     없으면 503 { ok:false, code:'SOLAPI_NOT_CONFIGURED', error:'솔라피 문자 발신 설정이 아직 안 돼 있어요.', missing:[키 이름만] }.
//   - 로그·응답에 받는 번호 원문·토큰·고객 이름을 남기지 않는다(번호는 끝 4자리만).
//
// PC 워커 경유 릴레이 (supabase/migrations/20261227_sms_outbox_queue.sql · src/shared/insurance/smsOutbox.ts)
//   - 솔라피 SMS API 는 발신 IP 화이트리스트를 요구한다. 엣지 함수 egress IP 가 바뀌어
//     솔라피가 IP 거절(허용되지 않은 IP · NotAllowedIP · 403 IP)을 주면, 또는 SOLAPI_RELAY_MODE=worker 이면
//     sms_outbox_queue 에 pending 1행을 넣고 HTTP 202 { ok:true, queued:true, queueId, recipientMasked } 를 돌려준다.
//     24시간 켜진 PC 워커(workers/kb-automation — 이미 화이트리스트 IP)가 3초마다 집어 솔라피로 보낸다.
//   - 대기열로 넘긴 건은 여기서 사용량 원장(staff_sms_usage_logs)을 쓰지 않는다 —
//     PC 워커의 finish_sms_outbox 가 발송 완료(sent)를 확인한 순간 정확히 1행을 남긴다(중복 집계 없음).
//   - SOLAPI_RELAY_MODE=worker 이면 엣지의 솔라피 키 유무와 관계없이 대기열로만 넣는다.
//
// Deploy: main 병합 시 자동(.github/workflows/supabase-deploy.yml — JWT 검사 켜짐).
// 규칙은 src/shared/insurance/hiraLinkSms.ts / smsOutbox.ts (화면·워커·테스트와 공용).

import { createClient } from 'jsr:@supabase/supabase-js@2'
import {
  buildHiraLinkSmsMessage,
  buildSolapiAuthHeader,
  buildSolapiSmsPayload,
  checkHiraLinkUrl,
  digitsOnly,
  LMS_MAX_BYTES,
  maskPhone,
  missingSolapiSecrets,
  normalizePhone,
  parseAllowedOrigins,
  phoneProblem,
  safeProviderError,
  smsLogMeta
} from '../../../src/shared/insurance/hiraLinkSms.ts'
import {
  buildStaffSmsUsageLog,
  resolveSmsUnitCosts,
  SMS_UNIT_COST_ENV_KEYS,
  SMS_USAGE_TABLE,
  smsUsageLogWarning
} from '../../../src/shared/insurance/smsUsage.ts'
import {
  buildSmsOutboxQueueRow,
  isSolapiIpError,
  isWorkerRelayMode,
  SMS_OUTBOX_TABLE,
  SMS_RELAY_MODE_ENV_KEY,
  smsOutboxWarning
} from '../../../src/shared/insurance/smsOutbox.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

const SOLAPI_SEND_URL = 'https://api.solapi.com/messages/v4/send'
const NOT_CONFIGURED_ERROR = '솔라피 문자 발신 설정이 아직 안 돼 있어요.'
const QUEUE_FAILED_ERROR = '문자를 보내지 못했어요. 잠시 후 다시 시도하거나 아래 [수동 모드]로 보내 주세요.'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

/** 솔라피 HMAC-SHA256 인증 헤더 (send-mms·send-claim-fax·health-record-invite 와 같은 방식). */
async function solapiAuthHeader(apiKey: string, apiSecret: string): Promise<string> {
  const date = new Date().toISOString()
  const salt = crypto.randomUUID().replaceAll('-', '')
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(apiSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(date + salt))
  const signature = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
  return buildSolapiAuthHeader({ apiKey, date, salt, signature })
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST 요청만 지원합니다.' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!su || !anonKey || !serviceKey) return json({ ok: false, error: '서버 설정 오류.' }, 500)

  // 1) 로그인(JWT) 확인
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = createClient(su, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } })
  let uid: string | undefined
  try {
    uid = (await caller.auth.getUser()).data?.user?.id
  } catch {
    uid = undefined
  }
  if (!uid) return json({ ok: false, code: 'UNAUTHORIZED', error: '로그인 후 사용할 수 있습니다.' }, 401)

  // 2) 활성 직원만 — 프로필이 없거나 상태가 active 가 아니면 거부
  const admin = createClient(su, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const profRes = await admin.from('profiles').select('role, status').eq('id', uid).maybeSingle()
  if (profRes.error) return json({ ok: false, error: '직원 정보를 확인하지 못했습니다.' }, 500)
  const prof = profRes.data as { role?: string | null; status?: string | null } | null
  if (!prof || String(prof.status ?? '') !== 'active') {
    return json({ ok: false, code: 'STAFF_INACTIVE', error: '활성 직원만 문자를 보낼 수 있습니다.' }, 403)
  }

  // 3) 요청 본문
  let body: { toPhone?: unknown; url?: unknown; customerName?: unknown; kind?: unknown }
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object') throw new Error('bad')
    body = parsed as typeof body
  } catch {
    return json({ ok: false, error: '요청 형식이 올바르지 않습니다.' }, 400)
  }

  const toRaw = String(body.toPhone ?? '')
  const toPhone = normalizePhone(toRaw)
  const phoneErr = phoneProblem(toRaw)
  if (phoneErr) return json({ ok: false, code: 'PHONE_INVALID', error: phoneErr }, 400)

  const kindRaw = body.kind === undefined || body.kind === null ? '' : String(body.kind)
  const urlCheck = checkHiraLinkUrl(String(body.url ?? ''), {
    kind: kindRaw || undefined,
    extraOrigins: parseAllowedOrigins(Deno.env.get('HIRA_SMS_ALLOWED_ORIGINS'))
  })
  if (!urlCheck.ok) return json({ ok: false, code: urlCheck.code, error: urlCheck.error }, 400)

  const customerName = String(body.customerName ?? '').slice(0, 40)

  // 4) 솔라피 설정 — 릴레이(worker) 모드가 아니면 없을 때 503 (키 "이름"만 알려 준다)
  //    SOLAPI_RELAY_MODE=worker 이면 엣지가 솔라피를 직접 부르지 않고 항상 PC 워커 대기열로 넣는다.
  const relayMode = isWorkerRelayMode(Deno.env.get(SMS_RELAY_MODE_ENV_KEY))
  const apiKey = (Deno.env.get('SOLAPI_API_KEY') ?? '').trim()
  const apiSecret = (Deno.env.get('SOLAPI_API_SECRET') ?? '').trim()
  const senderRaw = Deno.env.get('SOLAPI_SENDER_PHONE') ?? ''
  const missing = missingSolapiSecrets({ apiKey, apiSecret, senderPhone: senderRaw })
  if (!relayMode && missing.length > 0) {
    return json({ ok: false, code: 'SOLAPI_NOT_CONFIGURED', error: NOT_CONFIGURED_ERROR, missing }, 503)
  }
  const from = digitsOnly(senderRaw)

  // 5) 문자 문구 — 화면의 sms: 대체 문구와 같은 함수
  const message = buildHiraLinkSmsMessage({
    kind: urlCheck.kind,
    url: urlCheck.url,
    customerName,
    brandName: Deno.env.get('BRAND_NAME') ?? undefined
  })
  if (message.bytes > LMS_MAX_BYTES) {
    return json({ ok: false, code: 'URL_TOO_LONG', error: '링크가 너무 길어 문자로 보낼 수 없어요.' }, 400)
  }

  const logMeta = (ok: boolean, code?: string): string =>
    JSON.stringify(smsLogMeta({ kind: urlCheck.kind, toPhone, type: message.type, ok, code }))

  // 5-2) PC 워커 대기열로 넘기기 — 솔라피 IP 거절 · SOLAPI_RELAY_MODE=worker
  //      응답·로그에는 가린 번호만. 원문 번호는 대기열 행(recipient_to)에만 잠시 들어가고
  //      워커가 마감(finish_sms_outbox)하면 NULL 로 지워진다. 사용량 원장은 워커가 sent 확인 뒤 1행만 쓴다.
  const queueForWorker = async (logCode: string): Promise<Response> => {
    const row = buildSmsOutboxQueueRow({
      staffId: uid as string,
      linkId: urlCheck.requestId,
      linkKind: urlCheck.kind,
      toPhone,
      messageText: message.text,
      msgType: message.type
    })
    if (!row) {
      console.error('[send-hira-link-sms]', logMeta(false, 'SMS_QUEUE_INVALID'))
      return json({ ok: false, code: 'SMS_QUEUE_FAILED', error: QUEUE_FAILED_ERROR }, 502)
    }
    let queueId = ''
    try {
      const ins = (await admin.from(SMS_OUTBOX_TABLE).insert(row).select('id').maybeSingle()) as {
        data?: { id?: unknown } | null
        error?: unknown
      }
      if (ins?.error || !ins?.data?.id) {
        console.warn('[send-hira-link-sms] queue_insert_failed', JSON.stringify(smsOutboxWarning(ins?.error)))
        return json({ ok: false, code: 'SMS_QUEUE_FAILED', error: QUEUE_FAILED_ERROR }, 502)
      }
      queueId = String(ins.data.id)
    } catch (e) {
      console.warn('[send-hira-link-sms] queue_insert_failed', JSON.stringify(smsOutboxWarning(e)))
      return json({ ok: false, code: 'SMS_QUEUE_FAILED', error: QUEUE_FAILED_ERROR }, 502)
    }
    const masked = maskPhone(toPhone)
    const queuedMeta = JSON.stringify({
      ...smsLogMeta({ kind: urlCheck.kind, toPhone, type: message.type, ok: true, code: logCode }),
      queued: true,
      queueId
    })
    console.log('[send-hira-link-sms]', queuedMeta)
    return json(
      { ok: true, queued: true, queueId, recipientMasked: masked, maskedPhone: masked, kind: urlCheck.kind, type: message.type },
      202
    )
  }

  if (relayMode) return await queueForWorker('SOLAPI_RELAY_QUEUED')

  // 6) 솔라피 발송
  const auth = await solapiAuthHeader(apiKey, apiSecret)
  const payload = buildSolapiSmsPayload({ to: toPhone, from, text: message.text, type: message.type, subject: message.subject })
  let res: Response
  try {
    res = await fetch(SOLAPI_SEND_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify(payload)
    })
  } catch {
    console.error('[send-hira-link-sms]', logMeta(false, 'SOLAPI_NETWORK'))
    return json({ ok: false, code: 'SOLAPI_SEND_FAILED', uncertain: true, error: '문자를 보내지 못했어요. 잠시 후 다시 시도해 주세요.' }, 502)
  }

  const data = (await res.json().catch(() => null)) as {
    messageId?: unknown
    groupId?: unknown
    errorMessage?: unknown
    message?: unknown
    errorCode?: unknown
    code?: unknown
  } | null

  if (!res.ok || !data) {
    const rawMsg = String(data?.errorMessage ?? data?.message ?? '').trim()
    const providerText = [rawMsg, data?.errorCode, data?.code]
      .filter((x) => typeof x === 'string' && x.trim() !== '')
      .map(String)
      .join(' ')
    // 발신 IP 화이트리스트 거절 — PC 워커(화이트리스트 IP) 대기열로 넘긴다.
    if (isSolapiIpError(res.status, providerText)) {
      console.warn('[send-hira-link-sms] solapi_ip_rejected_relay', logMeta(false, 'SOLAPI_IP_REJECTED'))
      return await queueForWorker('SOLAPI_IP_REJECTED_QUEUED')
    }
    const err = rawMsg ? safeProviderError(rawMsg, toPhone) : `솔라피 문자 발송 실패 (HTTP ${res.status})`
    console.error('[send-hira-link-sms]', logMeta(false, 'SOLAPI_ERROR'))
    return json({ ok: false, code: 'SOLAPI_SEND_FAILED', error: err, providerStatus: res.status }, 502)
  }

  const providerId =
    typeof data.messageId === 'string' ? data.messageId : typeof data.groupId === 'string' ? data.groupId : ''
  if (!providerId) {
    console.error('[send-hira-link-sms]', logMeta(false, 'SOLAPI_NO_RECEIPT'))
    return json(
      { ok: false, code: 'SOLAPI_SEND_FAILED', uncertain: true, error: '문자 발송 결과를 확인하지 못했어요. 문자 앱에서 직접 보내 주세요.' },
      502
    )
  }

  // 7) 사용량 원장 1행 — 발송 성공 뒤 service_role 로 best-effort 기록.
  //    표 미적용·insert 실패해도 이미 나간 문자 응답은 성공 그대로 돌려준다(깨끗한 경고 한 줄만).
  const costs = resolveSmsUnitCosts({
    sms: Deno.env.get(SMS_UNIT_COST_ENV_KEYS.SMS),
    lms: Deno.env.get(SMS_UNIT_COST_ENV_KEYS.LMS)
  })
  const usageRow = buildStaffSmsUsageLog({
    staffId: uid,
    kind: urlCheck.kind,
    msgType: message.type,
    toPhone,
    providerMessageId: providerId,
    costs
  })
  if (usageRow) {
    try {
      const logRes = await admin.from(SMS_USAGE_TABLE).insert(usageRow)
      if (logRes?.error) console.warn('[send-hira-link-sms] usage_log_failed', JSON.stringify(smsUsageLogWarning(logRes.error)))
    } catch (e) {
      console.warn('[send-hira-link-sms] usage_log_failed', JSON.stringify(smsUsageLogWarning(e)))
    }
  } else {
    console.warn('[send-hira-link-sms] usage_log_skipped', JSON.stringify({ reason: 'INVALID_ROW' }))
  }

  console.log('[send-hira-link-sms]', logMeta(true))
  return json({ ok: true, kind: urlCheck.kind, maskedPhone: maskPhone(toPhone), messageId: providerId, type: message.type })
})
