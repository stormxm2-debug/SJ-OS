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
//  mode 'spec'  : 기획서 모드 — 팀장이 빠진 것을 한 번에 묻거나(specStatus 'ask') 개발용 기획서를 쓴다('ready').
//  mode 'team'  : 지금 각 팀원을 어떤 AI 가 맡는지 돌려준다(AI 호출 없음).
//  mode 'job-*' : 회사 상황판 — 명령 접수·역질문 답·결재·멈춤·다시·설정(jobs.ts). 일은 서버가 뒤에서 이어서 한다.
//  x-cron-secret: 예약 작업이 1분마다(할 일이 있을 때만) 불러 상황판 일을 이어서 진행한다.
// 팀원별 AI: 조사=퍼플렉시티(PERPLEXITY_API_KEY), 분석=제미나이(GEMINI_API_KEY), 검토=GPT(OPENAI_API_KEY).
// 키가 없거나 호출이 실패하면 Claude 가 맡는다. 모델은 PERPLEXITY_MODEL / GEMINI_MODEL / OPENAI_MODEL 로 바꿀 수 있다.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'
import { claudeCostUsd, handleJobAction, parseJson, processJobs, type AiResult, type JobDeps } from './jobs.ts'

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

type ProviderId = 'claude' | 'perplexity' | 'openai' | 'gemini'
const PROVIDER_LABEL: Record<ProviderId, string> = { claude: 'Claude', perplexity: '퍼플렉시티', openai: 'GPT', gemini: '제미나이' }

/**
 * 팀원별 외부 AI 배정 — 해당 시크릿(API 키)이 등록돼 있을 때만 그 AI 가 맡고, 없으면 Claude 가 맡는다.
 * 외부 AI 호출이 실패하면 그 차례는 Claude 가 대신 답하고, 실패 사유를 화면에 알려 준다.
 * 팀장·작성 담당은 Claude 고정.
 */
const ASSIGN: Record<string, { id: ProviderId; secret: string }> = {
  research: { id: 'perplexity', secret: 'PERPLEXITY_API_KEY' },
  analyst: { id: 'gemini', secret: 'GEMINI_API_KEY' },
  reviewer: { id: 'openai', secret: 'OPENAI_API_KEY' }
}
function providerOf(agentKey: string): ProviderId {
  const a = ASSIGN[agentKey]
  return a && Deno.env.get(a.secret) ? a.id : 'claude'
}
const AGENT_NAMES: Record<string, string> = { lead: '팀장', research: '조사 담당', analyst: '분석 담당', writer: '작성 담당', reviewer: '검토 담당' }

/** 팀이 자기 구성을 알고 답하게 하는 사실 정보 — 지금 실제 배정(등록된 키) 기준으로 만든다. */
function teamFacts(): string {
  const members = Object.keys(AGENT_NAMES).map((k) => `${AGENT_NAMES[k]}=${PROVIDER_LABEL[providerOf(k)]}`).join(', ')
  const waiting = Object.entries(ASSIGN).filter(([k]) => providerOf(k) === 'claude').map(([k, a]) => `${AGENT_NAMES[k]}→${PROVIDER_LABEL[a.id]}`)
  return [
    '— 이 팀의 구성(대표가 물으면 이대로 정확히 답합니다) —',
    `· 이 방은 SJ OS 앱의 "AI 협업방"입니다. 팀원 5명과 지금 각자를 맡은 AI: ${members}. (Claude 는 Anthropic 의 모델 ${MODEL})`,
    waiting.length
      ? `· 아직 연결되지 않아 Claude 가 대신 맡고 있는 자리: ${waiting.join(', ')}. 대표가 해당 API 키를 서버에 등록하면 자동으로 그 AI 가 맡습니다. 클로바는 연결 계획에 없습니다.`
      : '· 계획한 외부 AI(퍼플렉시티·제미나이·GPT)가 모두 연결되어 있습니다.',
    '· 조사 담당은 웹 검색으로 최신 정보를 찾습니다. 외부 AI 호출이 실패하면 그 차례만 Claude 가 대신 답합니다.',
    '· 할 수 있는 것: 조사, 비교·분석, 고객 안내문·문자·스크립트·기획서·공지 초안, 검토. 한 명령을 팀장이 나누고 팀원이 차례로 작업한 뒤 팀장이 정리합니다.',
    '· 할 수 없는 것: 앱 화면·코드 수정, 문자·팩스·메일 발송, 결제·예약, 앱에 저장된 고객·계약 자료 조회(이 방에 적어 준 내용만 봅니다). 앱 수정은 개발 담당(Claude Code)에게 따로 요청해야 합니다.',
    '· 이 방의 대화는 저장되어 같은 방에서 이어집니다. 하루 사용 한도가 있습니다.'
  ].join('\n')
}

