import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { getBackendConfig } from './backendConfig'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 회사 공용 상담 멘트(대본) — public.company_scripts (key별 단일 행).
 *
 * 용도: DB 고객이 "이게 뭐예요?"라고 물을 때, FC가 전화로 "가입 후 이런 관리 제도가
 * 있다"고 설명할 멘트. 대표/관리자만 수정(RLS: is_owner_or_admin), 전 직원 열람.
 * 서버 미연결(데모/오프라인)이면 이 기기(localStorage)에 저장해 혼자 쓸 수 있다.
 */

const KEY = 'consultation'
const LOCAL_KEY = 'sj:script:consultation'

/** 대표님이 고치기 전 기본 초안 — 고객이 좋아하는 '가입 후 평생 관리' 제도 설명. */
export const DEFAULT_CONSULTATION_SCRIPT = `📞 "고객님, 저희는 보험 가입만 도와드리고 끝나는 곳이 아니라, 가입 후에도 평생 무료로 관리해 드리는 곳입니다."

[고객님들이 가장 좋아하시는 관리 제도]
• 보장분석 — 지금 들어두신 보험, 중복·부족한 부분 없는지 무료로 점검해 드려요.
• 보험금 청구 도움 — 아프거나 다치셨을 때, 서류부터 청구까지 끝까지 챙겨드립니다.
• 갱신·만기 관리 — 갱신 시점과 보험료 인상을 미리 알려드리고 맞게 조정해 드려요.
• 증권 보관 — 가입하신 모든 증권을 한곳에서 관리, 분실 걱정 없습니다.
• 정기 점검 — 1년에 한 번, 바뀐 상황(결혼·출산·이직 등)에 맞춰 다시 봐드려요.

👉 "그래서 많은 분들이 '가입보다 관리가 더 좋다'고 하십니다. 부담 없이 한번 받아보시겠어요?"`

export interface ScriptResult {
  ok: boolean
  content: string
  /** 'supabase' 서버 값 · 'local' 이 기기 저장값 · 'default' 기본 초안 */
  source: 'supabase' | 'local' | 'default'
  error?: string
}

function isSupabase(): boolean {
  return getBackendConfig().mode === 'supabase'
}

function readLocal(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_KEY) : null
  } catch {
    return null
  }
}
function writeLocal(content: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LOCAL_KEY, content)
  } catch {
    /* ignore */
  }
}

/** 공용 멘트 읽기. 서버값 → 없으면 기본 초안. 서버 미연결이면 이 기기 저장값/기본. */
export async function getConsultationScript(): Promise<ScriptResult> {
  if (!isSupabase()) {
    const local = readLocal()
    return local != null ? { ok: true, content: local, source: 'local' } : { ok: true, content: DEFAULT_CONSULTATION_SCRIPT, source: 'default' }
  }
  try {
    await initSupabaseClient()
    const c = getSupabaseClient() as any
    if (!c) return { ok: true, content: DEFAULT_CONSULTATION_SCRIPT, source: 'default' }
    const { data, error } = await c.from('company_scripts').select('content').eq('key', KEY).maybeSingle()
    if (error) return { ok: false, content: DEFAULT_CONSULTATION_SCRIPT, source: 'default', error: '멘트를 불러오지 못했습니다.' }
    const content = (data?.content as string | undefined) ?? ''
    if (!content.trim()) return { ok: true, content: DEFAULT_CONSULTATION_SCRIPT, source: 'default' }
    return { ok: true, content, source: 'supabase' }
  } catch {
    return { ok: false, content: DEFAULT_CONSULTATION_SCRIPT, source: 'default', error: '멘트를 불러오지 못했습니다.' }
  }
}

/** 공용 멘트 저장 (대표/관리자만 — RLS로 서버에서도 강제). 서버 미연결이면 이 기기에 저장. */
export async function saveConsultationScript(content: string): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabase()) {
    writeLocal(content)
    return { ok: true }
  }
  try {
    await initSupabaseClient()
    const c = getSupabaseClient() as any
    if (!c) return { ok: false, error: '서버에 연결되어 있지 않습니다.' }
    let updatedBy: string | undefined
    try {
      const { data } = await c.auth.getSession()
      updatedBy = data?.session?.user?.id ?? undefined
    } catch {
      /* ignore */
    }
    const { error } = await c
      .from('company_scripts')
      .upsert({ key: KEY, content, updated_by: updatedBy, updated_at: new Date().toISOString() }, { onConflict: 'key' })
    if (error) return { ok: false, error: '저장에 실패했습니다. 권한(대표·관리자)인지 확인해 주세요.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '저장 중 오류가 발생했습니다.' }
  }
}
