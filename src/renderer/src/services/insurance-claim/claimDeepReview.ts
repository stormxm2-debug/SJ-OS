/**
 * '판례까지 정밀 대조' — 청구해 볼 만함·어려움 담보만 다시 보내 판례·분쟁조정과 대조한 결과를 합친다.
 * 순수 함수(서버 호출 없음) — 테스트로 고정.
 *
 *  - 어려움(excluded) → 청구해 볼 만함/확실 로 오르면 회사 카드 담보로 옮긴다
 *  - 청구해 볼 만함 → 어려움으로 내려가면 '받기 어려운 담보'로 옮긴다 (이유 = 판례 근거)
 *  - 찾은 사례(citations)는 따로 돌려준다 — 앱이 '승인 대기'로 저장한다
 */
import { correctionAmount, findCoverageIndex, normCoverage } from './claimMatch'
import { parseStrings, tierOf, type ClaimTier } from './claimTiers'

export interface ReviewItemLike {
  coverage: string
  amount: number
  calc?: string
  basis: string
  basisSource: 'clause-confirmed' | 'web-confirmed' | 'policy-stated' | 'standard-estimate'
  tier?: ClaimTier
  argument?: string
  strengthen?: string[]
}
export interface ReviewResultLike {
  companies: { name: string; items: ReviewItemLike[]; subtotal: number }[]
  grandTotal: number
  excluded: { coverage: string; reason: string; hint?: string }[]
  docs: { medicalFacts: { date?: string; fact: string }[] }[]
}

export interface ReviewCitation {
  issue: string
  title: string
  sourceType: '판례' | '분쟁조정' | '기준'
  caseNo: string | null
  decidedAt: string | null
  summary: string
  holding: string
  favorable: boolean
  keywords: string[]
  sourceUrl: string | null
}

export interface ReviewOutcome {
  upgraded: number
  downgraded: number
  unchanged: number
  citations: ReviewCitation[]
}

/** '암진단비 (DB손해보험)' → { coverage: '암진단비', company: 'DB손해보험' } */
export function splitExcluded(label: string): { coverage: string; company: string } {
  const m = label.match(/^(.*?)\s*\(([^()]+)\)\s*$/)
  return m ? { coverage: m[1].trim(), company: m[2].trim() } : { coverage: label.trim(), company: '' }
}

const sameCompany = (a: string, b: string): boolean => {
  const x = normCoverage(a)
  const y = normCoverage(b)
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x))
}

/** 서버에 보낼 '다시 볼 담보' — 청구해 볼 만함 먼저, 그다음 어려움. 최대 n개 */
export function reviewTargets(result: ReviewResultLike, n = 8): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const c of result.companies) {
    for (const it of c.items) {
      if (tierOf(it) !== 'arguable') continue
      out.push({ company: c.name, coverage: it.coverage, tier: 'arguable', amount: it.amount, now: (it.argument || it.basis).slice(0, 200) })
    }
  }
  for (const e of result.excluded) {
    const { coverage, company } = splitExcluded(e.coverage)
    out.push({ company, coverage, tier: 'hard', amount: null, now: e.reason.slice(0, 200) })
  }
  return out.slice(0, n)
}

/** 의료사실 요약 (서버로 보낼 것) */
export function reviewFacts(result: ReviewResultLike): { date?: string; fact: string }[] {
  return result.docs.flatMap((d) => d.medicalFacts.map((m) => ({ ...(m.date ? { date: m.date } : {}), fact: String(m.fact).slice(0, 200) }))).slice(0, 40)
}

function parseCitation(raw: unknown): ReviewCitation | null {
  const c = (raw ?? {}) as Record<string, unknown>
  const title = String(c.title ?? '').trim()
  const holding = String(c.holding ?? '').trim()
  if (!title || !holding) return null
  const url = typeof c.sourceUrl === 'string' && /^https?:\/\//.test(c.sourceUrl) ? c.sourceUrl.slice(0, 600) : null
  const date = typeof c.decidedAt === 'string' && /^\d{4}(-\d{2})?(-\d{2})?$/.test(c.decidedAt) ? c.decidedAt : null
  const st = c.sourceType === '분쟁조정' || c.sourceType === '기준' ? c.sourceType : '판례'
  return {
    issue: String(c.issue ?? '').trim().slice(0, 60) || '기타 쟁점',
    title: title.slice(0, 120),
    sourceType: st,
    caseNo: c.caseNo ? String(c.caseNo).trim().slice(0, 120) : null,
    decidedAt: date,
    summary: String(c.summary ?? '').slice(0, 600),
    holding: holding.slice(0, 800),
    favorable: c.favorable !== false,
    keywords: parseStrings(c.keywords, 12),
    sourceUrl: url
  }
}

