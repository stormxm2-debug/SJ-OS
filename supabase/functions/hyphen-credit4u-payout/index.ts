// SJ INVEST — 하이픈(Hyphen) 한국신용정보원 '실손형 보장 지급' 자동 대조 (hyphen-credit4u-payout)
//
// 설계사(로그인)가 고객의 내보험다보여(Credit4U) 아이디·비밀번호를 입력하면
//  하이픈 POST https://api.hyphen.im/in0017000052 로 실손형 보장 지급내역을 조회해
//  정규화한 지급 목록만 돌려준다. 날짜 대조·배지 표시는 화면(credit4uPayoutMatcher.ts)에서 한다.
//
// 같은 엣지 함수에서 내보험다보여 '아이디 찾기'(in0017000779) · '비밀번호 찾기'(in0017000780) 단계 요청도 받는다.
//  - 요청 본문 action: 'payout'(기본, 없으면 payout) | 'find_id' | 'find_pw'
//  - find_id/find_pw 는 step(init → captcha → sms → (find_pw) change)과 공식 문서 필드를 그대로 받아
//    하이픈으로 넘기고, 응답의 step_data · proxy · user-tr-no 만 돌려준다(단계 사이 값은 서버에 저장하지 않는다).
//  - 성명·생년월일·성별·휴대폰번호·아이디·임시비번·새 비밀번호·보안문자/인증번호·step_data·proxy 는
//    로그·저장·오류 문구에 남기지 않는다(오류 문구에 섞여 오면 rules.ts 의 redactSecrets 로 '***' 로 가린다).
//
// 보안(엣지):
//  - 고객 아이디·비밀번호는 하이픈 요청 본문에만 쓰고 DB·로그·응답·오류 문구에 남기지 않는다.
//    오류 문구(errMsg)에 섞여 오면 rules.ts 의 redactSecrets 로 '***' 로 가린다. 저장하는 곳은 없다(DB 쓰기 없음).
//  - 하이픈 키는 Deno.env 의 HYPHEN_USER_ID · HYPHEN_HKEY (선택 HYPHEN_USE_TESTBED) 만 사용한다.
//  - 로그인한 직원만 호출할 수 있다(호출자 JWT 검증).
//  - 로그에는 상태·오류 코드·건수만 남긴다(고객 아이디·비밀번호·입력 본문·errMsg 금지).
//  - Hyphen-Gustation: 'Y' 는 HYPHEN_USE_TESTBED 가 켜져 있을 때만 보낸다(운영에서는 생략).
//  - 응답에 data.list 가 없거나 data 가 null 이면 지급 0건으로 돌려준다(추측하지 않음).
//
// Deploy (세종님 PC):
//   supabase functions deploy hyphen-credit4u-payout
//   # HYPHEN_USER_ID · HYPHEN_HKEY 는 기존 시크릿 재사용. 운영에서는 HYPHEN_USE_TESTBED 를 지운다.
//
// 새 SQL 마이그레이션 없음 — 아무것도 저장하지 않는다.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import {
  HYPHEN_CREDIT4U_URL,
  buildRecoveryRequest,
  classifyCredit4uPayout,
  classifyRecovery,
  credit4uHeaders,
  credit4uLogMeta,
  hyphenConfigError,
  isTestbedFlag,
  recoveryLogMeta,
  validateCredit4uInput
} from './rules.ts'
import type { Credit4uCallResult, RecoveryAction } from './rules.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

