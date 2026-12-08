// SJ INVEST — 거절 대응 RP (objection-roleplay)
//
// 증권분석 상담 때 고객이 하는 거절 멘트를 FC가 자연스럽게 외워 소개까지 끌어오도록 연습시킨다 (2026-12-08 대표 지시).
//  mode 'extract' : 대표가 올린 거절 멘트 자료(PDF·사진·텍스트) → [{objection, answer, friend, category}] 목록 (대표·관리자·총무)
//  mode 'turn'    : AI가 고객 역할 — 거절 멘트를 던지고, FC 답변을 채점·코칭하고, 마지막엔 소개 요청까지 (로그인 직원)
// 모델: OBJECTION_RP_MODEL 시크릿 또는 claude-haiku-5-5 (짧은 대화라 가벼운 모델, 1턴 약 1원 안팎)
// 시크릿: ANTHROPIC_API_KEY
// deno-lint-ignore-file no-explicit-any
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

function parseJson(text: string): Record<string, any> | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  const end = text.lastIndexOf('}')
  try {
    return JSON.parse(text.slice(start, end > start ? end + 1 : undefined))
  } catch {
    return null
  }
}
const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

async function callClaude(apiKey: string, system: string, messages: unknown[], maxTokens: number): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120000)
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: Deno.env.get('OBJECTION_RP_MODEL') || 'claude-haiku-5-5',
        output_config: { effort: 'low' },
        max_tokens: maxTokens,
        system,
        messages
      }),
      signal: controller.signal
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) return { ok: false, error: (data as any)?.error?.message || `Claude 오류 (HTTP ${r.status})` }
    const blocks = ((data as any).content ?? []) as { type: string; text?: string }[]
    return { ok: true, text: blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') }
  } catch (e) {
    return { ok: false, error: e instanceof DOMException && e.name === 'AbortError' ? 'AI 응답 시간이 초과되었습니다.' : 'AI 호출 중 오류가 발생했습니다.' }
  } finally {
    clearTimeout(timer)
  }
}

const EXTRACT_SYSTEM = [
  '당신은 보험 영업 교육 담당자입니다. 첨부 자료(증권분석 상담 거절 대응 자료)에서 "고객 거절 멘트"와 "설계사 대응(모범 답변)"을 짝지어 뽑아',
  '아래 JSON만 출력하세요. 응답 첫 글자는 반드시 { 입니다.',
  '{"items":[{"objection":"고객이 실제로 하는 말투 그대로(80자 이내)","answer":"설계사 모범 답변 — 자연스러운 구어체, 2~4문장(300자 이내)","friend":"이 거절을 우리 고객이 지인에게 소개할 때 지인이 했다면, 고객이 해 줄 말 — 친구에게 하는 편한 반말, 내 경험담 톤, 1~2문장(150자 이내), 설계사는 {fc}로","category":"보험료|이미 있음|시간 없음|지인 설계사|필요 없음|생각해 볼게요|가족 반대|소개 거절|기타"}]}',
  '규칙: 1) 자료에 있는 거절·대응만. 대응이 없으면 자료 취지에 맞게 짧게 보충하되 지어낸 수치·상품명 금지.',
  '2) 같은 거절은 하나로. 최대 60개. 3) 소개 요청 때 고객이 하는 거절(예: 소개할 사람 없어요)이 있으면 category="소개 거절".'
].join('\n')

