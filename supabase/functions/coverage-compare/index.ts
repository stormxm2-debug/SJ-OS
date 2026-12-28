// SJ INVEST — 보장분석 설계안 비교 총평 (coverage-compare)
//
// 보장분석 이전이후 화면에서 이미 추출된 담보 데이터(이전=기존 보험, plans=회사별 신규 설계안)를
// 받아 "어디가 싸고 어디가 좋은지" 총평을 쓴다. 파일·고객 개인정보는 받지 않는다(담보·금액만).
// 시크릿: ANTHROPIC_API_KEY. DB 접근 없음.
// 입력 POST { before:{ premium, items:[{category,label,amountManwon,amountText}] } | null,
//             plans:[{ label, insurer, product, premium, items:[...] }] }
// 출력 { success, result:{ summary, cheapest, bestCoverage, recommendation, plans:[{label,pros[],cons[]}], cautions[] } }

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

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
  '당신은 대한민국 보험 설계안 비교 전문가입니다. 설계사가 고객에게 설명할 수 있도록, 주어진 데이터만으로 회사별 설계안을 비교한 총평을 아래 JSON으로만 출력하세요.',
  '응답의 첫 글자는 반드시 { 여야 하며, 인사말·설명·코드펜스는 금지합니다.',
  '',
  '{"summary":"전체 한두 문장 요약","cheapest":"월 보험료가 가장 낮은 안의 label","bestCoverage":"보장이 가장 두터운 안의 label",',
  '"recommendation":"추천 안과 이유 2~3문장(가성비 관점 포함)",',
  '"plans":[{"label":"입력의 label 그대로","pros":["장점(구체 담보·금액)"],"cons":["약점(구체 담보·금액)"]}],',
  '"cautions":["확인이 필요한 점(예: 이전 보험에만 있던 보장이 빠짐)"]}',
  '',
  '규칙:',
  '1) 입력 데이터에 있는 숫자만 사용한다. 없는 담보·금액·보험료를 지어내지 않는다. amountManwon 은 만원 단위(3000=3천만원, 10000=1억원)이며 문장에는 "3천만원"·"1억원"처럼 한글로 쓴다. premium 은 원 단위 월 보험료.',
  '2) 각 안은 서로 대안이다(합치지 않는다). 같은 카테고리의 금액을 안끼리 비교해 어느 안이 높은지/낮은지 구체적으로 적는다. 암진단·뇌혈관진단·심장진단·수술비·입원비 같은 핵심 보장을 우선 본다.',
  '3) before(기존 보험)가 있으면 기존 대비 보험료 증감과, 기존에만 있고 새 안에서 빠지는 보장을 cautions 에 적는다.',
  '4) 보험료 대비 보장(가성비)을 따져 recommendation 을 쓴다. 단정적 과장("무조건", "최고") 금지, 근거를 숫자로.',
  '5) plans 는 입력 순서·label 그대로 **모든 안을 빠짐없이** 넣는다. 각 pros/cons 는 1~4개(안이 6개 이상이면 각 1~2개), 한 항목 60자 이내. cautions 는 0~4개.',
  '6) 갱신형 여부·납입기간·면책 등 데이터에 없는 조건은 판단하지 말고, 필요하면 cautions 에 "납입기간·갱신 여부는 제안서에서 확인" 정도만 적는다.',
  '7) 모두 한국어. JSON 외 아무 것도 출력하지 마세요.'
].join('\n')

// 한 번에 비교하는 설계안 수 상한. (안이 많을수록 답이 길어지므로 max_tokens 도 넉넉히 준다.)
const MAX_PLANS = 12

