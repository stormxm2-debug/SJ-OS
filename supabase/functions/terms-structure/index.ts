// SJ INVEST — 약관 구조화 판독 (terms-structure)
//
// 약관 보관함 등록 시 약관(PDF/사진)을 담보별로 정독해, 기존 요약 필드(coverage·clause·payRule·exclusions)에 더해
// 보험금 발굴이 계산에 쓰는 구조화 값(종류·면책일수·감액·지급비율·일수한도)을 돌려준다.
// 기존 claim-expert digest 의 상위호환 — 청구비서는 같은 summary.clauses 를 그대로 읽는다.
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
  '당신은 대한민국 보험 약관 분석 전문가입니다. 첨부된 약관을 정독해 담보별 조항을 아래 JSON으로만 답하세요.',
  '응답의 첫 글자는 반드시 { 이고, 설명·코드펜스는 금지합니다. 보험금 청구 검토에 쓰이므로 정확성이 최우선입니다.',
  '',
  '{"insurer":"보험사명","productName":"상품명(문서 표기 그대로)","clauses":[',
  '{"coverage":"담보/특약명","clause":"조항 번호+제목","payRule":"지급 조건·금액 규칙 요약(80자 이내)","exclusions":"면책·감액 핵심(80자 이내) 또는 null",',
  '"kind":"진단|수술|입원일당|실손|기타","waitingDays":면책(대기)일수 숫자 또는 null,',
  '"reductionDays":감액기간 일수 또는 null,"reductionPercent":감액기간 지급률(50=50%) 또는 null,',
  '"payoutRatio":가입금액 대비 지급비율(전액=1, 50%=0.5) 또는 null,"limitDays":일당 지급 일수한도 또는 null}],',
  '"notes":"공통 면책·감액·기타 중요사항(200자 이내)"}',
  '',
  '규칙:',
  '1) 문서에 보이는 모든 담보의 지급사유 조항을 포함. 조항 번호는 바꾸지 말 것.',
  '2) 숫자 값은 약관 문구에 명시된 경우에만. 예: "보장개시일은 계약일부터 90일이 지난 날의 다음날" → waitingDays 90.',
  '   "1년 미만 진단 시 50% 지급" → reductionDays 365, reductionPercent 50. "가입금액을 지급" → payoutRatio 1.',
  '   면책이 없다고 명시되거나 상해 담보처럼 면책 조항이 없으면 waitingDays 0. 판단이 안 되면 null(추측 금지).',
  '3) 종별 차등(1~5종 수술 등)·실손처럼 비율 하나로 정할 수 없으면 payoutRatio null.',
  '4) 수술분류표가 보이면 종별로 coverage="수술분류표 N종" 항목을 만들어 대표 수술을 payRule에 담는다.',
  '5) 지어내기 금지. 모두 한국어.'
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
        model: Deno.env.get('TERMS_STRUCTURE_MODEL') || Deno.env.get('CLAIM_EXTRACT_MODEL') || 'claude-haiku-5-5',
        output_config: { effort: 'low' },
        max_tokens: 16000,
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
  for (const f of rawFiles.slice(0, 1)) {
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
  content.push({ type: 'text', text: '위 약관을 정독해 담보별 조항과 구조화 값을 규칙대로 JSON으로 작성하세요.' })

  const res = await callClaude(apiKey, content)
  if (!res.ok) return json({ success: false, error: res.error }, 502)
  const parsed = parseJson(res.text ?? '')
  if (!parsed || !Array.isArray(parsed.clauses)) return json({ success: false, error: '약관 판독 형식 오류 — 다시 시도해 주세요.' }, 502)

  const KINDS = new Set(['진단', '수술', '입원일당', '실손', '기타'])
  const days = (v: unknown): number | null => {
    const n = num(v)
    return n != null && n >= 0 && n <= 3650 ? Math.round(n) : null
  }
  const clauses = (parsed.clauses as Record<string, unknown>[])
    .slice(0, 200)
    .map((c) => {
      const pct = num(c.reductionPercent)
      const ratio = num(c.payoutRatio)
      const kind = s(c.kind)
      return {
        coverage: s(c.coverage),
        clause: s(c.clause),
        payRule: s(c.payRule),
        exclusions: s(c.exclusions),
        kind: kind && KINDS.has(kind) ? kind : null,
        waitingDays: days(c.waitingDays),
        reductionDays: days(c.reductionDays),
        reductionPercent: pct != null && pct > 0 && pct < 100 ? pct : null,
        payoutRatio: ratio != null && ratio > 0 && ratio <= 1 ? ratio : null,
        limitDays: days(c.limitDays)
      }
    })
    .filter((c) => c.coverage)

  return json({
    success: true,
    summary: { insurer: s(parsed.insurer), productName: s(parsed.productName), clauses, notes: s(parsed.notes) ?? '', structured: true }
  })
})
