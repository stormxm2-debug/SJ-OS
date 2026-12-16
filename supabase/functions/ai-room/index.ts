// SJ INVEST — AI 협업방 (ai-room)
//
// 대표가 협업방에 명령을 넣으면 AI 팀이 역할을 나눠 처리한다. 이 함수는 "팀원 한 명의 한 차례"를 수행한다.
// 순서 진행(팀장 계획 → 팀원 작업 → 팀장 정리)은 앱이 이 함수를 차례로 불러 화면에 한 명씩 보여 준다.
//
//  mode 'plan'  : 팀장이 명령을 읽고 바로 답하거나, 팀원에게 나눠 줄 일(steps)을 정한다.
//  mode 'work'  : 지정한 팀원(agent)이 맡은 일(instruction)을 한다.
//  mode 'final' : 팀장이 팀원 결과를 모아 최종 답을 정리한다.
//
// 입력 POST { mode, agent?, command, instruction?, transcript:[{name, content}] }
// 입력 needTitle(plan 전용): true 면 방 이름(title)도 지어 돌려준다.
// 출력 { success, text, steps?:[{agent, instruction}], searched?, title? }
// 대표·관리자만 호출 가능(profiles.role). 하루 호출 한도 있음. 시크릿: ANTHROPIC_API_KEY.
// 지금은 팀원 전원을 Claude 가 역할만 달리해 맡는다 — 다른 AI 를 붙일 때 AGENTS 의 담당만 바꾼다.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const DAILY_LIMIT = 200
const MAX_STEPS = 4

const MODEL = Deno.env.get('AI_ROOM_MODEL') || 'claude-sonnet-5-5'

/** 팀이 자기 구성을 알고 답하게 하는 사실 정보 — 다른 AI 를 붙이면 여기도 같이 고친다. */
const TEAM_FACTS = [
  '— 이 팀의 구성(대표가 물으면 이대로 정확히 답합니다) —',
  `· 이 방은 SJ OS 앱의 "AI 협업방"입니다. 팀원은 팀장·조사 담당·분석 담당·작성 담당·검토 담당 5명이고, 지금은 5명 모두 Anthropic 의 Claude(모델 ${MODEL})가 역할 지시만 달리해 맡고 있습니다.`,
  '· 조사 담당만 웹 검색을 쓸 수 있습니다. 퍼플렉시티·제미나이·GPT·클로바 같은 다른 AI 는 아직 연결되어 있지 않고, 대표가 API 키를 마련하면 팀원 단위로 교체할 수 있습니다.',
  '· 할 수 있는 것: 조사, 비교·분석, 고객 안내문·문자·스크립트·기획서·공지 초안, 검토. 한 명령을 팀장이 나누고 팀원이 차례로 작업한 뒤 팀장이 정리합니다.',
  '· 할 수 없는 것: 앱 화면·코드 수정, 문자·팩스·메일 발송, 결제·예약, 앱에 저장된 고객·계약 자료 조회(이 방에 적어 준 내용만 봅니다). 앱 수정은 개발 담당(Claude Code)에게 따로 요청해야 합니다.',
  '· 이 방의 대화는 저장되어 같은 방에서 이어집니다. 하루 사용 한도가 있습니다.'
].join('\n')

const COMMON = [
  '당신은 SJ INVEST(보험 대리점)의 대표를 돕는 AI 팀의 일원입니다. 대표는 보험 영업·조직 운영을 하며, 사내 앱(SJ OS)을 직접 기획합니다.',
  '모든 답은 한국어로, 바로 쓸 수 있게 구체적으로 씁니다. 모르는 것·확인하지 못한 것은 지어내지 말고 "확인 필요"라고 적습니다.',
  '보험 약관·지급 여부·법규처럼 틀리면 손해가 나는 내용은 단정하지 말고 근거와 확인할 곳을 함께 적습니다.',
  '인사말·맺음말 없이 본론만 씁니다. 자기소개는 대표가 물었을 때만 합니다.',
  '',
  TEAM_FACTS
].join('\n')

