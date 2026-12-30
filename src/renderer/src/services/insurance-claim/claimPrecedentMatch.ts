/**
 * 판례·분쟁조정 자료 — 타입과 '이번 청구에 관련된 판례 고르기' (서버 호출 없음, 테스트 공용).
 */
export type PrecedentStatus = 'pending' | 'approved' | 'rejected'

export interface ClaimPrecedent {
  id: string
  /** 쟁점 (예: '유사암 vs 일반암') */
  issue: string
  title: string
  sourceType: '판례' | '분쟁조정' | '기준'
  caseNo: string | null
  decidedAt: string | null
  /** 사실관계 요약 */
  summary: string
  /** 판단 — 지급/부지급과 이유 */
  holding: string
  /** 계약자(고객)에게 유리한 판단인지 */
  favorable: boolean
  keywords: string[]
  sourceUrl: string | null
  status: PrecedentStatus
  origin: 'seed' | 'auto' | 'manual'
  /** 조사 때 원문을 직접 읽어 확인했는지 */
  verified: boolean
  approvedAt?: string | null
}

const squash = (s: string): string => s.replace(/\s+/g, '').toLowerCase()

/**
 * 이번 청구의 글자(진단명·담보명·의료사실)와 판례 키워드가 겹치는 수로 고른다.
 * 겹치는 키워드가 하나도 없는 판례는 넣지 않는다 — 관련 없는 판례로 AI 가 헷갈리지 않게.
 * 같은 점수면 고객에게 유리한 판단 → 원문 확인된 것 순.
 */
export function matchPrecedents(precedents: ClaimPrecedent[], texts: string[], n = 8): ClaimPrecedent[] {
  const hay = squash(texts.filter(Boolean).join(' '))
  if (!hay) return []
  const scored = precedents
    .filter((p) => p.status === 'approved')
    .map((p) => {
      const hits = new Set(p.keywords.map(squash).filter((k) => k.length >= 2 && hay.includes(k)))
      return { p, score: hits.size }
    })
    .filter((x) => x.score > 0)
  scored.sort((a, b) => b.score - a.score || Number(b.p.favorable) - Number(a.p.favorable) || Number(b.p.verified) - Number(a.p.verified))
  return scored.slice(0, n).map((x) => x.p)
}

/** 종합 계산 요청에 실을 짧은 형태 */
export function precedentForPrompt(p: ClaimPrecedent): Record<string, unknown> {
  return {
    issue: p.issue,
    type: p.sourceType,
    caseNo: p.caseNo,
    decidedAt: p.decidedAt,
    summary: p.summary.slice(0, 200),
    holding: p.holding.slice(0, 260),
    favorable: p.favorable
  }
}