interface InItem {
  category: string
  label: string
  amountManwon: number | null
  amountText: string
}
function cleanItems(v: unknown): InItem[] {
  if (!Array.isArray(v)) return []
  return (v as Record<string, unknown>[]).slice(0, 150).map((it) => ({
    category: String(it.category ?? '기타').slice(0, 20),
    label: String(it.label ?? '').slice(0, 60),
    amountManwon: typeof it.amountManwon === 'number' && Number.isFinite(it.amountManwon) ? Math.round(it.amountManwon) : null,
    amountText: String(it.amountText ?? '').slice(0, 40)
  }))
}
function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null
}
function strList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return []
  return v
    .map((s) => String(s ?? '').trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, max)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  // 본문(req.json())을 먼저 끝까지 읽은 뒤에 시크릿을 본다.
  // 큰 본문을 읽지 않은 채 503을 먼저 돌려주면 Supabase Edge Function 게이트웨이가
  // 본문을 소비하지 못해 응답이 끊기고 150초 뒤 504(빈 본문)가 된다.
  let body: { before?: unknown; plans?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  const rawPlans = Array.isArray(body.plans) ? (body.plans as Record<string, unknown>[]).slice(0, MAX_PLANS) : []
  if (rawPlans.length === 0) return json({ success: false, error: '비교할 설계안이 없습니다.' }, 400)

  const plans = rawPlans.map((p, i) => ({
    label: String(p.label ?? `안 ${i + 1}`).slice(0, 40),
    insurer: p.insurer ? String(p.insurer).slice(0, 40) : null,
    product: p.product ? String(p.product).slice(0, 80) : null,
    premium: numOrNull(p.premium),
    items: cleanItems(p.items)
  }))
  const rawBefore = body.before && typeof body.before === 'object' ? (body.before as Record<string, unknown>) : null
  const before = rawBefore ? { premium: numOrNull(rawBefore.premium), items: cleanItems(rawBefore.items) } : null

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 110000)
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: Deno.env.get('COVERAGE_COMPARE_MODEL') || Deno.env.get('COVERAGE_EXTRACT_MODEL') || 'claude-haiku-5-5',
        output_config: { effort: Deno.env.get('COVERAGE_COMPARE_EFFORT') || 'medium' },
        // 안이 많으면 답이 길어진다 — 4000 으로는 8~9개 안에서 JSON 이 중간에 잘려 '형식 오류'가 났다.
        max_tokens: 16000,
        system: SYSTEM,
        messages: [{ role: 'user', content: `다음 데이터를 비교해 지정한 JSON으로만 답하세요.\n${JSON.stringify({ before, plans })}` }]
      }),
      signal: controller.signal
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      const msg = (data as { error?: { message?: string } })?.error?.message || `Claude 오류 (HTTP ${r.status})`
      return json({ success: false, error: msg }, 502)
    }
    const blocks = (data as { content?: { type: string; text?: string }[] }).content ?? []
    const parsed = parseJson(blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join(''))
    if (!parsed) {
      const stop = (data as { stop_reason?: string }).stop_reason ?? ''
      console.error('coverage-compare parse failed', { stop, plans: plans.length })
      return json(
        { success: false, error: stop === 'max_tokens' ? '비교할 회사가 많아 총평이 중간에 끊겼습니다. 회사 수를 줄여 다시 시도해 주세요.' : '총평 형식 오류 — 다시 시도해 주세요.' },
        502
      )
    }

    const labels = plans.map((p) => p.label)
    const outPlans = (Array.isArray(parsed.plans) ? (parsed.plans as Record<string, unknown>[]) : [])
      .map((p) => ({ label: String(p.label ?? '').slice(0, 40), pros: strList(p.pros, 4), cons: strList(p.cons, 4) }))
      .filter((p) => labels.includes(p.label))
    return json({
      success: true,
      result: {
        summary: String(parsed.summary ?? '').slice(0, 400),
        cheapest: String(parsed.cheapest ?? '').slice(0, 40),
        bestCoverage: String(parsed.bestCoverage ?? '').slice(0, 40),
        recommendation: String(parsed.recommendation ?? '').slice(0, 600),
        plans: outPlans,
        cautions: strList(parsed.cautions, 4)
      }
    })
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return json({ success: false, error: aborted ? '총평 시간이 초과되었습니다.' : '총평 중 오류가 발생했습니다.' }, 502)
  } finally {
    clearTimeout(timer)
  }
})
