import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'

/**
 * AI 협업방 — 대표가 명령을 넣으면 AI 팀(팀장·조사·분석·작성·검토)이 나눠 처리한다.
 * 순서: 팀장 계획(plan) → 팀원 작업(work, 차례로) → 팀장 정리(final).
 * 팀원 한 차례마다 ai-room 엣지함수를 한 번 부르고, 결과를 방(ai_room_messages)에 저장한다.
 * 팀원별 AI 는 서버가 정한다(키가 등록된 외부 AI — 조사=퍼플렉시티·분석=제미나이·검토=GPT, 없으면 Claude).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type AgentKey = 'lead' | 'research' | 'analyst' | 'writer' | 'reviewer'

export interface AgentInfo {
  key: AgentKey
  name: string
  role: string
  /** 말풍선 표시색(고정 hex) */
  color: string
  bg: string
}

export const AGENTS: AgentInfo[] = [
  { key: 'lead', name: '팀장', role: '총괄 · 일 나누기 · 최종 정리', color: '#0e1e3a', bg: '#e6c877' },
  { key: 'research', name: '조사 담당', role: '사실 · 최신 정보 · 출처', color: '#075985', bg: '#e0f2fe' },
  { key: 'analyst', name: '분석 담당', role: '비교 · 계산 · 판단 근거', color: '#5b21b6', bg: '#ede9fe' },
  { key: 'writer', name: '작성 담당', role: '안내문 · 문자 · 기획서 완성본', color: '#065f46', bg: '#d1fae5' },
  { key: 'reviewer', name: '검토 담당', role: '틀린 곳 · 빠진 조건 · 위험 지적', color: '#be123c', bg: '#ffe4e6' }
]
export const agentOf = (key: string): AgentInfo | undefined => AGENTS.find((a) => a.key === key)

export interface AiRoom {
  id: string
  title: string
  updatedAt: string
}
export interface AiRoomMessage {
  id: string
  roomId: string
  /** 'user' 또는 팀원 키 */
  author: string
  content: string
  createdAt: string
  /** 조사 담당이 웹 검색을 썼는지 등 */
  meta?: Record<string, unknown> | null
}

