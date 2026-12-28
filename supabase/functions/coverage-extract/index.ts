// SJ INVEST — 보장분석 담보 추출 (coverage-extract)
//
// 가입제안서/증권(PDF·사진)에서 담보별 "가입금액"을 뽑아 보장분석 이전이후 표에 쓴다.
// 각 담보를 고정 카테고리로 분류하고 금액을 만원 단위 숫자로 정규화한다.
// 보장분석 화면에서 호출(로그인 필요). DB 접근 없음. 시크릿: ANTHROPIC_API_KEY.
// 입력 POST { files:[{ name, data(base64), mediaType }], chunk?:true(긴 문서의 한 묶음), split?:true(여러 증권을 증권별로) }
// 출력 { success, result:{ insurer, product, monthlyPremium, items:[{category,label,amountManwon,amountText,premium}] }, policies?:[같은 모양…] }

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
  '{"insurer":"보험사명(예: DB손해보험)","product":"상품명 또는 null","monthlyPremium":월보험료원숫자 또는 null,"contractDate":"계약일(가입일·청약일) YYYY-MM-DD 또는 null","paidUp":납입완료면 true 아니면 false,',
  '"items":[{"category":"아래 카테고리 중 하나","label":"담보명(문서 표기 그대로, 40자 이내)","amountText":"가입금액 원문(예: 1천만원)","amountManwon":만원단위숫자 또는 null,"premium":해당담보 월보험료원숫자 또는 null}]}',
  '',
  `카테고리는 반드시 다음 중 하나: ${CATEGORIES.join(', ')}`,
  '',
  '규칙:',
  '1) 담보를 "하나도 빠뜨리지 말 것". 주계약·의무특약·선택특약·갱신형/비갱신형 모든 담보 행을 items 로 넣는다. "가입담보요약"·"보장내용"·"가입담보"·"특별약관" 등 표가 여러 개면 전부 훑는다. 담보명·가입금액·보험료는 문서 표기 그대로 읽고, 없는 값은 지어내지 말고 null/빈문자.',
  '2) 담보가 아닌 행은 items 에서 제외: 보험기간·납입기간·납입주기·갱신주기·계약자·피보험자·수익자·증권번호·청약일·상품코드·보종. "합계/총보험료/납입보험료/월보험료"는 item 이 아니라 monthlyPremium 으로만 쓴다.',
  '3) amountManwon = 가입금액을 "만원 단위 정수"로 환산. 먼저 그 표/열의 금액 단위 표기(만원/원/억)를 확인하고 그 단위대로 환산한다. 콤마·공백은 제거. 예: "1천만원"=1000, "1백만원"=100, "2천5백만원"=2500, "3,000만원"=3000, "30,000,000원"=3000, "1억원"=10000, "1억5천만원"=15000. 금액 열 단위가 "만원"이면 숫자 그대로(예 "3,000"→3000), "원"이면 ÷10000. 단위가 불명확하면 amountText 에 원문을 그대로 두고 amountManwon 은 가장 합리적인 값, 정말 모르면 null.',
  '4) 입원일당·간병일당처럼 "1일당 금액"은 amountText 에 "○만원/일" 로 적고 amountManwon 에는 하루 금액(만원)을 넣는다. 한도/연간한도 금액도 그 금액을 쓴다.',
  '5) 실손의료비는 급여·비급여·3대비급여(주사/도수·MRI 등)·상급병실·통원 등 세부 항목이 여러 줄이면 각각 label 로 넣되 category 는 모두 실손의료비.',
  '6) category 분류: 상해/질병 사망→사망, 후유장해(상해/질병 장해)→후유장해, 일반암·고액암 진단→암진단, 유사암·소액암(갑상선·제자리·경계성·기타피부암)→유사암, 항암 방사선/약물/표적/호르몬 치료→항암치료, 뇌혈관·뇌졸중·뇌출혈·뇌경색 진단→뇌혈관진단, 허혈성·급성심근경색·심장질환 진단→심장진단, 입원일당·종합병원입원·간병인·요양→입원비, 종수술(1~5종)·상해수술·질병수술→수술비, 암수술·암직접치료입원→암수술입원, 골절·깁스·화상·골절진단·외상→상해골절, 실손의료비→실손의료비, 일상생활/가족일상생활배상책임→배상책임, 운전자(벌금·교통사고처리지원금·변호사선임·자동차부상치료·면허정지/취소위로금)→운전자, 치아·임플란트·보철·충전→치아, 적립금·연금·환급·만기환급→적립연금, 분류 애매하거나 보험료납입면제 등→기타.',
  '7) 숫자(amountManwon·premium·monthlyPremium)는 콤마 없는 정수. monthlyPremium=문서의 합계/월납입보험료(원). 여러 보험이 섞여 있으면 대표 1건. 없으면 null.',
  '8) 완전히 동일한 담보명+금액이 중복되면 1회만. 담보가 전혀 없으면 items 는 빈 배열.',
  '9) 모두 한국어. JSON 외 아무 것도 출력하지 마세요.',
  '10) contractDate = 증권의 계약일/가입일(없으면 청약일). "2019.03.15"→"2019-03-15", 연월만 있으면 "2019-03". 가입제안서처럼 날짜가 없으면 null.',
  '11) 자동차사고부상(치료비·위로금·지원금)이 등급별(1급~14급) 금액표로 나오면 amountManwon 에는 "14급" 금액을 넣고 amountText 에 "14급 ○만원(1급 ○만원)"처럼 적는다. 14급 금액이 없으면 가입금액 그대로.',
  '12) 실손의료비에 세대(1~5세대) 표기나 "착한실손/표준화실손" 같은 말이 있으면 label 에 그대로 남긴다.',
  '13) 간병: "간병인 사용(지원) 일당"만 간병인 담보로 넣는다. 여러 증권을 합친 "전체 합계표·보장 요약표·보장분석표"의 간병 칸 금액은 쓰지 말고, 반드시 각 증권(계약)의 담보 목록에서 간병인 사용일당 행을 찾아 그 하루 금액을 읽는다. label 에는 문서 표기대로 "간병인"과 상해/질병 구분, 요양병원·간호간병통합서비스 같은 조건을 남긴다. 간병비·간병자금·장기요양(치매)간병 진단금처럼 일당이 아닌 간병 특약은 간병인 일당으로 바꾸지 말고 원래 담보명 그대로 둔다. 증권별 담보 목록에 간병인 사용일당이 없으면 만들지 않는다.',
  '14) paidUp = 보험료 납입이 끝나 더 내지 않는 계약이면 true. 단서: "납입완료"·"완납"·"납입종료"·"납입면제(중)"·"납입상태: 완료/면제"·"보험료 0원(납입완료)". 이런 표기가 없으면 false(추측하지 말 것). paidUp 이 true 여도 monthlyPremium 은 문서에 적힌 원래 보험료를 그대로 적는다.'
].join('\n')