function turnSystem(items: { objection: string; answer: string; category?: string }[], target: number): string {
  const list = items.map((it, i) => `${i + 1}. [${it.category || '기타'}] 고객: "${it.objection}"\n   모범 답변: ${it.answer}`).join('\n')
  return [
    '당신은 보험 설계사(FC)의 영업 연습 상대입니다. "증권분석" 상담을 받는 40대 한국인 고객 역할을 실감 나게 연기하고, 동시에 코치로서 FC 답변을 채점합니다.',
    '',
    '[거절 멘트·모범 답변 목록]',
    list,
    '',
    '[진행 규칙]',
    `- 대화는 거절 ${target}개를 처리한 뒤 "소개 요청" 단계로 넘어가 끝난다.`,
    '- 처음(대화 기록 없음): 인사 한마디 + 목록 중 하나의 거절 멘트를 자연스러운 말투로 던진다.',
    '- FC가 답하면: ① 직전 거절에 대한 FC 답변을 모범 답변과 비교해 채점(1~5) ② 고객으로서 반응한다.',
    '  · 4~5점: 수긍하며 누그러지고, 아직 처리할 거절이 남았으면 목록의 다른 거절을 자연스럽게 꺼낸다.',
    '  · 1~3점: 아직 납득 못 한 듯 같은 취지로 한 번 더 버틴다(같은 거절에서 2번 연속 막히면 다음 거절로 넘어간다).',
    `- 거절 ${target}개를 처리했으면 phase="referral": 고객은 상담에 만족한 상태. FC가 소개를 요청하면 처음엔 "소개 거절" 성격으로 한 번 망설이고,`,
    '  FC가 잘 설득하면(4점 이상) 소개해 줄 사람(예: "제 여동생이 요즘 보험 고민하던데…")을 말하고 phase="done".',
    '- FC가 소개를 먼저 요청하지 않으면 고객이 먼저 말하지 않는다(코치 팁에 "이제 소개를 요청해 보세요"라고 안내).',
    '- 고객 대사는 1~3문장 구어체. 존댓말. 너무 쉽게 넘어가지 말 것.',
    '',
    '[출력] 아래 JSON만. 첫 글자는 {.',
    '{"feedback":null 또는 {"score":1~5,"good":"잘한 점 한 줄","fix":"고칠 점 한 줄","model":"이렇게 말해 보세요 — 1~2문장"},',
    ' "customer":"고객 대사","itemIndex":지금 고객이 던진 거절의 목록 번호(1부터, 소개 단계면 null),',
    ' "handled":지금까지 처리 완료한 거절 개수,"phase":"objection|referral|done","tip":"FC에게 다음 행동 힌트 한 줄"}',
    '처음 턴은 feedback=null.'
  ].join('\n')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const sk = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = su && sk ? createClient(su, sk, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } }) : null
  const uid = caller ? (await caller.auth.getUser()).data?.user?.id : null
  if (!uid || !caller) return json({ success: false, error: '로그인 후 사용할 수 있습니다.' }, 401)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  let body: any
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }

  if (body?.mode === 'extract') {
    const { data: me } = await caller.from('profiles').select('role').eq('id', uid).maybeSingle()
    if (!['owner', 'admin', 'back-office'].includes(String(me?.role))) return json({ success: false, error: '대표·관리자·총무만 자료를 정리할 수 있습니다.' }, 403)
    const content: unknown[] = []
    const files = Array.isArray(body.files) ? body.files.slice(0, 6) : []
    for (const f of files) {
      const mime = String(f?.mediaType ?? '')
      const data = typeof f?.data === 'string' ? f.data : ''
      if (!data) continue
      if (mime === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } })
      else if (ALLOWED_IMAGE_TYPES.has(mime)) content.push({ type: 'image', source: { type: 'base64', media_type: mime, data } })
    }
    const text = str(body.text, 60000)
    if (text) content.push({ type: 'text', text: `[자료 텍스트]\n${text}` })
    if (content.length === 0) return json({ success: false, error: '정리할 자료가 없습니다.' }, 400)
    content.push({ type: 'text', text: '위 자료의 거절 멘트와 모범 답변을 규칙대로 JSON으로 정리하세요.' })
    const res = await callClaude(apiKey, EXTRACT_SYSTEM, [{ role: 'user', content }], 16000)
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    const parsed = parseJson(res.text ?? '')
    const items = Array.isArray(parsed?.items)
      ? parsed!.items
          .map((it: any) => ({ objection: str(it?.objection, 120), answer: str(it?.answer, 500), friend: str(it?.friend, 300), category: str(it?.category, 20) || '기타' }))
          .filter((it: any) => it.objection && it.answer)
          .slice(0, 60)
      : []
    if (items.length === 0) return json({ success: false, error: '자료에서 거절 멘트를 찾지 못했습니다.' }, 422)
    return json({ success: true, items })
  }

  if (body?.mode === 'turn') {
    const items = (Array.isArray(body.items) ? body.items : [])
      .map((it: any) => ({ objection: str(it?.objection, 120), answer: str(it?.answer, 500), category: str(it?.category, 20) }))
      .filter((it: any) => it.objection)
      .slice(0, 60)
    if (items.length === 0) return json({ success: false, error: '연습할 거절 멘트가 없습니다.' }, 400)
    const target = Math.max(1, Math.min(5, Number(body.target) || 3))
    const history = (Array.isArray(body.history) ? body.history : []).slice(-30)
    const transcript = history.map((h: any) => `${h?.role === 'fc' ? 'FC' : '고객'}: ${str(h?.text, 600)}`).join('\n')
    const user = transcript ? `[지금까지 대화]\n${transcript}\n\n규칙대로 다음 턴 JSON을 출력하세요.` : '대화를 시작하세요. 첫 턴 JSON을 출력하세요.'
    const res = await callClaude(apiKey, turnSystem(items, target), [{ role: 'user', content: user }], 2000)
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    const p = parseJson(res.text ?? '')
    if (!p || !str(p.customer)) return json({ success: false, error: 'AI 응답 형식 오류 — 다시 시도해 주세요.' }, 502)
    const fb = p.feedback && typeof p.feedback === 'object'
      ? { score: Math.max(1, Math.min(5, Number(p.feedback.score) || 1)), good: str(p.feedback.good, 200), fix: str(p.feedback.fix, 200), model: str(p.feedback.model, 400) }
      : null
    const phase = ['objection', 'referral', 'done'].includes(p.phase) ? p.phase : 'objection'
    const idx = Number(p.itemIndex)
    return json({
      success: true,
      turn: { customer: str(p.customer, 600), feedback: fb, itemIndex: Number.isFinite(idx) && idx >= 1 ? idx - 1 : null, handled: Number(p.handled) || 0, phase, tip: str(p.tip, 200) }
    })
  }

  return json({ success: false, error: '알 수 없는 요청입니다.' }, 400)
})