async function db(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

export async function listRooms(): Promise<{ ok: boolean; rooms: AiRoom[]; error?: string }> {
  const c = await db()
  if (!c) return { ok: false, rooms: [], error: '서버 연결 후 사용할 수 있습니다.' }
  const { data, error } = await c.from('ai_rooms').select('id, title, updated_at').order('updated_at', { ascending: false }).limit(100)
  if (error) return { ok: false, rooms: [], error: '방 목록을 불러오지 못했습니다.' }
  return { ok: true, rooms: ((data as any[]) ?? []).map((r) => ({ id: String(r.id), title: String(r.title ?? ''), updatedAt: String(r.updated_at ?? '') })) }
}

export async function createRoom(title: string): Promise<{ ok: boolean; room?: AiRoom; error?: string }> {
  const c = await db()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const name = title.trim().slice(0, 60) || '새 협업방'
  const { data, error } = await c.from('ai_rooms').insert({ title: name }).select('id, title, updated_at').single()
  if (error || !data) return { ok: false, error: '방을 만들지 못했습니다. 대표·관리자 계정인지 확인해 주세요.' }
  return { ok: true, room: { id: String(data.id), title: String(data.title), updatedAt: String(data.updated_at) } }
}

export async function renameRoom(id: string, title: string): Promise<boolean> {
  const c = await db()
  if (!c) return false
  const { error } = await c.from('ai_rooms').update({ title: title.trim().slice(0, 60) || '새 협업방' }).eq('id', id)
  return !error
}

export async function deleteRoom(id: string): Promise<boolean> {
  const c = await db()
  if (!c) return false
  const { error } = await c.from('ai_rooms').delete().eq('id', id)
  return !error
}

export async function listMessages(roomId: string): Promise<{ ok: boolean; messages: AiRoomMessage[]; error?: string }> {
  const c = await db()
  if (!c) return { ok: false, messages: [], error: '서버 연결 후 사용할 수 있습니다.' }
  const { data, error } = await c.from('ai_room_messages').select('id, room_id, author, content, meta, created_at').eq('room_id', roomId).order('created_at', { ascending: true }).limit(500)
  if (error) return { ok: false, messages: [], error: '대화를 불러오지 못했습니다.' }
  return { ok: true, messages: ((data as any[]) ?? []).map(mapMessage) }
}

function mapMessage(r: any): AiRoomMessage {
  return { id: String(r.id), roomId: String(r.room_id), author: String(r.author), content: String(r.content ?? ''), createdAt: String(r.created_at ?? ''), meta: r.meta ?? null }
}

async function saveMessage(roomId: string, author: string, content: string, meta?: Record<string, unknown>): Promise<AiRoomMessage | null> {
  const c = await db()
  if (!c) return null
  const { data, error } = await c.from('ai_room_messages').insert({ room_id: roomId, author, content, meta: meta ?? null }).select('id, room_id, author, content, meta, created_at').single()
  if (error || !data) return null
  void c.from('ai_rooms').update({ updated_at: new Date().toISOString() }).eq('id', roomId)
  return mapMessage(data)
}

interface CallResult {
  ok: boolean
  text?: string
  steps?: { agent: AgentKey; instruction: string }[]
  searched?: boolean
  title?: string
  /** 이 차례를 실제로 맡은 AI 이름(Claude·퍼플렉시티·GPT·제미나이) */
  provider?: string
  /** 외부 AI 가 실패해 Claude 가 대신했을 때의 안내 문구 */
  fallback?: string
  team?: Record<string, string>
  /** 기획서 모드 결과: 'ask' = 질문, 'ready' = 기획서 완성 */
  specStatus?: 'ask' | 'ready'
  error?: string
}

/** ai-room 엣지 함수 한 번 부르기 (AI 협업방 · 회사 상황판 공용) */
export async function postAiRoom(body: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  const c = await db()
  if (!base || !anon || !c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { data: sess } = await c.auth.getSession()
  const token = sess?.session?.access_token
  if (!token) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 150000)
  try {
    const res = await fetch(`${base}/ai-room`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok || !data?.success) return { ok: false, error: String(data?.error ?? `AI 팀 호출 실패 (HTTP ${res.status})`) }
    return { ok: true, data }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '응답 시간이 초과되었습니다. 다시 시도해 주세요.' : '서버에 연결할 수 없습니다.' }
  } finally {
    window.clearTimeout(timer)
  }
}

async function callAiRoom(body: Record<string, unknown>): Promise<CallResult> {
  const r = await postAiRoom(body)
  if (!r.ok) return r
  const data = r.data
  return {
    ok: true,
    text: String(data.text ?? ''),
    steps: Array.isArray(data.steps) ? (data.steps as { agent: AgentKey; instruction: string }[]) : [],
    title: typeof data.title === 'string' ? data.title : undefined,
    searched: Boolean(data.searched),
    provider: typeof data.provider === 'string' ? data.provider : undefined,
    fallback: typeof data.fallback === 'string' ? data.fallback : undefined,
    team: data.team && typeof data.team === 'object' ? (data.team as Record<string, string>) : undefined,
    specStatus: data.specStatus === 'ready' ? 'ready' : data.specStatus === 'ask' ? 'ask' : undefined
  }
}

/** 방의 대화를 AI 에게 넘길 모양으로 — 최근 것 위주. */
function toTranscript(messages: AiRoomMessage[]): { name: string; content: string }[] {
  return messages.slice(-16).map((m) => ({ name: m.author === 'user' ? '대표' : (agentOf(m.author)?.name ?? m.author), content: m.content }))
}

/** 지금 각 팀원을 어떤 AI 가 맡는지(서버에 등록된 키 기준). 못 불러오면 빈 객체 — 화면은 Claude 로 표시한다. */
export async function fetchTeam(): Promise<Record<string, string>> {
  const r = await callAiRoom({ mode: 'team' })
  return r.ok && r.team ? r.team : {}
}

export interface RunEvents {
  /** 새 메시지가 저장될 때마다 (대표 명령 포함) */
  onMessage: (m: AiRoomMessage) => void
  /** 지금 일하는 팀원 (null = 끝) */
  onWorking: (agent: AgentKey | null, note?: string) => void
  /** 팀장이 정한 진행 순서 */
  onPlan?: (steps: { agent: AgentKey; instruction: string }[]) => void
}

/**
 * 명령 한 건을 끝까지 진행한다. history 는 이 방의 지금까지 대화(명령 저장 전).
 * 중간에 실패하면 거기서 멈추고 사유를 돌려준다(그때까지의 대화는 방에 남는다).
 */
