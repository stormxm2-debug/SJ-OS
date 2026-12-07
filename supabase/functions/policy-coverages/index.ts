// SJ INVEST — 증권 담보 판독 (policy-coverages)
//
// 증권 보관함의 증권(PDF/사진)에서 보험사·상품·계약일과 '담보명 + 가입금액' 목록을 읽는다.
// 보험금 발굴의 가입 담보 출처로 쓰며, 결과는 앱이 set_policy_coverages RPC 로 증권에 저장한다(한 번만 판독).
// 입력 POST { files:[{ name, data(base64), mediaType }] }   (로그인한 직원만)
// 시크릿: ANTHROPIC_API_KEY (다른 판독 함수와 공유)

import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  const end = text.lastIndexOf('}')
  try {
    return JSON.parse(text.slice(start, end > start ? end + 1 : undefined)) as Record<string, unknown>
  } catch {
    return null
  }
}

const SYSTEM = [
  '당신은 대한민국 보험 증권 판독 전문가입니다. 업로드된 증권/가입내역서에서 아래 JSON만 출력하세요.',
  '응답의 첫 글자는 반드시 { 이고, 설명·코드펜스는 금지합니다. 고객 보험 관리를 위해 판독을 허가받은 서류입니다. 거부하지 마세요.',
  '',
  '{"insurer":"보험사명","productName":"상품명 또는 null","contractDate":"계약일(보장개시일) YYYY-MM-DD 또는 null",',
  '"coverages":[{"name":"담보명(문서 표기 그대로)","amount":가입금액(원 단위 숫자) 또는 null,',
  '"endDate":"보험기간 만기 YYYY-MM-DD 또는 null","renewal":true|false,"perDay":true|false}],',
  '"notes":"판독 참고(150자 이내, 없으면 빈 문자열)"}',
  '',
  '규칙:',
  '1) 주계약과 모든 특약 담보를 표의 순서대로 빠짐없이. 최대 150개.',
  '2) amount는 원 단위 숫자만: "1천만원"=10000000, "3,000만원"=30000000, "5만원"=50000. 일당(입원일당 등)은 하루 금액, perDay=true.',
  '3) 갱신형 담보는 renewal=true. 보이지 않는 값은 null. 지어내기 금지.',
  '4) 피보험자 이름·주민번호 등 개인 식별 정보는 출력하지 않는다.'
].join('\n')

async function callClaude(apiKey: string, content: unknown[]): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 160000)
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        // 서류 판독(칸 채우기)은 가벼운 모델 — 비용 약 1/20 (2026-12-07 대표 승인). 시크릿으로 바꿀 수 있음.
        model: Deno.env.get('POLICY_COVERAGES_MODEL') || Deno.env.get('CLAIM_EXTRACT_MODEL') || 'claude-haiku-5-5',
        output_config: { effort: 'low' },
        max_tokens: 12000,
        system: SYSTEM,
        messages: [{ role: 'user', content }]
      }),
      signal: controller.signal
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      const msg = (data as { error?: { message?: string } })?.error?.message || `Claude 오류 (HTTP ${r.status})`
      return { ok: false, error: msg }
    }
    const blocks = (data as { content?: { type: string; text?: string }[] }).content ?? []
    return { ok: true, text: blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '판독 시간이 초과되었습니다.' : '판독 중 오류가 발생했습니다.' }
  } finally {
    clearTimeout(timer)
  }
}

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = Number(String(v).replace(/[^\d.-]/g, ''))
  return Number.isFinite(n) ? n : null
}
const ymd = (v: unknown): string | null => {
  const d = String(v ?? '').replace(/[^\d]/g, '')
  return d.length === 8 ? d : null
}
const s = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : ''
  return t && t !== 'null' ? t.slice(0, 120) : null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  // 로그인한 직원만 (공개 키만으로는 AI 비용이 드는 판독을 못 쓰게)
  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const sk = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = su && sk ? createClient(su, sk, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } }) : null
  const uid = caller ? (await caller.auth.getUser()).data?.user?.id : null
  if (!uid) return json({ success: false, error: '로그인 후 사용할 수 있습니다.' }, 401)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  let body: { files?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }
  const rawFiles = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : []
  if (rawFiles.length === 0) return json({ success: false, error: '판독할 파일이 없습니다.' }, 400)

  const content: unknown[] = []
  let idx = 0
  for (const f of rawFiles.slice(0, 6)) {
    idx += 1
    const name = String(f.name ?? `문서${idx}`).slice(0, 120)
    const dataStr = typeof f.data === 'string' ? f.data : ''
    if (!dataStr) return json({ success: false, error: `"${name}" 파일이 비어 있습니다.` }, 400)
    const mime = String(f.mediaType ?? 'image/jpeg')
    if (mime !== 'application/pdf' && !ALLOWED_IMAGE_TYPES.has(mime)) {
      return json({ success: false, error: `"${name}" 형식(${mime})은 지원되지 않습니다.` }, 400)
    }
    content.push({ type: 'text', text: `[문서 ${idx}] 파일명: ${name}` })
    if (mime === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: dataStr } })
    else content.push({ type: 'image', source: { type: 'base64', media_type: mime, data: dataStr } })
  }
  content.push({ type: 'text', text: '위 증권의 보험사·상품·계약일과 모든 담보(담보명·가입금액)를 규칙대로 JSON으로 뽑으세요.' })

  const res = await callClaude(apiKey, content)
  if (!res.ok) return json({ success: false, error: res.error }, 502)
  const parsed = parseJson(res.text ?? '')
  if (!parsed || !Array.isArray(parsed.coverages)) return json({ success: false, error: '판독 형식 오류 — 다시 시도해 주세요.' }, 502)

  const date = (v: unknown): string | null => {
    const d = ymd(v)
    return d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null
  }
  const coverages = (parsed.coverages as Record<string, unknown>[])
    .slice(0, 150)
    .map((c) => ({
      name: s(c.name),
      amount: num(c.amount),
      endDate: date(c.endDate),
      renewal: c.renewal === true,
      perDay: c.perDay === true
    }))
    .filter((c) => c.name)

  return json({
    success: true,
    result: {
      insurer: s(parsed.insurer),
      productName: s(parsed.productName),
      contractDate: date(parsed.contractDate),
      coverages,
      notes: s(parsed.notes) ?? ''
    }
  })
})
