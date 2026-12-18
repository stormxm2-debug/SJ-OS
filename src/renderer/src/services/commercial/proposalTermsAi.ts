import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { groupIntoLines, mergeLineIntoWords, type PageItems } from '@renderer/services/commercial/proposalParser'
export { coreName, findCoverageSnippet, findPersonNames, maskPersonal } from '@renderer/services/commercial/proposalTermsText'

/**
 * 약관 비교 2단계 — 제안서의 '보장내용' 설명 문구를 AI가 읽어 담보별 조건을 정리한다.
 *
 * 대표 결정(2026-12): 담보 설명 문구는 AI로 보내도 된다. 단,
 * - 담보마다 그 담보를 설명하는 짧은 문구(최대 450자)만 보낸다. 제안서 전체·파일명은 보내지 않는다.
 * - 보내기 전에 고객 이름·주민번호·전화번호·나이를 가린다.
 * - 결과는 화면 메모리에만 두고 저장하지 않는다.
 */

/** 페이지 글자를 줄 단위 문자열로 — 분석할 때 한 번 만들어 문서에 붙여 둔다(메모리만). */
export function pageLinesOf(pages: PageItems[]): string[] {
  const out: string[] = []
  for (const page of pages) {
    for (const line of groupIntoLines(page.items)) {
      const text = mergeLineIntoWords(line)
        .map((w) => w.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (text) out.push(text)
    }
  }
  return out
}

export interface TermsCompanyInput {
  company: string
  name: string
  term: string
  text: string
}

export interface TermsCoverageInput {
  key: string
  label: string
  companies: TermsCompanyInput[]
}

export interface TermsCompanyResult {
  company: string
  /** 보장 범위 한 줄 */
  scope: string
  reduction: string
  waiting: string
  limit: string
}

export interface TermsCoverageResult {
  key: string
  companies: TermsCompanyResult[]
  /** 회사끼리 다른 점 한 줄 */
  diff: string
}

async function bearer(): Promise<string | undefined> {
  const anon = getSupabaseAnonKey()
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as {
      auth?: { getSession: () => Promise<{ data?: { session?: { access_token?: string } } }> }
    } | null
    const { data } = (await client?.auth?.getSession()) ?? {}
    return data?.session?.access_token ?? anon
  } catch {
    return anon
  }
}

const str = (v: unknown, max = 120): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

export async function requestTermsAi(coverages: TermsCoverageInput[]): Promise<{ ok: boolean; items?: TermsCoverageResult[]; error?: string }> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: 'AI 조건 읽기는 서버 연결 후 사용할 수 있습니다.' }
  if (coverages.length === 0) return { ok: false, error: '제안서에서 담보 설명 문구를 찾지 못했습니다.' }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 90000)
  try {
    const token = (await bearer()) ?? anon
    const res = await fetch(`${base}/proposal-terms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ coverages }),
      signal: controller.signal
    })
    const data = (await res.json().catch(() => null)) as { success?: boolean; error?: string; items?: unknown[] } | null
    if (res.status === 404) return { ok: false, error: 'AI 조건 읽기 기능이 아직 서버에 설치되지 않았습니다.' }
    if (!res.ok || !data?.success || !Array.isArray(data.items)) return { ok: false, error: data?.error ?? `AI 조건 읽기 실패 (HTTP ${res.status})` }
    const items: TermsCoverageResult[] = data.items
      .map((raw) => {
        const r = (raw ?? {}) as Record<string, unknown>
        const companies = (Array.isArray(r.companies) ? r.companies : []).map((c) => {
          const o = (c ?? {}) as Record<string, unknown>
          return { company: str(o.company, 40), scope: str(o.scope), reduction: str(o.reduction, 60), waiting: str(o.waiting, 60), limit: str(o.limit, 60) }
        })
        return { key: str(r.key, 200), companies: companies.filter((c) => c.company), diff: str(r.diff, 160) }
      })
      .filter((it) => it.key)
    return { ok: true, items }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? 'AI 응답이 늦어 중단했습니다. 잠시 후 다시 시도해주세요.' : 'AI 서버에 연결하지 못했습니다.' }
  } finally {
    window.clearTimeout(timer)
  }
}
