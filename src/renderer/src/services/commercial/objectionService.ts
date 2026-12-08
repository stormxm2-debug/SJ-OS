import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { prepareFiles } from '@renderer/services/insurance-claim/claimExpertService'
import { shrinkPdfForReading } from './policyPdfShrink'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 거절 대응 RP (2026-12-08 대표 지시) — 증권분석 상담 때 고객 거절 멘트를 FC가 자연스럽게 외워 소개까지 끌어오게.
 *  - 목록: company_scripts(key='objections')에 JSON 저장 — 대표·관리자가 자료를 올려 AI로 정리, 전 직원 열람
 *  - 외우기 기록: objection_practice (본인) — 외움 여부·RP 최고 점수
 *  - RP 대화: objection-roleplay 엣지 함수(AI가 고객 역할 + 채점)
 */

export interface ObjectionItem {
  key: string
  objection: string
  answer: string
  /** 고객이 지인에게 소개할 때 해 줄 말 (증권 표지 '소개 대화' 페이지에 들어간다) */
  friend: string
  category: string
}

export interface Practice {
  memorized: boolean
  bestScore: number | null
  tries: number
}

export interface RpLine {
  role: 'customer' | 'fc'
  text: string
}

export interface RpTurn {
  customer: string
  feedback: { score: number; good: string; fix: string; model: string } | null
  itemIndex: number | null
  handled: number
  phase: 'objection' | 'referral' | 'done'
  tip: string
}

const SCRIPT_KEY = 'objections'

async function client(): Promise<any | null> {
  try {
    await initSupabaseClient()
    return (getSupabaseClient() as any) ?? null
  } catch {
    return null
  }
}

/** 멘트 문장으로 만든 짧은 고정 키 (목록을 다시 정리해도 같은 멘트면 외움 기록이 이어진다). */
export function itemKey(objection: string): string {
  const s = objection.replace(/\s+/g, '')
  let h = 5381
  for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return `o${(h >>> 0).toString(36)}`
}

function normalize(list: unknown): ObjectionItem[] {
  if (!Array.isArray(list)) return []
  const out: ObjectionItem[] = []
  const seen = new Set<string>()
  for (const it of list as any[]) {
    const objection = String(it?.objection ?? '').trim()
    const answer = String(it?.answer ?? '').trim()
    if (!objection) continue
    const key = itemKey(objection)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, objection, answer, friend: String(it?.friend ?? '').trim(), category: String(it?.category ?? '기타').trim() || '기타' })
  }
  return out
}

/** 서버 없이 화면을 볼 때(데모)용 예시. */
const DEMO_ITEMS = normalize([
  { objection: '보험은 지금 있는 걸로 충분해요.', answer: '네, 잘 준비해 두셨어요. 그래서 오늘은 새로 드는 게 아니라, 지금 보험이 실제로 얼마나 나오는지 확인만 해 드리려는 거예요. 10분이면 됩니다.', friend: '나도 그런 줄 알았는데, 점검받아 보니 겹치는 것도 있고 빠진 것도 있더라. 무료니까 한번 받아 봐.', category: '이미 있음' },
  { objection: '보험료가 너무 부담돼서요.', answer: '그 부담을 줄이려고 분석을 해 드리는 거예요. 중복된 걸 정리하면 오히려 보험료가 줄어드는 경우가 많습니다.', friend: '오히려 새는 보험료를 줄여 주더라. 가입하라고 조르는 거 전혀 없어.', category: '보험료' },
  { objection: '주변에 소개할 사람이 딱히 없는데요.', answer: '부담 갖지 마세요. 최근에 보험 얘기하신 분이나 아이 낳은 지인 한 분만 떠올려 주세요. 제가 똑같이 무료로 점검만 해 드릴게요.', category: '소개 거절' }
])

export async function loadObjections(): Promise<{ ok: boolean; items: ObjectionItem[]; updatedAt?: string; error?: string }> {
  const c = await client()
  if (!c) return { ok: true, items: DEMO_ITEMS }
  try {
    const { data, error } = await c.from('company_scripts').select('content, updated_at').eq('key', SCRIPT_KEY).maybeSingle()
    if (error) return { ok: false, items: [], error: '거절 멘트를 불러오지 못했습니다.' }
    if (!data?.content) return { ok: true, items: [] }
    const parsed = JSON.parse(String(data.content))
    return { ok: true, items: normalize(parsed?.items ?? parsed), updatedAt: data.updated_at }
  } catch {
    return { ok: false, items: [], error: '거절 멘트 형식이 올바르지 않습니다.' }
  }
}