/** 회사 상황판에서 일할 때의 사실 정보 */
function boardFacts(): string {
  return [
    '— 지금 일하는 곳 —',
    '· SJ OS 앱의 "회사 상황판"입니다. 대표가 명령을 넣으면 역질문 → 계획서 → 대표 결재를 거친 뒤에만 일을 진행합니다.',
    '· 할 수 있는 것: 조사, 비교·분석, 안내문·문자·스크립트·기획서·공지 초안, 검토. 모두 글로 끝나는 일입니다.',
    '· 할 수 없는 것: 앱 화면·코드 수정(개발 요청함에 등록까지만), 문자·팩스·메일 발송, 결제·예약, 고객 개인 자료 조회. 했다고 말하지 않습니다.'
  ].join('\n')
}

function common(facts: string = teamFacts()): string {
  return [
    '당신은 SJ INVEST(보험 대리점)의 대표를 돕는 AI 팀의 일원입니다. 대표는 보험 영업·조직 운영을 하며, 사내 앱(SJ OS)을 직접 기획합니다.',
    '모든 답은 한국어로, 바로 쓸 수 있게 구체적으로 씁니다. 모르는 것·확인하지 못한 것은 지어내지 말고 "확인 필요"라고 적습니다.',
    '보험 약관·지급 여부·법규처럼 틀리면 손해가 나는 내용은 단정하지 말고 근거와 확인할 곳을 함께 적습니다.',
    '인사말·맺음말 없이 본론만 씁니다. 자기소개는 대표가 물었을 때만 합니다.',
    '',
    facts
  ].join('\n')
}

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

async function callClaude(apiKey: string, system: string, user: string, opts: { search?: boolean; maxTokens?: number; timeoutMs?: number }): Promise<AiResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120000)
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
    const cost = claudeCostUsd(MODEL, (data as { usage?: unknown }).usage)
    return text ? { ok: true, text, ...cost } : { ok: false, error: 'AI 가 빈 답을 돌려줬습니다.', ...cost }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    // 시간이 넘어 끊어도 요금은 나올 수 있어 어림값을 남긴다.
    return { ok: false, error: aborted ? '응답 시간이 초과되었습니다.' : 'AI 호출 중 오류가 발생했습니다.', ...(aborted ? { costUsd: 0.05, estimated: true } : {}) }
  } finally {
    clearTimeout(timer)
  }
}