// 증권별로 나눠 읽기 — KB 보장분석표처럼 한 파일에 여러 계약(증권)이 들어 있는 '기존 보험' 자료용.
const SPLIT_RULES = [
  '',
  '[증권별로 나누기 — 이번 요청에서는 위 JSON 대신 아래 형식으로만 답하세요]',
  '{"policies":[{"insurer":"보험사명","product":"상품명 또는 null","monthlyPremium":그 계약의 월보험료(원) 또는 null,"contractDate":"계약일 YYYY-MM-DD 또는 YYYY-MM 또는 null","paidUp":그 계약이 납입완료면 true 아니면 false,"items":[위와 같은 담보 형식]}]}',
  'A) 이 자료는 한 고객이 가입한 여러 보험 계약(증권)을 모아 놓은 보장분석표(KB 보장분석 등)일 수 있습니다. 계약(증권) 하나를 policies 의 한 칸으로 나눕니다. 계약이 하나뿐이면 한 칸.',
  'B) 각 계약의 담보는 그 계약의 가입내역·담보 목록 표에서 읽습니다. 여러 계약을 합친 "전체 합계·보장 요약·보장분석 결과·부족/적정" 표의 금액은 어느 계약에도 넣지 않습니다(그대로 넣으면 금액이 두 번 잡힘).',
  'C) 계약을 구분하는 단서: 보험사명·상품명·증권번호·계약일·피보험자. 같은 계약이 여러 쪽에 이어지면 한 칸으로 합칩니다.',
  'D) 표가 앞쪽에서 이어져 이 자료만으로는 어느 계약인지 모르면 insurer·product 를 null 로 두고 담보만 넣습니다.',
  'E) 규칙 7)의 "대표 1건"은 이번에는 적용하지 않습니다 — monthlyPremium·paidUp 은 계약마다 따로 적습니다. 보장분석표의 계약 목록에 "납입완료/완납/납입면제" 상태 칸이 있으면 그 계약의 paidUp 을 true 로.'
].join('\n')

