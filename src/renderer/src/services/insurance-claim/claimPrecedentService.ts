import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { matchPrecedents, type ClaimPrecedent, type PrecedentStatus } from './claimPrecedentMatch'

export type { ClaimPrecedent, PrecedentStatus } from './claimPrecedentMatch'
export { matchPrecedents } from './claimPrecedentMatch'

/**
 * 판례·분쟁조정 자료 (`claim_precedents`) — 청구비서 '최대한 받기'의 근거.
 *  - 대표·관리자가 승인(approved)한 것만 AI 종합 계산에 쓴다.
 *  - 승인 대기·뺀 것은 대표·관리자만 본다 (RLS 강제).
 * 서버 연결이 없으면 빈 목록 — 분석은 판례 없이 그대로 돈다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

async function db(): Promise<any | null> {
  try {
    await initSupabaseClient()
    return getSupabaseClient() as any
  } catch {
    return null
  }
}

const COLS = 'id, issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified, approved_at, created_at'

function rowToPrecedent(r: any): ClaimPrecedent {
  return {
    id: String(r.id),
    issue: String(r.issue ?? ''),
    title: String(r.title ?? ''),
    sourceType: r.source_type === '분쟁조정' || r.source_type === '기준' ? r.source_type : '판례',
    caseNo: r.case_no ?? null,
    decidedAt: r.decided_at ?? null,
    summary: String(r.summary ?? ''),
    holding: String(r.holding ?? ''),
    favorable: r.favorable !== false,
    keywords: Array.isArray(r.keywords) ? r.keywords.map(String) : [],
    sourceUrl: r.source_url ?? null,
    status: r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending',
    origin: r.origin === 'auto' || r.origin === 'manual' ? r.origin : 'seed',
    verified: r.verified === true,
    approvedAt: r.approved_at ?? null
  }
}

/** 목록 — 직원은 승인된 것만, 대표·관리자는 전부(RLS가 거른다). */
export async function listPrecedents(): Promise<{ ok: boolean; items: ClaimPrecedent[]; error?: string }> {
  const client = await db()
  if (!client) return { ok: false, items: [], error: '서버 연결 후 사용할 수 있습니다.' }
  const { data, error } = await client.from('claim_precedents').select(COLS).order('issue').order('created_at')
  if (error) return { ok: false, items: [], error: '판례 목록을 불러오지 못했습니다.' }
  return { ok: true, items: (data ?? []).map(rowToPrecedent) }
}

/** 분석에 쓸 승인된 판례만 */
export async function listApprovedPrecedents(): Promise<ClaimPrecedent[]> {
  const res = await listPrecedents()
  return res.items.filter((p) => p.status === 'approved')
}

/** 승인·빼기·다시 대기로 — 대표·관리자만 (RLS) */
export async function setPrecedentStatus(id: string, status: PrecedentStatus): Promise<{ ok: boolean; error?: string }> {
  const client = await db()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  let approvedBy: string | null = null
  if (status === 'approved') {
    const { data } = await client.auth.getUser()
    approvedBy = data?.user?.id ?? null
  }
  const { error } = await client
    .from('claim_precedents')
    .update({ status, approved_by: approvedBy, approved_at: status === 'approved' ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq('id', id)
  return error ? { ok: false, error: '바꾸지 못했습니다. 대표·관리자만 할 수 있습니다.' } : { ok: true }
}

/** 내용 고치기 — 대표·관리자만 (RLS) */
export async function updatePrecedent(
  id: string,
  patch: Partial<Pick<ClaimPrecedent, 'title' | 'summary' | 'holding' | 'favorable' | 'keywords' | 'caseNo' | 'sourceUrl'>>
): Promise<{ ok: boolean; error?: string }> {
  const client = await db()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.title !== undefined) row.title = patch.title.slice(0, 120)
  if (patch.summary !== undefined) row.summary = patch.summary.slice(0, 600)
  if (patch.holding !== undefined) row.holding = patch.holding.slice(0, 800)
  if (patch.favorable !== undefined) row.favorable = patch.favorable
  if (patch.keywords !== undefined) row.keywords = patch.keywords.map((k) => k.trim()).filter(Boolean).slice(0, 12)
  if (patch.caseNo !== undefined) row.case_no = patch.caseNo?.trim() || null
  if (patch.sourceUrl !== undefined) row.source_url = patch.sourceUrl?.trim() || null
  const { error } = await client.from('claim_precedents').update(row).eq('id', id)
  return error ? { ok: false, error: '저장하지 못했습니다. 대표·관리자만 고칠 수 있습니다.' } : { ok: true }
}

/** 분석에 쓸 판례 묶음 — 이번 청구의 진단·담보 글자와 키워드가 맞는 승인 판례만 (최대 n개) */
export async function precedentsForClaim(texts: string[], n = 8): Promise<ClaimPrecedent[]> {
  const approved = await listApprovedPrecedents().catch(() => [])
  return matchPrecedents(approved, texts, n)
}

/**
 * 정밀 대조에서 새로 찾은 사례를 '승인 대기'로 저장 (origin=auto, 원문 미확인).
 * 같은 사건번호가 이미 있으면 DB 가 막는다 — 그 건은 조용히 건너뛴다. 저장한 개수를 돌려준다.
 */
export async function savePendingPrecedents(
  items: { issue: string; title: string; sourceType: '판례' | '분쟁조정' | '기준'; caseNo: string | null; decidedAt: string | null; summary: string; holding: string; favorable: boolean; keywords: string[]; sourceUrl: string | null }[]
): Promise<number> {
  const client = await db()
  if (!client || items.length === 0) return 0
  let saved = 0
  for (const p of items.slice(0, 10)) {
    const { error } = await client.from('claim_precedents').insert({
      issue: p.issue,
      title: p.title,
      source_type: p.sourceType,
      case_no: p.caseNo,
      decided_at: p.decidedAt,
      summary: p.summary,
      holding: p.holding,
      favorable: p.favorable,
      keywords: p.keywords,
      source_url: p.sourceUrl,
      status: 'pending',
      origin: 'auto',
      verified: false
    })
    if (!error) saved += 1
  }
  return saved
}
