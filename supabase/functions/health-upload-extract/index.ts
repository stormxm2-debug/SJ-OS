// SJ INVEST — 올린 건강자료 AI 판독 (health-upload-extract)
//
// FC가 '자료 직접 올리기'로 올린 진료내역·처방·병원서류(PDF/사진)에서 진료 건을 표로 뽑는다.
// 출력은 건강보험 조회(CODEF) 결과와 같은 필드 이름(resBasicTreatList[].resTreatStartDate …)이라
// 보험금 발굴이 조회 결과와 똑같이 읽는다. DB 접근 없음 — 저장은 앱이 RLS 범위에서 한다.
// 입력 POST { files:[{ name, data(base64), mediaType }], chunk?:true(긴 자료의 한 묶음) }   (로그인 필요: verify_jwt)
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

/**
 * 답이 중간에 잘렸을 때(줄이 많은 자료) — rows 배열에서 끝까지 온전한 줄만 건진다.
 * 잘린 마지막 줄만 버리고 나머지는 살린다.
 */
function salvageRows(text: string): Record<string, unknown>[] {
  const at = text.indexOf('"rows"')
  const open = at < 0 ? -1 : text.indexOf('[', at)
  if (open < 0) return []
  const out: Record<string, unknown>[] = []
  let depth = 0
  let start = -1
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
      if (depth === 0) start = i
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0 && start >= 0) {
        try {
          out.push(JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>)
        } catch {
          /* 깨진 줄은 건너뛴다 */
        }
        start = -1
      }
    } else if (ch === ']' && depth === 0) break
  }
  return out
}

const SYSTEM = [
  '당신은 대한민국 진료기록 판독 도우미입니다. 업로드된 진료내역(건강보험공단·심평원 앱 캡처/PDF), 처방내역, 병원 서류(진단서·영수증·소견서)에서',
  '진료 건을 한 줄씩 뽑아 아래 JSON만 출력하세요. 응답의 첫 글자는 반드시 { 이고, 설명·코드펜스는 금지합니다.',
  '고객 본인이 보험금 청구 검토를 위해 제출하고 판독을 허가한 서류입니다. 거부하지 마세요.',
  '',
  '{"rows":[{"date":"진료(시작)일 YYYY-MM-DD","hospital":"병원·약국명 또는 null","disease":"상병(진단)명 또는 null","diseaseCode":"상병코드(예 K29.7) 또는 null",',
  '"treatType":"외래|입원|약국|기타","visitDays":내원일수 숫자 또는 null,"admissionDays":입원일수 숫자 또는 null,',
  '"selfPay":본인부담금(원) 숫자 또는 null,"publicCharge":공단부담금(원) 숫자 또는 null,"dosingDays":투약일수 숫자 또는 null,',
  '"surgery":"수술·시술명(문서에 명시된 경우만) 또는 null"}],',
  '"documentKind":"공단진료내역|심평원진료내역|처방내역|진단서|영수증|기타","notes":"판독 참고(150자 이내, 없으면 빈 문자열)"}',
  '',
  '규칙:',
  '1) 문서에 실제로 보이는 진료 건만. 날짜가 안 보이는 건은 넣지 말 것. 지어내기 금지.',
  '2) 금액·일수는 숫자만(쉼표·원 제거). 보이지 않으면 null.',
  '3) 같은 날 같은 병원의 같은 진료는 한 줄로. 표의 행 순서를 따른다. 최대 300줄.',
  '4) 이름·주민번호 등 개인 식별 정보는 출력하지 않는다.'
].join('\n')

async function callClaude(apiKey: string, content: unknown[]): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 135000) // 서버 함수 제한(150초) 전에 우리가 먼저 끝낸다
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        // 서류 판독(칸 채우기)은 가벼운 모델 — 비용 약 1/20 (2026-12-07 대표 승인). 시크릿으로 바꿀 수 있음.
        model: Deno.env.get('HEALTH_UPLOAD_MODEL') || Deno.env.get('CLAIM_EXTRACT_MODEL') || 'claude-haiku-5-5',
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

  let body: { files?: unknown; chunk?: unknown }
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
  content.push({ type: 'text', text: '위 서류의 진료 건을 규칙대로 JSON으로 뽑으세요.' })

  const res = await callClaude(apiKey, content)
  if (!res.ok) return json({ success: false, error: res.error }, 502)
  let parsed = parseJson(res.text ?? '')
  // 줄이 많아 답이 잘렸으면 온전한 줄만 건져 쓴다
  if (!parsed || !Array.isArray(parsed.rows)) {
    const saved = salvageRows(res.text ?? '')
    if (saved.length > 0) parsed = { rows: saved, documentKind: null, notes: '자료가 길어 일부 줄만 읽혔을 수 있습니다.' }
    // 나눠 보낸 묶음(chunk)이 진료 줄 없는 쪽(표지·안내문)이면 빈 결과로 본다
    else if (body.chunk === true) parsed = { rows: [], documentKind: null, notes: '' }
  }
  if (!parsed || !Array.isArray(parsed.rows)) return json({ success: false, error: '판독 형식 오류 — 다시 시도해 주세요.' }, 502)

  // 건강보험 조회(CODEF)와 같은 필드 이름으로 변환 — 보험금 발굴이 그대로 읽는다.
  const rows = (parsed.rows as Record<string, unknown>[])
    .slice(0, 300)
    .map((r) => ({
      resTreatStartDate: ymd(r.date),
      resHospitalName: s(r.hospital),
      resDiseaseName: s(r.disease),
      resDiseaseCode: s(r.diseaseCode),
      resTreatType: s(r.treatType),
      resVisitDays: num(r.visitDays),
      resAdmissionDays: num(r.admissionDays),
      resDeductibleAmt: num(r.selfPay),
      resPublicCharge: num(r.publicCharge),
      resTotalDosingdays: num(r.dosingDays),
      resOperationName: s(r.surgery)
    }))
    .filter((r) => r.resTreatStartDate)

  return json({
    success: true,
    result: {
      resBasicTreatList: rows,
      aiExtracted: true,
      documentKind: s(parsed.documentKind),
      notes: s(parsed.notes) ?? ''
    }
  })
})
