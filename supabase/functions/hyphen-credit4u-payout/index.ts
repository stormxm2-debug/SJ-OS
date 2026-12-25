// SJ INVEST — 하이픈(Hyphen) 한국신용정보원 '실손형 보장 지급' 자동 대조 (hyphen-credit4u-payout)
//
// 설계사(로그인)가 고객의 내보험다보여(Credit4U) 아이디·비밀번호를 입력하면
//  하이픈 POST https://api.hyphen.im/in0017000052 로 실손형 보장 지급내역을 조회해
//  정규화한 지급 목록만 돌려준다. 날짜 대조·배지 표시는 화면(credit4uPayoutMatcher.ts)에서 한다.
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
  classifyCredit4uPayout,
  credit4uHeaders,
  credit4uLogMeta,
  hyphenConfigError,
  isTestbedFlag,
  validateCredit4uInput
} from './rules.ts'
import type { Credit4uCallResult } from './rules.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

/** 하이픈 호출 — 응답 메타·JSON 만 돌려준다(원문 본문·키·고객 자격증명은 로그·저장하지 않는다). */
async function callHyphen(body: { userId: string; userPw: string }, userTrNo: string): Promise<Credit4uCallResult> {
  const userId = (Deno.env.get('HYPHEN_USER_ID') ?? '').trim()
  const hkey = (Deno.env.get('HYPHEN_HKEY') ?? '').trim()
  const useTestbed = isTestbedFlag(Deno.env.get('HYPHEN_USE_TESTBED'))
  try {
    const res = await fetch(HYPHEN_CREDIT4U_URL, {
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

  const v = validateCredit4uInput(body)
  if (!v.ok) return json({ ok: false, code: 'INPUT_INVALID', error: v.error }, 400)
  const input = v.value

  const userTrNo = crypto.randomUUID()
  const call = await callHyphen(input, userTrNo)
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

Deno.serve(handle)