export async function runCommand(roomId: string, command: string, history: AiRoomMessage[], ev: RunEvents, opts: { autoTitle?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
  const text = command.trim()
  if (!text) return { ok: false, error: '명령을 입력해 주세요.' }
  const log: AiRoomMessage[] = [...history]
  const push = (m: AiRoomMessage | null): boolean => {
    if (!m) return false
    log.push(m)
    ev.onMessage(m)
    return true
  }

  if (!push(await saveMessage(roomId, 'user', text))) return { ok: false, error: '명령을 저장하지 못했습니다. 대표·관리자 계정인지 확인해 주세요.' }

  try {
    // 1) 팀장 계획
    ev.onWorking('lead', '명령을 읽고 일을 나누는 중')
    const plan = await callAiRoom({ mode: 'plan', command: text, transcript: toTranscript(log.slice(0, -1)), needTitle: Boolean(opts.autoTitle) })
    if (!plan.ok) return { ok: false, error: plan.error }
    // 방 이름이 첫 명령 그대로면 팀장이 지은 주제 이름으로 바꾼다(실패해도 진행에는 영향 없음).
    if (opts.autoTitle && plan.title) await renameRoom(roomId, plan.title)
    const steps = (plan.steps ?? []).filter((s) => agentOf(s.agent))
    push(await saveMessage(roomId, 'lead', plan.text || '진행하겠습니다.', steps.length ? { kind: 'plan', steps } : { kind: 'answer' }))
    ev.onPlan?.(steps)
    if (steps.length === 0) return { ok: true }

    // 2) 팀원 작업 — 차례로, 앞사람 결과를 보고 이어서
    for (const s of steps) {
      ev.onWorking(s.agent, s.instruction)
      const res = await callAiRoom({ mode: 'work', agent: s.agent, command: text, instruction: s.instruction, transcript: toTranscript(log) })
      if (!res.ok) return { ok: false, error: `${agentOf(s.agent)?.name ?? s.agent}: ${res.error}` }
      push(await saveMessage(roomId, s.agent, res.text ?? '', { kind: 'work', instruction: s.instruction, searched: Boolean(res.searched), ...(res.provider ? { provider: res.provider } : {}), ...(res.fallback ? { fallback: res.fallback } : {}) }))
    }

    // 3) 팀장 정리
    ev.onWorking('lead', '팀원 결과를 모아 정리하는 중')
    const fin = await callAiRoom({ mode: 'final', command: text, transcript: toTranscript(log) })
    if (!fin.ok) return { ok: false, error: fin.error }
    push(await saveMessage(roomId, 'lead', fin.text ?? '', { kind: 'final' }))
    return { ok: true }
  } finally {
    ev.onWorking(null)
  }
}

/**
 * 기획서 모드 — 만들고 싶은 기능을 말하면 팀장이 빠진 것을 한 번에 묻거나(spec-ask) 개발용 기획서(spec)를 쓴다.
 * 기획서가 나오면 화면에서 '개발 요청함으로 보내기'로 개발 담당에게 넘긴다.
 */
export async function runSpec(roomId: string, command: string, history: AiRoomMessage[], ev: RunEvents, opts: { autoTitle?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
  const text = command.trim()
  if (!text) return { ok: false, error: '만들고 싶은 것을 적어 주세요.' }
  const saved = await saveMessage(roomId, 'user', text, { kind: 'spec-input' })
  if (!saved) return { ok: false, error: '내용을 저장하지 못했습니다. 대표·관리자 계정인지 확인해 주세요.' }
  ev.onMessage(saved)
  try {
    ev.onWorking('lead', '기획서에 필요한 것을 확인하는 중')
    const res = await callAiRoom({ mode: 'spec', command: text, transcript: toTranscript(history) })
    if (!res.ok) return { ok: false, error: res.error }
    if (opts.autoTitle && res.title) await renameRoom(roomId, res.title)
    const ready = res.specStatus === 'ready'
    const m = await saveMessage(roomId, 'lead', res.text ?? '', ready ? { kind: 'spec', title: res.title ?? '' } : { kind: 'spec-ask' })
    if (m) ev.onMessage(m)
    return { ok: true }
  } finally {
    ev.onWorking(null)
  }
}