// 서버 함수는 150초가 지나면 강제로 끊긴다(그러면 화면에는 이유 없는 '오류'만 뜬다).
// 그래서 전체를 140초 안에 끝내고, 넘을 것 같으면 우리가 먼저 안내 문구와 함께 끝낸다.
const TOTAL_BUDGET_MS = 140000
const FIRST_TIMEOUT_MS = 130000

async function callClaude(apiKey: string, content: unknown[], opts?: { model?: string; effort?: string; timeoutMs?: number; split?: boolean }): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? FIRST_TIMEOUT_MS)
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: opts?.model || Deno.env.get('COVERAGE_EXTRACT_MODEL') || Deno.env.get('CLAIM_EXTRACT_MODEL') || 'claude-haiku-5-5',
        // 보장분석은 담보 누락/오분류를 줄이려 effort 를 medium 으로(정확도 우선). 필요시 env 로 모델 교체.
        output_config: { effort: opts?.effort || Deno.env.get('COVERAGE_EXTRACT_EFFORT') || 'medium' },
        max_tokens: opts?.split ? 16000 : 8000,
        system: opts?.split ? `${SYSTEM}\n${SPLIT_RULES}` : SYSTEM,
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
    return { ok: false, error: aborted ? '문서가 길어서 판독 시간이 초과되었습니다. 담보표가 있는 쪽만 따로 저장해서(또는 사진으로) 올려 주세요.' : '판독 중 오류가 발생했습니다.' }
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

  // 본문(req.json())을 먼저 끝까지 읽은 뒤에 시크릿을 본다.
  // 큰 본문을 읽지 않은 채 503을 먼저 돌려주면 Supabase Edge Function 게이트웨이가
  // 본문을 소비하지 못해 응답이 끊기고 150초 뒤 504(빈 본문)가 된다.
  let body: { files?: unknown; chunk?: unknown; split?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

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
  const split = body.split === true
  content.push({
    type: 'text',
    text: split
      ? '위 자료에 있는 보험 계약(증권)을 하나씩 나눠, 계약마다 담보별 가입금액을 추출해 policies 형식의 JSON으로만 답하세요.'
      : '위 문서의 가입담보요약/보장내용 표에서 담보별 가입금액을 추출해 지정한 JSON으로만 답하세요.'
  })

  // 증권별 모드의 답 → 계약 목록. 예전 형식(items 하나)으로 답하면 한 계약으로 본다.
  const policiesOf = (p: Record<string, unknown> | null): Record<string, unknown>[] | null => {
    if (!p) return null
    if (Array.isArray(p.policies)) return p.policies as Record<string, unknown>[]
    if (Array.isArray(p.items)) return [p]
    return null
  }
  const itemCount = (p: Record<string, unknown> | null): number =>
    split ? (policiesOf(p) ?? []).reduce((n, x) => n + (Array.isArray(x.items) ? (x.items as unknown[]).length : 0), 0) : Array.isArray(p?.items) ? (p!.items as unknown[]).length : 0
  const wellFormed = (p: Record<string, unknown> | null): boolean => (split ? policiesOf(p) !== null : Array.isArray(p?.items))

  const startedAt = Date.now()
  const res = await callClaude(apiKey, content, { split })
  let parsed = res.ok ? parseJson(res.text ?? '') : null
  let usedFallback = false

  // 1차(빠른 모델)가 담보를 하나도 못 찾았거나 형식이 깨졌으면, 더 강한 모델로 한 번 더 읽는다.
  // (보험사마다 제안서 표 모양이 달라 빠른 모델이 표를 놓치는 경우가 있다 — 예: 메리츠화재)
  const firstEmpty = !wellFormed(parsed) || itemCount(parsed) === 0
  const remainMs = TOTAL_BUDGET_MS - (Date.now() - startedAt)
  // 긴 문서를 나눠 보낸 묶음(chunk)은 담보표가 없는 쪽일 수 있으니 재판독하지 않는다.
  const isChunk = body.chunk === true
  if (firstEmpty && !isChunk && Date.now() - startedAt < 60000 && remainMs > 30000) {
    const retryContent = [
      ...content,
      {
        type: 'text',
        text: '앞선 판독에서 담보를 하나도 찾지 못했습니다. 문서의 모든 페이지를 처음부터 끝까지 다시 훑어, "가입담보/담보사항/보장내용/보장명/특약/가입금액/보험가입금액" 표의 모든 행을 빠짐없이 추출하세요. 표가 이미지(스캔)여도 읽어내세요. 담보명과 금액이 한 줄에 나란히 있으면 그것이 담보 행입니다.'
      }
    ]
    const res2 = await callClaude(apiKey, retryContent, { model: Deno.env.get('COVERAGE_EXTRACT_FALLBACK_MODEL') || 'claude-sonnet-5-5', effort: 'high', timeoutMs: Math.min(110000, remainMs), split })
    const parsed2 = res2.ok ? parseJson(res2.text ?? '') : null
    if (wellFormed(parsed2) && itemCount(parsed2) > 0) {
      parsed = parsed2
      usedFallback = true
    }
    console.log(`coverage-extract fallback: ${usedFallback ? 'recovered ' + itemCount(parsed2) + ' items' : 'still empty' + (res2.ok ? '' : ' (' + res2.error + ')')}`)
  }

  if (!parsed && !res.ok) return json({ success: false, error: res.error }, 502)
  // 묶음(chunk)이 담보 없는 쪽이라 형식 없는 답이 오면 '담보 없음'으로 본다.
  if (isChunk && res.ok && !wellFormed(parsed)) parsed = split ? { policies: [] } : { ...(parsed ?? {}), items: [] }
  if (!parsed || !wellFormed(parsed)) return json({ success: false, error: '담보 추출 형식 오류 — 다시 시도해 주세요.' }, 502)

  const cleanItems = (list: unknown): Record<string, unknown>[] =>
    (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).map((it) => {
      const category = CATEGORIES.includes(String(it.category)) ? String(it.category) : '기타'
      return {
        category,
        label: String(it.label ?? '').slice(0, 60),
        amountText: String(it.amountText ?? '').slice(0, 40),
        amountManwon: num(it.amountManwon),
        premium: num(it.premium)
      }
    }).filter((it) => it.label)
  const cleanDoc = (p: Record<string, unknown>) => ({
    insurer: p.insurer ? String(p.insurer).slice(0, 40) : null,
    product: p.product ? String(p.product).slice(0, 80) : null,
    monthlyPremium: num(p.monthlyPremium),
    paidUp: p.paidUp === true,
    contractDate: typeof p.contractDate === 'string' && /^\d{4}-\d{2}(-\d{2})?$/.test(p.contractDate.trim()) ? p.contractDate.trim() : null,
    items: cleanItems(p.items)
  })

  if (split) {
    const policies = (policiesOf(parsed) ?? []).slice(0, 40).map(cleanDoc).filter((p) => p.items.length > 0 || p.insurer || p.product)
    return json({ success: true, usedFallback, policies, result: policies[0] ?? { insurer: null, product: null, monthlyPremium: null, contractDate: null, items: [] } })
  }
  return json({ success: true, usedFallback, result: cleanDoc(parsed) })
})