/** 하이픈 호출 — 응답 메타·JSON 만 돌려준다(원문 본문·키·고객 자격증명은 로그·저장하지 않는다). */
async function callHyphen(url: string, body: Record<string, unknown>, userTrNo: string): Promise<Credit4uCallResult> {
  const userId = (Deno.env.get('HYPHEN_USER_ID') ?? '').trim()
  const hkey = (Deno.env.get('HYPHEN_HKEY') ?? '').trim()
  const useTestbed = isTestbedFlag(Deno.env.get('HYPHEN_USE_TESTBED'))
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: credit4uHeaders({ userId, hkey, userTrNo, useTestbed }),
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

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST 요청만 지원합니다.' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  if (!su || !anonKey) return json({ ok: false, error: '서버 설정 오류.' }, 500)

  // 호출자 인증 — 로그인한 직원만(고객 자격증명·유료 조회 보호).
  {
    const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const caller = createClient(su, anonKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${bearer}` } }
    })
    const uid = (await caller.auth.getUser()).data?.user?.id
    if (!uid) return json({ ok: false, code: 'NEED_LOGIN', error: '로그인 후 사용할 수 있습니다.' }, 401)
  }

  const configError = hyphenConfigError({ userId: Deno.env.get('HYPHEN_USER_ID'), hkey: Deno.env.get('HYPHEN_HKEY') })
  if (configError) return json({ ok: false, code: 'HYPHEN_NOT_CONFIGURED', error: configError }, 503)

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object') throw new Error('bad')
    body = parsed as Record<string, unknown>
  } catch {
    return json({ ok: false, code: 'INPUT_INVALID', error: '요청 형식이 올바르지 않습니다.' }, 400)
  }

  const actionRaw = body.action === undefined || body.action === null || body.action === '' ? 'payout' : String(body.action).trim()
  if (actionRaw !== 'payout' && actionRaw !== 'find_id' && actionRaw !== 'find_pw') {
    return json({ ok: false, code: 'INPUT_INVALID', error: '지원하지 않는 요청입니다.' }, 400)
  }

  if (actionRaw === 'find_id' || actionRaw === 'find_pw') {
    return handleRecovery(actionRaw, body)
  }

  const v = validateCredit4uInput(body)
  if (!v.ok) return json({ ok: false, code: 'INPUT_INVALID', error: v.error }, 400)
  const input = v.value

  const userTrNo = crypto.randomUUID()
  const call = await callHyphen(HYPHEN_CREDIT4U_URL, { userId: input.userId, userPw: input.userPw }, userTrNo)
  const cls = classifyCredit4uPayout(call, { secrets: [input.userId, input.userPw] })
  if (cls.kind === 'error') {
    console.error('[credit4u] payout lookup failed', credit4uLogMeta(call, cls.code, cls.errCd))
    return json({ ok: false, code: cls.code, error: cls.message }, 502)
  }

  const testbed = isTestbedFlag(Deno.env.get('HYPHEN_USE_TESTBED'))
  console.log('[credit4u] payout lookup ok', { entryCount: cls.entryCount, detailCount: cls.detailCount, testbed })
  // 고객 아이디·비밀번호는 응답·로그 어디에도 담지 않는다 — 정규화된 지급내역만 돌려준다.
  return json({ ok: true, payouts: cls.payouts, entryCount: cls.entryCount, detailCount: cls.detailCount, testbed })
}

/**
 * 내보험다보여 아이디 찾기(in0017000779) · 비밀번호 찾기(in0017000780) — 단계별 1회 호출.
 * 받은 입력을 문서 필드만 골라 하이픈으로 넘기고, 다음 단계에 필요한 step_data · proxy · userTrNo 만 돌려준다.
 * 서버에는 아무것도 저장하지 않는다(단계 사이 값은 화면 메모리가 이어 보낸다).
 */
async function handleRecovery(action: RecoveryAction, body: Record<string, unknown>): Promise<Response> {
  const prepared = buildRecoveryRequest(action, body)
  if (!prepared.ok) return json({ ok: false, code: prepared.code, error: prepared.error }, 400)
  const prep = prepared.value

  const call = await callHyphen(prep.url, prep.body, prep.userTrNo)
  const cls = classifyRecovery(call, { action: prep.action, step: prep.step, secrets: prep.secrets })
  const testbed = isTestbedFlag(Deno.env.get('HYPHEN_USE_TESTBED'))
  if (cls.kind === 'error') {
    console.error('[credit4u] recovery failed', recoveryLogMeta(call, prep.action, prep.step, cls.code, cls.errCd))
    const retry = cls.challenge.captchaImage || cls.challenge.stepData
    return json(
      {
        ok: false,
        action: prep.action,
        step: prep.step,
        code: cls.code,
        error: cls.message,
        errCd: cls.errCd,
        userTrNo: prep.userTrNo,
        ...(retry
          ? { captchaImage: cls.challenge.captchaImage, stepData: cls.challenge.stepData, proxy: cls.challenge.proxy }
          : {})
      },
      502
    )
  }

  console.log('[credit4u] recovery ok', { action: prep.action, step: prep.step, next: prep.next, testbed })
  const out: Record<string, unknown> = {
    ok: true,
    action: prep.action,
    step: prep.step,
    next: prep.next,
    stepData: cls.stepData,
    proxy: cls.proxy,
    captchaImage: cls.captchaImage,
    userTrNo: prep.userTrNo,
    message: cls.message,
    testbed
  }
  if (cls.foundId) out.foundId = cls.foundId
  return json(out)
}

Deno.serve(handle)