/** 외부 AI(퍼플렉시티·GPT·제미나이) 한 번 호출. 실패하면 사유를 돌려주고, 호출한 쪽이 Claude 로 대신한다. */
async function callExternal(id: ProviderId, system: string, user: string): Promise<{ ok: boolean; text?: string; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 50000)
  const fail = (data: unknown, status: number): { ok: false; error: string } => {
    const d = data as { error?: { message?: string } | string; message?: string } | null
    const msg = typeof d?.error === 'string' ? d.error : d?.error?.message || d?.message || ''
    return { ok: false, error: `HTTP ${status}${msg ? ` · ${String(msg).slice(0, 160)}` : ''}` }
  }
  try {
    if (id === 'perplexity') {
      const r = await fetch('https://api.perplexity.ai/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('PERPLEXITY_API_KEY')}` },
        body: JSON.stringify({ model: Deno.env.get('PERPLEXITY_MODEL') || 'sonar-pro', max_tokens: 3000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
        signal: controller.signal
      })
      const data = await r.json().catch(() => null)
      if (!r.ok) return fail(data, r.status)
      const text = String(data?.choices?.[0]?.message?.content ?? '').trim()
      if (!text) return { ok: false, error: '빈 답' }
      // 출처 목록을 답 끝에 붙인다(본문의 [1] 같은 번호가 가리키는 곳).
      const results = Array.isArray(data?.search_results) ? (data.search_results as { title?: string; url?: string }[]) : []
      const urls = results.length ? results.map((x) => `${x.title ? `${x.title} — ` : ''}${x.url ?? ''}`) : Array.isArray(data?.citations) ? (data.citations as string[]) : []
      const sources = urls.filter(Boolean).slice(0, 8).map((u, i) => `${i + 1}. ${u}`).join('\n')
      return { ok: true, text: sources ? `${text}\n\n### 출처\n${sources}` : text }
    }
    if (id === 'openai') {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('OPENAI_API_KEY')}` },
        body: JSON.stringify({ model: Deno.env.get('OPENAI_MODEL') || 'gpt-6.2-sol', max_completion_tokens: 4000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
        signal: controller.signal
      })
      const data = await r.json().catch(() => null)
      if (!r.ok) return fail(data, r.status)
      const text = String(data?.choices?.[0]?.message?.content ?? '').trim()
      return text ? { ok: true, text } : { ok: false, error: '빈 답' }
    }
    if (id === 'gemini') {
      const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash'
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': Deno.env.get('GEMINI_API_KEY') ?? '' },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { maxOutputTokens: 6000 } }),
        signal: controller.signal
      })
      const data = await r.json().catch(() => null)
      if (!r.ok) return fail(data, r.status)
      const parts = (data?.candidates?.[0]?.content?.parts ?? []) as { text?: string; thought?: boolean }[]
      const text = parts.filter((x) => !x.thought).map((x) => x.text ?? '').join('').trim()
      return text ? { ok: true, text } : { ok: false, error: '빈 답' }
    }
    return { ok: false, error: '알 수 없는 AI' }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '응답 시간 초과' : '연결 오류' }
  } finally {
    clearTimeout(timer)
  }
}

/** 외부 AI 한 번 부른 값(달러) — 금액을 돌려주지 않아 넉넉하게 어림잡은 값이다. */
const EXTERNAL_COST: Record<string, number> = { perplexity: 0.06, openai: 0.1, gemini: 0.03 }

/** 팀원 한 명에게 일을 맡긴다. 외부 AI 가 배정된 팀원이면 먼저 그 AI 로, 실패하면 Claude 가 대신한다. */
async function runAgent(apiKey: string, agentKey: string, system: string, user: string, opts: { maxTokens?: number; timeLeft?: () => number } = {}): Promise<AiResult & { searched?: boolean; fallback?: string }> {
  const agent = AGENTS[agentKey]
  const claudeOpts = (): { maxTokens?: number; timeoutMs?: number } => ({ maxTokens: opts.maxTokens, timeoutMs: opts.timeLeft?.() })
  const pid = providerOf(agentKey)
  let fallback = ''
  let spent = 0
  let estimated = false
  if (pid !== 'claude') {
    const ext = await callExternal(pid, system, user)
    spent = EXTERNAL_COST[pid] ?? 0
    estimated = true
    if (ext.ok) return { ok: true, text: ext.text, searched: pid === 'perplexity', provider: PROVIDER_LABEL[pid], costUsd: spent, estimated }
    fallback = `${PROVIDER_LABEL[pid]} 호출 실패(${ext.error}) — 이번 차례는 Claude 가 대신 답했습니다.`
  }
  let searched = false
  let res = await callClaude(apiKey, system, user, agent.search ? { ...claudeOpts(), search: true } : claudeOpts())
  spent += res.costUsd ?? 0
  estimated = estimated || res.estimated === true
  if (agent.search && res.ok) searched = true
  // 웹 검색 도구를 쓸 수 없는 환경이면 검색 없이 한 번 더
  if (agent.search && !res.ok) {
    res = await callClaude(apiKey, `${system}\n(지금은 웹 검색을 쓸 수 없습니다. 알고 있는 범위에서 답하고, 최신 여부를 확인하지 못했다고 밝히세요.)`, user, claudeOpts())
    spent += res.costUsd ?? 0
    estimated = estimated || res.estimated === true
  }
  return { ok: res.ok, text: res.text, error: res.error, searched, provider: 'Claude', costUsd: spent, estimated, ...(fallback ? { fallback } : {}) }
}

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 대표·관리자의 휴대폰·PC 로 알림. 실패해도 일은 계속된다. */
async function pushAdmins(admin: any, title: string, body: string, tag: string): Promise<void> {
  try {
    const pub = Deno.env.get('VAPID_PUBLIC_KEY')
    const priv = Deno.env.get('VAPID_PRIVATE_KEY')
    if (!pub || !priv) return
    const { data: people } = await admin.from('profiles').select('id').in('role', ['owner', 'admin']).eq('status', 'active')
    const ids = (people ?? []).map((p: { id: string }) => p.id)
    if (!ids.length) return
    const { data: subs } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').in('user_id', ids)
    webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'https://sj-invest.pages.dev', pub, priv)
    const payload = JSON.stringify({ title, body: body.slice(0, 120), url: '/?view=company-board', tag })
    const gone: string[] = []
    await Promise.all((subs ?? []).map(async (s: { id: string; endpoint: string; p256dh: string; auth: string }) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, timeout: 8000 })
      } catch (e) {
        const code = (e as { statusCode?: number })?.statusCode
        if (code === 404 || code === 410) gone.push(s.id)
      }
    }))
    if (gone.length) await admin.from('push_subscriptions').delete().in('id', gone)
  } catch {
    /* 알림은 덤 — 본 작업을 막지 않는다 */
  }
}

/** 회사 상황판 진행에 필요한 것들. timeLeft: 서버 실행 시간 제한(150초) 안에서 AI 를 기다릴 수 있는 시간 */
function jobDeps(admin: any, apiKey: string): JobDeps {
  const started = Date.now()
  const timeLeft = (): number => Math.max(20_000, Math.min(110_000, started + 140_000 - Date.now()))
  return {
    admin,
    agents: AGENTS,
    common: () => common(boardFacts()),
    askClaude: async (system, user, opts) => ({ ...(await callClaude(apiKey, system, user, { maxTokens: opts.maxTokens, timeoutMs: timeLeft() })), provider: 'Claude' }),
    askAgent: (agentKey, system, user) => runAgent(apiKey, agentKey, system, user, { maxTokens: 6000, timeLeft }),
    push: (title, body, tag) => pushAdmins(admin, title, body, tag)
  }
}

/** 응답을 먼저 돌려주고 뒤에서 계속 일한다(화면을 닫아도 계속된다). */
async function inBackground(work: Promise<unknown>): Promise<void> {
  const safe = work.catch((e) => console.error('company-board job', e instanceof Error ? e.message : 'error'))
  const runtime = (globalThis as any).EdgeRuntime
  if (runtime?.waitUntil) runtime.waitUntil(safe)
  else await safe
}

function serviceClient(): any {
  return createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
}

/** 예약 작업(1분마다, 할 일이 있을 때만)이 부르는 입구 — Vault 의 비밀값으로만 통과한다. */
async function jobTick(secret: string): Promise<Response> {
  const admin = serviceClient()
  const { data: okAuth } = await admin.rpc('check_cron_secret', { s: secret })
  if (okAuth !== true) return json({ success: false, error: 'unauthorized' }, 401)
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING' }, 503)
  await inBackground(processJobs(jobDeps(admin, apiKey)))
  return json({ success: true })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST only' }, 405)

  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret) return jobTick(cronSecret)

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

  let body: { mode?: string; agent?: string; command?: string; instruction?: string; transcript?: unknown; needTitle?: boolean }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '잘못된 요청입니다.' }, 400)
  }
  const mode = String(body.mode ?? '')
  // 팀 구성 조회 — 지금 각 팀원을 어떤 AI 가 맡는지(AI 호출 없음)
  if (mode === 'team') return json({ success: true, team: Object.fromEntries(Object.keys(AGENT_NAMES).map((k) => [k, PROVIDER_LABEL[providerOf(k)]])) })
  // 회사 상황판 — 저장은 서버가 하고, AI 일은 응답을 돌려준 뒤 뒤에서 계속한다.
  if (mode.startsWith('job-')) {
    const key = Deno.env.get('ANTHROPIC_API_KEY')
    if (!key) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)
    const deps = jobDeps(serviceClient(), key)
    const reply = await handleJobAction(deps, mode, body as Record<string, unknown>, uid)
    if (reply.kick) await inBackground(processJobs(deps))
    return json(reply.body, reply.status)
  }
  const command = String(body.command ?? '').trim().slice(0, 6000)
  if (!command) return json({ success: false, error: '명령이 비어 있습니다.' }, 400)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }, 503)

  // 하루 한도 — 오늘 저장된 AI 발언 수 기준
  const dayStart = new Date()
  dayStart.setUTCHours(dayStart.getUTCHours() - 24)
  const { count } = await caller.from('ai_room_messages').select('id', { count: 'exact', head: true }).eq('owner_id', uid).neq('author', 'user').gte('created_at', dayStart.toISOString())
  if ((count ?? 0) >= DAILY_LIMIT) return json({ success: false, error: `하루 한도(${DAILY_LIMIT}회)를 넘었습니다. 내일 다시 시도해 주세요.` }, 429)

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
      common(),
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
    const agentKey = String(body.agent ?? '')
    const agent = AGENTS[agentKey]
    const instruction = String(body.instruction ?? '').trim().slice(0, 1500)
    if (!agent || !instruction) return json({ success: false, error: '팀원 또는 지시가 올바르지 않습니다.' }, 400)
    const system = [common(), agent.system, '', '지금은 "작업" 단계입니다. 팀장이 맡긴 일만 수행해 결과를 씁니다. 다른 팀원의 일을 대신하지 않습니다. 마크다운 제목·목록을 써도 됩니다.'].join('\n')
    const user = `대표의 명령:\n${command}\n\n팀장이 나에게 맡긴 일:\n${instruction}${context}`
    const res = await runAgent(apiKey, agentKey, system, user)
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    return json({ success: true, text: res.text, searched: res.searched === true, provider: res.provider, ...(res.fallback ? { fallback: res.fallback } : {}) })
  }

  if (mode === 'spec') {
    // 기획서 모드 — 대표가 만들고 싶은 기능을 말하면, 빠진 것을 한 번에 묻고(ask) 개발 담당이 중간 질문 없이 만들 수 있는 기획서(ready)를 쓴다.
    const asked = /\[팀장\][\s\S]*기획서 질문/.test(transcript)
    const system = [
      common(),
      AGENTS.lead.system,
      '',
      '지금은 "기획서" 모드입니다. 대표가 사내 앱(SJ OS)에 만들고 싶은 기능·화면을 말합니다.',
      '목표: 개발 담당(Claude Code)이 대표에게 다시 묻지 않고 처음부터 끝까지 만들 수 있는 기획서. 만든 뒤 "이게 아닌데"가 나오지 않게, 원하는 그림을 만들기 전에 확정하는 것이 핵심입니다.',
      '',
      '출력 형식(반드시 지킴): 첫 줄 "STATUS: ask" 또는 "STATUS: ready", 둘째 줄 "TITLE: 기능 이름(6~16자)", 셋째 줄 "---", 그 아래 본문.',
      '',
      '판단:',
      '· 아래 항목 중 결과를 크게 바꾸는 것이 비어 있으면 STATUS: ask — 본문 첫 줄에 "기획서 질문"이라고 쓰고, 꼭 필요한 질문만 번호를 붙여 최대 6개. 각 질문 끝에 "(추천: …)"으로 기본값을 붙여 대표가 "추천대로"라고만 답해도 되게 합니다. 합리적으로 정할 수 있는 것은 묻지 말고 가정으로 처리합니다.',
      '· 대표가 "추천대로/알아서/그냥 진행"이라고 하거나, 이미 한 번 질문했으면 다시 묻지 말고 STATUS: ready 로 기획서를 씁니다. 남은 불확실한 것은 "가정한 것"에 적습니다.',
      asked ? '· 이 방에서는 이미 질문을 한 번 했습니다. 이번에는 반드시 STATUS: ready 로 기획서를 씁니다.' : '',
      '확인할 항목: 누가 쓰는가(대표·총무·FC, PC·폰) / 어느 메뉴에 두는가 / 화면에 무엇이 어떤 순서로 보이는가(표라면 행·열과 예시 숫자) / 무엇을 넣으면 무엇이 나오는가 / 계산·분류 규칙 / 예외 경우 / 저장 여부와 누가 볼 수 있는가 / 무엇이 되면 완성인가.',
      '',
      'STATUS: ready 본문 — 아래 제목을 그대로 쓰는 마크다운 기획서:',
      '## 1. 한 줄 요약',
      '## 2. 누가, 어디서 쓰나',
      '## 3. 화면 구성 — 화면을 글로 그립니다. ``` 코드 블록 안에 칸·표를 실제 예시 숫자와 함께 배치해 "이렇게 보인다"를 보여 줍니다. PC 와 폰이 다르면 둘 다.',
      '## 4. 동작 규칙 — 번호 목록. 계산식·분류 기준·정렬 순서를 숫자 예와 함께.',
      '## 5. 예외와 주의 — 값이 없을 때, 여러 개일 때, 틀리면 손해가 나는 부분.',
      '## 6. 저장과 권한',
      '## 7. 대표가 줄 자료 — 실제 예시 파일·화면 캡처·샘플 숫자 등(고객 실명·주민번호는 가리고). 없으면 "없음".',
      '## 8. 완성 기준 — "- [ ] …" 체크 목록. 대표가 화면에서 눈으로 확인할 수 있는 문장으로 5~10개.',
      '## 9. 가정한 것 — 묻지 않고 정한 것. 틀리면 대표가 고칠 수 있게.',
      '## 10. 이번에 안 하는 것',
      '',
      '규칙: 기존 SJ OS 에 실제로 어떤 화면·기능이 있는지는 이 방에서 볼 수 없습니다. 아는 척하지 말고 "기존 화면 확인 필요"라고 적습니다. 대표가 말하지 않은 큰 기능을 덧붙이지 않습니다. 쉬운 말로 씁니다.'
    ].filter((x) => x !== '').join('\n')
    const res = await callClaude(apiKey, system, `대표의 말:\n${command}${context}`, { maxTokens: 7000 })
    if (!res.ok) return json({ success: false, error: res.error }, 502)
    const raw = res.text ?? ''
    const status = /^\s*STATUS:\s*ready/im.test(raw) ? 'ready' : /^\s*STATUS:\s*ask/im.test(raw) ? 'ask' : /^##\s*1\./m.test(raw) ? 'ready' : 'ask'
    const title = (raw.match(/^\s*TITLE:\s*(.+)$/im)?.[1] ?? '').replace(/["'`]/g, '').trim().slice(0, 24)
    const cut = raw.search(/^\s*---\s*$/m)
    const text = (cut >= 0 ? raw.slice(cut).replace(/^\s*---\s*\n?/, '') : raw.replace(/^\s*(STATUS|TITLE):.*\n?/gim, '')).trim()
    return json({ success: true, text: text || raw, specStatus: status, ...(title ? { title } : {}) })
  }

  if (mode === 'final') {
    const system = [
      common(),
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