/** 대표·관리자: 목록 저장 (RLS로 강제). */
export async function saveObjections(items: ObjectionItem[]): Promise<{ ok: boolean; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const uid = (await c.auth.getSession())?.data?.session?.user?.id
  const content = JSON.stringify({ items: normalize(items).map(({ objection, answer, friend, category }) => ({ objection, answer, friend, category })) })
  const { error } = await c.from('company_scripts').upsert({ key: SCRIPT_KEY, content, updated_by: uid ?? null, updated_at: new Date().toISOString() })
  if (error) return { ok: false, error: /policy|permission|security/i.test(error.message ?? '') ? '대표·관리자만 저장할 수 있습니다.' : '저장에 실패했습니다.' }
  return { ok: true }
}

async function invoke(body: unknown, timeoutMs: number): Promise<{ ok: boolean; data?: any; error?: string }> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const c = await client()
  const token = (await c?.auth?.getSession())?.data?.session?.access_token
  if (!token) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  const ctrl = new AbortController()
  const t = window.setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`${base}/objection-roleplay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: ctrl.signal
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok && data?.success) return { ok: true, data }
    const msg = String(data?.error ?? '')
    if (/credit balance|billing/i.test(msg)) return { ok: false, error: 'AI(Claude) 이용 크레딧이 부족합니다. 대표님께 충전을 요청해 주세요.' }
    return { ok: false, error: msg || 'AI 요청에 실패했습니다.' }
  } catch {
    return { ok: false, error: 'AI 응답이 늦습니다. 잠시 후 다시 시도해 주세요.' }
  } finally {
    window.clearTimeout(t)
  }
}

/** 대표: 자료(PDF·사진 파일 또는 붙여넣은 글) → AI가 거절 멘트·모범 답변으로 정리. */
export async function extractObjections(input: { files?: File[]; text?: string }): Promise<{ ok: boolean; items: ObjectionItem[]; error?: string }> {
  const toRead: File[] = []
  for (const f of input.files ?? []) {
    const isPdf = f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    if (isPdf) {
      try {
        toRead.push(...(await shrinkPdfForReading(f)).files)
      } catch {
        return { ok: false, items: [], error: `"${f.name}" PDF를 열지 못했습니다.` }
      }
    } else toRead.push(f)
  }
  let files: unknown[] = []
  if (toRead.length) {
    const prepared = await prepareFiles(toRead.slice(0, 6))
    if (!prepared.ok) return { ok: false, items: [], error: prepared.error }
    files = prepared.docs
  }
  const res = await invoke({ mode: 'extract', files, text: input.text ?? '' }, 170000)
  if (!res.ok) return { ok: false, items: [], error: res.error }
  return { ok: true, items: normalize(res.data?.items) }
}

/** RP 한 턴 — 지금까지 대화를 보내면 AI 고객의 다음 대사 + (직전 FC 답변) 채점. */
export async function rpTurn(items: ObjectionItem[], history: RpLine[], target: number): Promise<{ ok: boolean; turn?: RpTurn; error?: string }> {
  const res = await invoke(
    { mode: 'turn', target, items: items.map(({ objection, answer, category }) => ({ objection, answer, category })), history },
    60000
  )
  if (!res.ok) return { ok: false, error: res.error }
  return { ok: true, turn: res.data?.turn as RpTurn }
}

export async function loadPractice(): Promise<Record<string, Practice>> {
  const c = await client()
  if (!c) return {}
  const uid = (await c.auth.getSession())?.data?.session?.user?.id
  if (!uid) return {}
  const { data } = await c.from('objection_practice').select('item_key, memorized, best_score, tries').eq('staff_id', uid)
  const out: Record<string, Practice> = {}
  for (const r of (data as any[]) ?? []) out[r.item_key] = { memorized: !!r.memorized, bestScore: r.best_score ?? null, tries: r.tries ?? 0 }
  return out
}

/** 외움 표시·RP 점수 기록 (최고 점수만 남긴다). */
export async function recordPractice(key: string, patch: { memorized?: boolean; score?: number }, prev?: Practice): Promise<Practice> {
  const next: Practice = {
    memorized: patch.memorized ?? prev?.memorized ?? false,
    bestScore: patch.score != null ? Math.max(patch.score, prev?.bestScore ?? 0) : prev?.bestScore ?? null,
    tries: (prev?.tries ?? 0) + (patch.score != null ? 1 : 0)
  }
  const c = await client()
  const uid = (await c?.auth?.getSession())?.data?.session?.user?.id
  if (c && uid) {
    await c.from('objection_practice').upsert({
      staff_id: uid,
      item_key: key,
      memorized: next.memorized,
      best_score: next.bestScore,
      tries: next.tries,
      updated_at: new Date().toISOString()
    })
  }
  return next
}
