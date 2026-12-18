// SJ INVEST — 가입제안서 담보별 보장 조건 읽기 (proposal-terms, Claude 기반) — 약관 비교 2단계
//
// 입력: { coverages: [{ key, label, companies: [{ company, name, term, text }] }] }
//   text = 제안서의 '보장내용' 설명 문구 중 그 담보 부분(최대 450자). 화면에서 고객 이름·주민번호·전화·나이를 가린 뒤 보낸다.
//   제안서 전체·파일명은 받지 않는다.
// 출력: { success, items: [{ key, companies: [{ company, scope, reduction, waiting, limit }], diff }] }
// 키는 ANTHROPIC_API_KEY 시크릿. 요청 내용은 메모리에서만 처리되고 저장·로그하지 않는다.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const SYSTEM_PROMPT = [
  '당신은 대한민국 보험 설계사를 돕는 약관 분석가입니다.',
  '입력은 여러 보험사 가입제안서에서 같은 자리 담보의 설명 문구를 뽑은 것입니다(담보마다 회사별로).',
  '회사마다 아래 네 가지를 짧게 정리하고, 담보마다 회사끼리 다른 점을 한 줄로 적으세요.',
  '- scope: 무엇을 보장하는지(지급 사유·보장 범위). 예: "뇌출혈만 보장, 뇌경색 제외" (40자 이내)',
  '- reduction: 감액 조건. 예: "1년 미만 50% 지급" (30자 이내)',
  '- waiting: 면책(보장 개시 전) 기간. 예: "90일 면책" (30자 이내)',
  '- limit: 지급 횟수·한도. 예: "최초 1회", "연 1회" (30자 이내)',
  '- diff: 회사끼리 보장 범위·조건에서 실제로 다른 점 한 줄(70자 이내). 차이가 없거나 판단할 수 없으면 빈 문자열.',
  '',
  '규칙:',
  '1) 입력 문구에 적힌 내용만 씁니다. 적혀 있지 않으면 그 칸은 빈 문자열입니다. 추측·일반 상식으로 채우지 마세요.',
  '2) 문구가 비어 있는 회사도 결과에 넣되 네 칸을 모두 빈 문자열로 둡니다.',
  '3) key 와 company 는 입력 그대로 씁니다.',
  '4) 쉬운 한국어, 짧게. 비방·과장 금지.'
].join('\n')

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          companies: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                company: { type: 'string' },
                scope: { type: 'string' },
                reduction: { type: 'string' },
                waiting: { type: 'string' },
                limit: { type: 'string' }
              },
              required: ['company', 'scope', 'reduction', 'waiting', 'limit'],
              additionalProperties: false
            }
          },
          diff: { type: 'string' }
        },
        required: ['key', 'companies', 'diff'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
}

const clip = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

// 혹시 화면에서 못 가린 개인정보가 있으면 한 번 더 가린다.
const scrub = (s: string): string =>
  s
    .replace(/\d{6}\s*-?\s*[1-4]\d{6}/g, '******-*******')
    .replace(/01[016789]\s*-?\s*\d{3,4}\s*-?\s*\d{4}/g, '***-****-****')

function buildUserText(body: Record<string, unknown>): string | null {
  const coverages = (Array.isArray(body.coverages) ? body.coverages : []).slice(0, 25) as Record<string, unknown>[]
  const parts: string[] = []
  for (const cov of coverages) {
    const companies = (Array.isArray(cov.companies) ? cov.companies : []).slice(0, 8) as Record<string, unknown>[]
    if (!companies.length) continue
    const lines = [`### key=${clip(cov.key, 200)} | 담보: ${clip(cov.label, 60)}`]
    for (const c of companies) {
      lines.push(`- 회사: ${clip(c.company, 40)} | 담보명: ${clip(c.name, 120)} | 납기·만기: ${clip(c.term, 40)}`)
      lines.push(`  설명 문구: ${scrub(clip(c.text, 500)) || '(없음)'}`)
    }
    parts.push(lines.join('\n'))
  }
  return parts.length ? parts.join('\n\n').slice(0, 40000) : null
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST 요청만 지원합니다.' }, 405)

  // 호출자 인증 — 로그인한 직원만 (AI 무단 사용·요금 남용 차단).
  {
    const su = Deno.env.get('SUPABASE_URL') ?? ''
    const sk = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const caller = su && sk ? createClient(su, sk, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } }) : null
    const uid = caller ? (await caller.auth.getUser()).data?.user?.id : null
    if (!uid) return json({ success: false, error: '로그인 후 사용할 수 있습니다.' }, 401)
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '요청 형식이 올바르지 않습니다.' }, 400)
  }
  const userText = buildUserText(body)
  if (!userText) return json({ success: false, error: '읽을 담보 설명이 없습니다.' }, 400)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 85000)
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        // 안전 분류로 거절되면 서버가 다른 모델로 이어서 처리한다
        'anthropic-beta': 'server-side-fallback-2026-07-01'
      },
      body: JSON.stringify({
        model: Deno.env.get('PROPOSAL_TERMS_MODEL') || 'claude-opus-5-5',
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        fallbacks: 'default',
        messages: [{ role: 'user', content: userText }]
      }),
      signal: controller.signal
    })
    const data = (await r.json().catch(() => ({}))) as {
      error?: { message?: string }
      stop_reason?: string
      content?: { type: string; text?: string }[]
    }
    if (!r.ok) return json({ success: false, error: data?.error?.message || `Claude 오류 (HTTP ${r.status})` }, 502)
    if (data.stop_reason === 'refusal') return json({ success: false, error: 'AI가 이 요청을 처리하지 않았습니다. 다시 시도해 주세요.' }, 502)
    if (data.stop_reason === 'max_tokens') return json({ success: false, error: '담보가 너무 많습니다. 담보 수를 줄여 다시 시도해 주세요.' }, 502)
    const text = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    let parsed: { items?: unknown[] }
    try {
      parsed = JSON.parse(text)
    } catch {
      return json({ success: false, error: 'AI 응답 형식 오류 — 다시 시도해 주세요.' }, 502)
    }
    const items = (Array.isArray(parsed.items) ? parsed.items : []).slice(0, 25).map((raw) => {
      const it = (raw ?? {}) as Record<string, unknown>
      const companies = (Array.isArray(it.companies) ? it.companies : []).slice(0, 8).map((c) => {
        const o = (c ?? {}) as Record<string, unknown>
        return { company: clip(o.company, 40), scope: clip(o.scope, 80), reduction: clip(o.reduction, 50), waiting: clip(o.waiting, 50), limit: clip(o.limit, 50) }
      })
      return { key: clip(it.key, 200), companies, diff: clip(it.diff, 140) }
    })
    return json({ success: true, items })
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return json({ success: false, error: aborted ? '시간이 초과되었습니다. 다시 시도해 주세요.' : 'AI 조건 읽기 중 오류가 발생했습니다.' }, aborted ? 504 : 502)
  } finally {
    clearTimeout(timer)
  }
})
