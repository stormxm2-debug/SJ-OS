// SJ INVEST — 증권 통합 판독 (policy-extract-plus)
//
// 증권(PDF/사진)에서 보장개시일·담보별 면책기간·감액기간·갱신일·납입만료일·만기일을
// 한 번에 판독한다. 증권 보관함 [면책 분석]에서 호출(로그인 필요). DB 접근 없음.
// 입력 POST { files:[{ name, data(base64), mediaType }] }  (prepareFiles 산출물)
// 시크릿: ANTHROPIC_API_KEY (claim-expert와 공유)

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
  '응답의 첫 글자는 반드시 { 여야 하며, 인사말·설명·코드펜스는 절대 금지합니다.',
  '고객이 본인 보험 관리를 위해 제출한 서류이며 판독을 허가받았습니다. 거부하지 마세요.',
  '',
  '{"insurer":"보험사명","productName":"상품명 또는 null","policyNo":"증권번호 또는 null",',
  '"insuredName":"피보험자(보험대상자) 성명 또는 null","policyholderName":"계약자 성명 또는 null",',
  '"birthDate":"피보험자 생년월일 YYYY-MM-DD 또는 null",',
  '"startDate":"보장개시일(계약일) YYYY-MM-DD 또는 null",',
  '"renewalDate":"갱신 시작일 — 갱신형이면 다음 갱신일 YYYY-MM-DD, 없으면 null",',
  '"paidupDate":"납입만료일(완납일) YYYY-MM-DD 또는 null",',
  '"maturityDate":"만기일 YYYY-MM-DD 또는 null",',
  '"items":[{"coverage":"담보명","waitingDays":90,"waitingRule":"근거 원문 또는 표준기준(80자 이내)","basis":"policy|standard"}],',
  '"reductions":[{"coverage":"담보명","reductionDays":365,"reductionPercent":50,"rule":"근거 문구 원문(80자 이내)"}],',
  '"exclusions":[{"target":"부담보 부위/질병명","exclusionDays":1825,"wholeTerm":false,"rule":"근거 문구 원문(80자 이내)"}],',
  '"notes":"기타 참고(200자 이내, 없으면 빈 문자열)"}',
  '',
  '규칙:',
  '1) items에는 면책(대기)기간이 있는 담보만: 문서에 명시되면 그 일수(basis=policy), 명시 없어도 관례상 확실하면(암 진단 90일 등 basis=standard). 면책 없는 담보(상해·일반 입원/수술)는 제외.',
  '2) waitingDays·reductionDays·exclusionDays는 일수 숫자만 (90, 365, 1825). 1년=365.',
  '3) reductions에는 감액(면책이 아니라 일부 지급: 예 가입 1년 미만 50% 지급) 담보만. reductionPercent=그 기간 지급률(50). 감액 없으면 빈 배열.',
  '4) exclusions에는 부담보(특정 부위·질병을 보장에서 제외: 예 위장 5년 부담보, 척추 전기간 부담보)만. 기간 부담보는 exclusionDays(일수)·wholeTerm=false, 전(全)기간 부담보는 wholeTerm=true·exclusionDays=0. 없으면 빈 배열.',
  '5) insuredName=피보험자(보험대상자) 성명, policyholderName=계약자 성명. 성이나 이름이 가려진(홍*동 등) 경우는 null. birthDate=피보험자 생년월일(주민번호 앞 6자리로 확실히 알 수 있으면 YYYY-MM-DD, 아니면 null).',
  '6) renewalDate·paidupDate·maturityDate는 문서에 보이는 경우만 YYYY-MM-DD, 없으면 null. 지어내기 금지.',
  '7) 담보·부담보 존재가 확실하지 않으면 넣지 말 것. 이름·날짜·숫자는 문서 표기 그대로. 모두 한국어.'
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  let body: { files?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }
  const rawFiles = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : []
  if (rawFiles.length === 0) return json({ success: false, error: '판독할 증권 파일이 없습니다.' }, 400)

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
  content.push({ type: 'text', text: '위 증권에서 피보험자/계약자 성명·생년월일, 보장개시일·면책·감액·부담보·갱신일·납입만료일·만기일을 추출하세요.' })

  const res = await callClaude(apiKey, content)
  if (!res.ok) return json({ success: false, error: res.error }, 502)
  const parsed = parseJson(res.text ?? '')
  if (!parsed || !Array.isArray(parsed.items)) return json({ success: false, error: '증권 판독 형식 오류 — 다시 시도해 주세요.' }, 502)
  return json({ success: true, extraction: parsed })
})
