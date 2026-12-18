// SJ INVEST — 보장분석표(가입내역) 판독 (policy-list-extract)
//
// 생명보험사는 증권 PDF를 내려받을 수 없어, KB 보장분석표의 '가입시기'처럼 고객의 보험 계약 목록이
// 나온 자료(PDF/사진)에서 계약별 보험사·상품명·가입일만 읽는다. 면책 알람은 앱이 직원 확인 후 건다.
// DB 접근 없음. 입력 POST { files:[{ name, data(base64), mediaType }] }  (로그인 필요)
// 출력 { success, contracts:[{ insurer, productName, startDate }] }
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

/** 답이 깨지거나 잘려도 온전한 계약 줄은 건진다 */
function contractsOf(text: string): Record<string, unknown>[] {
  const start = text.indexOf('{')
  if (start >= 0) {
    try {
      const obj = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)) as { contracts?: unknown }
      if (Array.isArray(obj.contracts)) return obj.contracts as Record<string, unknown>[]
    } catch {
      /* 아래에서 줄 단위로 건진다 */
    }
  }
  const at = text.indexOf('"contracts"')
  const open = at < 0 ? -1 : text.indexOf('[', at)
  if (open < 0) return []
  const out: Record<string, unknown>[] = []
  let depth = 0
  let from = -1
  let inStr = false
  let esc = false
  for (let i = open + 1; i < text.length; i += 1) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') {
      if (depth === 0) from = i
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0 && from >= 0) {
        try {
          out.push(JSON.parse(text.slice(from, i + 1)) as Record<string, unknown>)
        } catch {
          /* 깨진 줄은 건너뛴다 */
        }
        from = -1
      }
    } else if (ch === ']' && depth === 0) break
  }
  return out
}

const SYSTEM = [
  '당신은 대한민국 보험 보장분석표 판독 도우미입니다. 업로드된 자료(보장분석표의 가입시기·가입내역·계약현황 표)에서',
  '고객이 가입한 보험 계약을 한 줄씩 뽑아 아래 JSON만 출력하세요. 응답의 첫 글자는 반드시 { 이고, 설명·코드펜스는 금지합니다.',
  '고객 본인이 보험 관리를 위해 제출하고 판독을 허가한 자료입니다. 거부하지 마세요.',
  '',
  '{"contracts":[{"insurer":"보험사명(표기 그대로)","productName":"상품명 또는 null","startDate":"가입일(계약일) — 일까지 보이면 YYYY-MM-DD, 연·월만 보이면 YYYY-MM, 안 보이면 null"}]}',
  '',
  '규칙:',
  '1) 표에 실제로 보이는 계약만. 계약 하나가 한 줄. 같은 계약이 여러 표에 반복되면 한 번만.',
  '2) 가입일은 문서 표기 그대로 읽는다. 일(日)이 안 보이면 지어내지 말고 YYYY-MM 까지만.',
  '3) 담보·보장금액·보험료는 읽지 않는다. 합계 줄·안내문은 계약이 아니다.',
  '4) 이름·주민번호 등 개인 식별 정보는 출력하지 않는다. 계약이 하나도 없으면 contracts 는 빈 배열.'
].join('\n')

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
  if (!apiKey) return json({ success: false, error: 'AI 판독 기능이 아직 켜지지 않았습니다(서버 키 미설정).' }, 503)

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
    if (mime !== 'application/pdf' && !ALLOWED_IMAGE_TYPES.has(mime)) return json({ success: false, error: `"${name}" 형식(${mime})은 지원되지 않습니다.` }, 400)
    content.push({ type: 'text', text: `[문서 ${idx}] 파일명: ${name}` })
    if (mime === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: dataStr } })
    else content.push({ type: 'image', source: { type: 'base64', media_type: mime, data: dataStr } })
  }
  content.push({ type: 'text', text: '위 자료에서 가입한 보험 계약 목록을 규칙대로 JSON으로 뽑으세요.' })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 135000) // 서버 함수 제한(150초) 전에 먼저 끝낸다
  let text = ''
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: Deno.env.get('POLICY_LIST_MODEL') || Deno.env.get('CLAIM_EXTRACT_MODEL') || 'claude-haiku-5-5',
        output_config: { effort: 'low' },
        max_tokens: 8000,
        system: SYSTEM,
        messages: [{ role: 'user', content }]
      }),
      signal: controller.signal
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) return json({ success: false, error: (data as { error?: { message?: string } })?.error?.message || `AI 오류 (HTTP ${r.status})` }, 502)
    const blocks = (data as { content?: { type: string; text?: string }[] }).content ?? []
    text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return json({ success: false, error: aborted ? '자료가 길어 판독 시간이 초과되었습니다. 가입시기 표가 있는 쪽만 올려 주세요.' : '판독 중 오류가 발생했습니다.' }, 502)
  } finally {
    clearTimeout(timer)
  }

  const str = (v: unknown, max: number): string | null => {
    const t = typeof v === 'string' ? v.trim() : ''
    return t && t !== 'null' ? t.slice(0, max) : null
  }
  const contracts = contractsOf(text)
    .slice(0, 80)
    .map((c) => ({ insurer: str(c.insurer, 40), productName: str(c.productName, 100), startDate: str(c.startDate, 20) }))
    .filter((c) => c.insurer || c.productName)

  return json({ success: true, contracts })
})