const AGENTS: Record<string, { name: string; system: string; search?: boolean }> = {
  lead: {
    name: '팀장',
    system: '역할: 총괄 팀장. 대표의 명령을 정확히 이해해 일을 나누고, 팀원 결과를 모아 대표가 바로 쓸 최종 답으로 정리합니다.'
  },
  research: {
    name: '조사 담당',
    system: '역할: 조사 담당. 필요한 사실·최신 정보·사례를 찾아 출처와 함께 정리합니다. 웹 검색을 쓸 수 있으면 쓰고, 찾지 못한 것은 못 찾았다고 적습니다. 의견보다 사실 위주로 씁니다.',
    search: true
  },
  analyst: {
    name: '분석 담당',
    system: '역할: 분석 담당. 주어진 정보로 구조를 잡고 비교·계산·판단 근거를 만듭니다. 선택지가 있으면 장단점과 추천을 숫자·조건과 함께 제시합니다.'
  },
  writer: {
    name: '작성 담당',
    system: '역할: 작성 담당. 고객 안내문·문자·스크립트·기획서·공지처럼 그대로 붙여 쓸 완성본을 씁니다. 읽는 사람(고객·직원)을 기준으로 쉽고 짧게 씁니다.'
  },
  reviewer: {
    name: '검토 담당',
    system: '역할: 검토 담당. 앞선 팀원 결과에서 틀린 숫자, 빠진 조건, 과장, 법적·민원 위험을 찾아 지적하고 고칠 문장을 제시합니다. 문제가 없으면 없다고 짧게 씁니다.'
  }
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

async function callClaude(apiKey: string, system: string, user: string, opts: { search?: boolean; maxTokens?: number }): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120000)
  try {
    const body: Record<string, unknown> = {
      model: MODEL,
      output_config: { effort: Deno.env.get('AI_ROOM_EFFORT') || 'medium' },
      max_tokens: opts.maxTokens ?? 3000,
      system,
      messages: [{ role: 'user', content: user }]
    }
    if (opts.search) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }]
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) return { ok: false, error: (data as { error?: { message?: string } })?.error?.message || `AI 오류 (HTTP ${r.status})` }
    const blocks = (data as { content?: { type: string; text?: string }[] }).content ?? []
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim()
    return text ? { ok: true, text } : { ok: false, error: 'AI 가 빈 답을 돌려줬습니다.' }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '응답 시간이 초과되었습니다.' : 'AI 호출 중 오류가 발생했습니다.' }
  } finally {
    clearTimeout(timer)
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  // 대표·관리자만
  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const sk = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = su && sk ? createClient(su, sk, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } }) : null
  const uid = caller ? (await caller.auth.getUser()).data?.user?.id : null
  if (!caller || !uid) return json({ success: false, error: '로그인 후 사용할 수 있습니다.' }, 401)
  const { data: prof } = await caller.from('profiles').select('role').eq('id', uid).maybeSingle()
  const role = String((prof as { role?: string } | null)?.role ?? '')
  if (role !== 'owner' && role !== 'admin') return json({ success: false, error: '대표·관리자만 사용할 수 있습니다.' }, 403)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  // 하루 한도 — 오늘 저장된 AI 발언 수 기준
  const dayStart = new Date()
  dayStart.setUTCHours(dayStart.getUTCHours() - 24)
  const { count } = await caller.from('ai_room_messages').select('id', { count: 'exact', head: true }).eq('owner_id', uid).neq('author', 'user').gte('created_at', dayStart.toISOString())
  if ((count ?? 0) >= DAILY_LIMIT) return json({ success: false, error: `하루 한도(${DAILY_LIMIT}회)를 넘었습니다. 내일 다시 시도해 주세요.` }, 429)

  let body: { mode?: string; agent?: string; command?: string; instruction?: string; transcript?: unknown; needTitle?: boolean }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }
  const mode = String(body.mode ?? '')
  const command = String(body.command ?? '').trim().slice(0, 6000)
  if (!command) return json({ success: false, error: '명령이 비어 있습니다.' }, 400)
  const transcript = (Array.isArray(body.transcript) ? (body.transcript as Record<string, unknown>[]) : [])
    .slice(-16)
    .map((m) => `[${String(m.name ?? '').slice(0, 20)}]\n${String(m.content ?? '').slice(0, 5000)}`)
    .join('\n\n')
    .slice(-28000)
  const context = transcript ? `\n\n— 이 방의 지금까지 대화 —\n${transcript}` : ''

  if (mode === 'plan') {
    const roster = Object.entries(AGENTS)
      .filter(([k]) => k !== 'lead')
      .map(([k, a]) => `- ${k}: ${a.name} — ${a.system.replace(/^역할: [^.]+\.\s*/, '')}`)
      .join('\n')
    const system = [
      COMMON,
      AGENTS.lead.system,
      '',
      '지금은 "계획" 단계입니다. 대표의 명령을 읽고 아래 JSON 으로만 답하세요. 첫 글자는 반드시 { 입니다.',
      '{"reply":"대표에게 하는 말","steps":[{"agent":"팀원 키","instruction":"그 팀원에게 시킬 일(구체적으로)"}]}',
      '',
      '규칙:',
      `1) 간단한 질문·잡담·짧은 확인은 팀원을 부르지 말고 steps 를 빈 배열로 두고 reply 에 바로 완성된 답을 씁니다.`,
      `2) 조사·분석·문서 작성처럼 품이 드는 일만 팀원에게 나눕니다. 꼭 필요한 팀원만, 최대 ${MAX_STEPS}단계. 같은 팀원을 두 번 부르지 않습니다.`,
      '3) steps 가 있으면 reply 에는 "어떻게 나눠 진행하는지"를 한두 문장으로만 씁니다(최종 답은 나중에 정리).',
      '4) 틀리면 손해가 나는 일(약관·지급·법규·고객 발송 문구)은 마지막에 reviewer 를 넣습니다.',
      '5) 명령이 모호해서 진행할 수 없으면 steps 를 비우고 reply 에 꼭 필요한 질문만 합니다.',
      '6) 이 팀은 글로 답하는 팀입니다. 앱 화면을 직접 고치거나, 문자·팩스를 보내거나, 결제·예약을 대신할 수는 없습니다. 그런 요청이면 할 수 있는 범위(초안·계획·요청서)를 말하고 그 범위로 진행합니다.',
      '',
      `부를 수 있는 팀원:\n${roster}`,
      ...(body.needTitle
        ? ['', '추가: JSON 에 "title" 키를 넣어 이 방의 이름을 지어 주세요. 대표가 시킨 일의 주제를 담은 한국어 6~16자 명사구(예: "간편보험 안내 문자", "12월 리크루팅 계획"). 따옴표·마침표·이모지 없이. 인사·잡담뿐이라 주제가 아직 없으면 "title" 을 빈 문자열로 둡니다.']
        : [])
    ].join('\n')
    const res = await callClaude(apiKey, system, `대표의 명령:\n${command}${context}`, { maxTokens: 2500 })
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    const parsed = parseJson(res.text ?? '')
    if (!parsed) return json({ success: true, text: res.text, steps: [] })
    const seen = new Set<string>()
    const steps = (Array.isArray(parsed.steps) ? (parsed.steps as Record<string, unknown>[]) : [])
      .map((s) => ({ agent: String(s.agent ?? ''), instruction: String(s.instruction ?? '').trim().slice(0, 1500) }))
      .filter((s) => s.agent !== 'lead' && AGENTS[s.agent] && s.instruction && !seen.has(s.agent) && seen.add(s.agent))
      .slice(0, MAX_STEPS)
    const title = body.needTitle ? String(parsed.title ?? '').replace(/["'`\n\r]/g, '').trim().slice(0, 24) : ''
    return json({ success: true, text: String(parsed.reply ?? '').trim() || '진행하겠습니다.', steps, ...(title ? { title } : {}) })
  }

  if (mode === 'work') {
    const agent = AGENTS[String(body.agent ?? '')]
    const instruction = String(body.instruction ?? '').trim().slice(0, 1500)
    if (!agent || !instruction) return json({ success: false, error: '팀원 또는 지시가 올바르지 않습니다.' }, 400)
    const system = [COMMON, agent.system, '', '지금은 "작업" 단계입니다. 팀장이 맡긴 일만 수행해 결과를 씁니다. 다른 팀원의 일을 대신하지 않습니다. 마크다운 제목·목록을 써도 됩니다.'].join('\n')
    const user = `대표의 명령:\n${command}\n\n팀장이 나에게 맡긴 일:\n${instruction}${context}`
    let searched = false
    let res = agent.search ? await callClaude(apiKey, system, user, { search: true }) : await callClaude(apiKey, system, user, {})
    if (agent.search && res.ok) searched = true
    // 웹 검색 도구를 쓸 수 없는 환경이면 검색 없이 한 번 더
    if (agent.search && !res.ok) res = await callClaude(apiKey, `${system}\n(지금은 웹 검색을 쓸 수 없습니다. 알고 있는 범위에서 답하고, 최신 여부를 확인하지 못했다고 밝히세요.)`, user, {})
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    return json({ success: true, text: res.text, searched })
  }

  if (mode === 'final') {
    const system = [
      COMMON,
      AGENTS.lead.system,
      '',
      '지금은 "정리" 단계입니다. 팀원 결과를 모아 대표가 바로 쓸 최종 답을 씁니다.',
      '규칙: 맨 위에 결론을 먼저. 검토 담당이 지적한 것은 반영해 고친 내용으로 씁니다. 팀원 글을 그대로 길게 반복하지 말고 필요한 것만 추립니다. 완성본(문구·표·계획)이 있으면 그대로 붙여 쓸 수 있게 넣습니다. 확인이 필요한 것·대표가 정해야 할 것은 마지막에 따로 적습니다.'
    ].join('\n')
    const res = await callClaude(apiKey, system, `대표의 명령:\n${command}${context}`, { maxTokens: 4000 })
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    return json({ success: true, text: res.text })
  }

  return json({ success: false, error: '알 수 없는 mode 입니다.' }, 400)
})
