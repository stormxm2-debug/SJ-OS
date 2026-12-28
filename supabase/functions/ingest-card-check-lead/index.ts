// SJ INVEST — 지점장 명함 QR '1분 무료체크' 응답 수신 (ingest-card-check-lead)
//
// 통합 구글 시트 'SJ-INVEST-팀-1분무료체크-통합응답'(docs/card-check-apps-script.gs)이
// 새 응답 1건(실시간) 또는 쌓인 행 배열(백필)을 여기로 POST 한다.
//
// 인증: 로그인 JWT 가 아니라 웹훅 토큰 — 헤더 x-webhook-token 또는 Authorization: Bearer <token>.
//   환경변수(Edge Function 시크릿) CARD_CHECK_WEBHOOK_TOKEN 과 상수 시간 비교(SHA-256 해시 후 XOR).
//   · CARD_CHECK_WEBHOOK_TOKEN 미설정 → 503
//   · 토큰 없음/불일치           → 401
//   ⚠ 이 함수는 로그인 없이 불러야 하므로 배포 설정 Verify JWT 를 꺼야 한다(verify_jwt = false).
//
// 입력 (단건 또는 배열, 또는 { leads: [...] }):
//   { formId?, sheetTab: '오창연', submittedAt: '2026-12-28T20:05:12+09:00', rowNumber?,
//     customerName?, customerPhone?,
//     answers: { q1: '예', q1Detail: '5,000만원', ..., q12: '아니요', freeText, consent } }
//   answers 는 21칸 배열 · { items, freeText, consent } 로 와도 정규화한다.
//
// 저장: public.card_check_leads 에 source_key(={form_id}:{submitted_at ISO}) 기준 멱등 upsert.
//   같은 응답이 다시 와도(재전송·백필 재실행) 이미 있으면 건너뛴다 — 화면의 상태·메모를 덮지 않는다.
// 응답: { ok: true, inserted, skipped }
//
// 서버 쓰기는 service_role 로 수행(RLS 우회). 이 파일에 비밀값 없음.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import {
  CARD_CHECK_BATCH_LIMIT,
  CARD_CHECK_LEADS_TABLE,
  CARD_CHECK_WEBHOOK_TOKEN_ENV,
  CARD_CHECK_WEBHOOK_TOKEN_HEADER,
  extractCardCheckWebhookToken,
  normalizeCardCheckLead,
  verifyCardCheckWebhookToken,
  type CardCheckLeadInsert
} from '../../../src/shared/insurance/cardCheckLeads.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': `authorization, x-client-info, apikey, content-type, ${CARD_CHECK_WEBHOOK_TOKEN_HEADER}`,
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

/** 단건 · 배열(백필) · { leads: [...] } 모두 받는다. 객체·배열이 아니면 null. */
function toInputList(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>
    if (Array.isArray(rec.leads)) return rec.leads
    return [body]
  }
  return null
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)

  const expectedToken = (Deno.env.get(CARD_CHECK_WEBHOOK_TOKEN_ENV) ?? '').trim()
  if (!expectedToken) return json({ ok: false, error: 'webhook token not configured' }, 503)

  const providedToken = extractCardCheckWebhookToken(req.headers)
  if (!(await verifyCardCheckWebhookToken(providedToken, expectedToken))) {
    return json({ ok: false, error: 'unauthorized' }, 401)
  }

  // 요청 본문 먼저 소비 — 인증 뒤 어떤 저장을 하기 전에 통째로 읽는다.
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad request' }, 400)
  }

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !serviceKey) return json({ ok: false, error: 'server not configured' }, 503)

  const inputs = toInputList(body)
  if (inputs === null) return json({ ok: false, error: 'bad request' }, 400)
  if (inputs.length > CARD_CHECK_BATCH_LIMIT) return json({ ok: false, error: 'too many' }, 413)

  const nowIso = new Date().toISOString()
  const byKey = new Map<string, CardCheckLeadInsert>()
  let invalid = 0
  let duplicates = 0
  for (const input of inputs) {
    const row = normalizeCardCheckLead(input, { nowIso })
    if (!row) {
      invalid += 1
      continue
    }
    if (byKey.has(row.source_key)) {
      duplicates += 1
      continue
    }
    byKey.set(row.source_key, row)
  }
  const rows = [...byKey.values()]

  let inserted = 0
  if (rows.length > 0) {
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data, error } = await admin
      .from(CARD_CHECK_LEADS_TABLE)
      .upsert(rows, { onConflict: 'source_key', ignoreDuplicates: true })
      .select('id')
    if (error) {
      // 고객 정보·토큰은 로그에 남기지 않는다 — 코드와 건수만.
      console.error(
        '[ingest-card-check-lead] save failed',
        JSON.stringify({ code: (error as { code?: unknown }).code ?? null, count: rows.length })
      )
      return json({ ok: false, error: 'save failed' }, 502)
    }
    inserted = Array.isArray(data) ? data.length : 0
  }

  const skipped = invalid + duplicates + (rows.length - inserted)
  // 건수만 기록 (이름·번호·문항 응답 없음).
  console.log('[ingest-card-check-lead]', JSON.stringify({ received: inputs.length, inserted, skipped }))
  return json({ ok: true, inserted, skipped })
})
