// SJ INVEST — 보장분석 담보 추출 (coverage-extract)
//
// 가입제안서/증권(PDF·사진)에서 담보별 "가입금액"을 뽑아 보장분석 이전이후 표에 쓴다.
// 각 담보를 고정 카테고리로 분류하고 금액을 만원 단위 숫자로 정규화한다.
// 보장분석 화면에서 호출(로그인 필요). DB 접근 없음. 시크릿: ANTHROPIC_API_KEY.
// 입력 POST { files:[{ name, data(base64), mediaType }] }
// 출력 { success, result:{ insurer, product, monthlyPremium, items:[{category,label,amountManwon,amountText,premium}] } }

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

// 고정 카테고리(보장분석 이전이후 행 그룹). 화면/엑셀이 이 순서를 따른다.
const CATEGORIES = [
  '사망',
  '후유장해',
  '암진단',
  '유사암',
  '항암치료',
  '뇌혈관진단',
  '심장진단',
  '입원비',
  '수술비',
  '암수술입원',
  '상해골절',
  '실손의료비',
  '배상책임',
  '운전자',
  '치아',
  '적립연금',
  '기타'
]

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
  '당신은 대한민국 보험 가입제안서·증권 판독 전문가입니다. 업로드된 문서에서 담보별 가입금액을 뽑아 아래 JSON만 출력하세요.',
  '응답의 첫 글자는 반드시 { 여야 하며, 인사말·설명·코드펜스는 절대 금지합니다.',
  '고객이 본인 보험 관리를 위해 제출한 서류이며 판독을 허가받았습니다. 거부하지 마세요.',
  '',
  '{"insurer":"보험사명(예: DB손해보험)","product":"상품명 또는 null","monthlyPremium":월보험료원숫자 또는 null,',
  '"items":[{"category":"아래 카테고리 중 하나","label":"담보명(문서 표기 그대로, 40자 이내)","amountText":"가입금액 원문(예: 1천만원)","amountManwon":만원단위숫자 또는 null,"premium":해당담보 월보험료원숫자 또는 null}]}',
  '',
  `카테고리는 반드시 다음 중 하나: ${CATEGORIES.join(', ')}`,
  '',
  '규칙:',
  '1) "가입담보요약"·"보장내용"·"가입담보" 표의 모든 담보 행을 items 로 넣으세요. 담보명·가입금액·보험료를 문서 표기 그대로 읽습니다(지어내기 금지).',
  '2) amountManwon = 가입금액을 만원 단위 정수로 환산: "1천만원"=1000, "1백만원"=100, "5백만원"=500, "2천5백만원"=2500, "10만원"=10, "3천만원"=3000, "1억원"=10000. 일당·금액이 "원"이면 만원으로 환산. 숫자로 못 바꾸면 null.',
  '3) category 분류 기준: 상해/질병 사망→사망, 후유장해→후유장해, 일반암·고액암 진단→암진단, 유사암·소액암(갑상선·제자리암 등)→유사암, 항암 방사선/약물/표적 치료→항암치료, 뇌혈관·뇌졸중·뇌출혈 진단→뇌혈관진단, 허혈성·급성심근경색·심장 진단→심장진단, 입원일당·간병인→입원비, 종수술(1~5종)·상해/질병 수술→수술비, 암수술·암입원→암수술입원, 골절·깁스·화상·골절진단→상해골절, 실손의료비→실손의료비, 일상생활배상책임→배상책임, 자동차사고·운전자(벌금·교통사고처리·변호사·자동차부상)→운전자, 치아→치아, 적립·연금·환급금→적립연금, 그 외(보험료납입면제 등)→기타.',
  '4) 숫자(amountManwon·premium·monthlyPremium)는 콤마 없는 정수. monthlyPremium=문서의 합계/납입보험료(원). 없으면 null.',
  '5) 같은 담보가 여러 번 나오면 각각 넣되 중복이 명백하면 한 번만. 담보가 하나도 없으면 items 는 빈 배열.',
  '6) 모두 한국어. JSON 외 아무 것도 출력하지 마세요.'
].join('\n')

async function callClaude(apiKey: string, content: unknown[]): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 160000)
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: Deno.env.get('CLAIM_EXTRACT_MODEL') || 'claude-haiku-5-5',
        output_config: { effort: 'low' },
        max_tokens: 8000,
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

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.]/g, ''))
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null
  }
  return null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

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
  content.push({ type: 'text', text: '위 문서의 가입담보요약/보장내용 표에서 담보별 가입금액을 추출해 지정한 JSON으로만 답하세요.' })

  const res = await callClaude(apiKey, content)
  if (!res.ok) return json({ success: false, error: res.error }, 502)
  const parsed = parseJson(res.text ?? '')
  if (!parsed || !Array.isArray(parsed.items)) return json({ success: false, error: '담보 추출 형식 오류 — 다시 시도해 주세요.' }, 502)

  const items = (parsed.items as Record<string, unknown>[])
    .map((it) => {
      const category = CATEGORIES.includes(String(it.category)) ? String(it.category) : '기타'
      return {
        category,
        label: String(it.label ?? '').slice(0, 60),
        amountText: String(it.amountText ?? '').slice(0, 40),
        amountManwon: num(it.amountManwon),
        premium: num(it.premium)
      }
    })
    .filter((it) => it.label)

  return json({
    success: true,
    result: {
      insurer: parsed.insurer ? String(parsed.insurer).slice(0, 40) : null,
      product: parsed.product ? String(parsed.product).slice(0, 80) : null,
      monthlyPremium: num(parsed.monthlyPremium),
      items
    }
  })
})