/**
 * 정밀 대조 결과를 분석 결과에 합친다 (result 를 직접 고친다). 소계·총계는 다시 더한다.
 * 이름이 맞는 담보가 없으면 건드리지 않는다(잘못 덮어쓰지 않게).
 */
export function applyReview(result: ReviewResultLike, review: Record<string, unknown>): ReviewOutcome {
  const citations = (Array.isArray(review.citations) ? review.citations : []).map(parseCitation)
  const outcome: ReviewOutcome = { upgraded: 0, downgraded: 0, unchanged: 0, citations: citations.filter((c): c is ReviewCitation => !!c) }
  const reviews = Array.isArray(review.reviews) ? (review.reviews as Record<string, unknown>[]) : []
  for (const rv of reviews) {
    const coverage = String(rv.coverage ?? '').trim()
    const companyName = String(rv.company ?? '').trim()
    const tier = rv.tier === 'sure' || rv.tier === 'arguable' || rv.tier === 'hard' ? rv.tier : null
    if (!coverage || !tier) continue
    const argument = String(rv.argument ?? '').trim().slice(0, 240)
    const strengthen = parseStrings(rv.strengthen)
    const amount = correctionAmount(rv.amount)

    // 1) 회사 카드에 있는 담보(청구해 볼 만함·확실)
    let handled = false
    for (const c of result.companies) {
      if (companyName && !sameCompany(c.name, companyName)) continue
      const idx = findCoverageIndex(c.items.map((it) => it.coverage), coverage)
      if (idx < 0) continue
      handled = true
      const it = c.items[idx]
      const before = tierOf(it)
      if (tier === 'hard') {
        c.items.splice(idx, 1)
        result.excluded.push({ coverage: `${it.coverage} (${c.name})`, reason: argument || '판례 대조 결과 지급이 어렵습니다.' })
        outcome.downgraded += 1
      } else {
        it.tier = tier
        if (argument) it.argument = argument
        if (strengthen.length) it.strengthen = strengthen
        if (amount != null && amount > 0) it.amount = amount
        if (before === 'arguable' && tier === 'sure') outcome.upgraded += 1
        else outcome.unchanged += 1
      }
      break
    }
    if (handled) continue

    // 2) 받기 어려운 담보 → 오르면 회사 카드로
    const exIdx = result.excluded.findIndex((e) => {
      const ex = splitExcluded(e.coverage)
      return (!companyName || !ex.company || sameCompany(ex.company, companyName)) && findCoverageIndex([ex.coverage], coverage) === 0
    })
    if (exIdx < 0) continue
    if (tier === 'hard') {
      if (argument) result.excluded[exIdx].reason = argument
      outcome.unchanged += 1
      continue
    }
    const ex = splitExcluded(result.excluded[exIdx].coverage)
    result.excluded.splice(exIdx, 1)
    const name = companyName || ex.company || '보험사'
    let company = result.companies.find((c) => sameCompany(c.name, name))
    if (!company) {
      company = { name, items: [], subtotal: 0 }
      result.companies.push(company)
    }
    company.items.push({
      coverage: ex.coverage || coverage,
      amount: amount ?? 0,
      ...(amount == null ? { calc: '금액은 증권·약관 확인 후 확정' } : {}),
      basis: argument || '판례 대조로 다시 판정',
      basisSource: 'standard-estimate',
      tier,
      ...(argument ? { argument } : {}),
      ...(strengthen.length ? { strengthen } : {})
    })
    outcome.upgraded += 1
  }
  // 재검산
  let grand = 0
  for (const c of result.companies) {
    c.subtotal = c.items.reduce((s, it) => s + (Number.isFinite(it.amount) && it.amount > 0 ? it.amount : 0), 0)
    grand += c.subtotal
  }
  result.grandTotal = grand
  return outcome
}
