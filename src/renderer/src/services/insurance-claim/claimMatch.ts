/**
 * 보험금 청구비서 — 담보·약관 짝짓기 (순수 함수, 테스트로 고정).
 *
 * 2026-12-23 점검에서 금액이 틀리게 나오던 원인:
 *  - 2차 감사 정정이 이름 일부만 같아도 붙어 "암진단비" 정정이 "유사암진단비"를 덮어씀
 *  - 정정 금액이 비어 있으면 0원으로 바뀜
 *  - 약관을 보험사 이름만으로 골라 같은 회사의 다른 상품 약관이 "약관 확인"으로 쓰임
 *  - 웹에서 자동 수집한 요약(참고용)이 계산 근거로 쓰임
 */

export const normCoverage = (s: string): string => s.replace(/[\s()（）[\]·_\-]/g, '').toLowerCase()

/** 이름 앞뒤에 붙으면 '다른 담보'가 되는 말 — 이 말이 더 붙은 담보에는 정정을 옮기지 않는다 */
const QUALIFIER = /유사|소액|고액|재진단|특정|갑상선|제자리|경계성|기타피부|중증|상급|종합|요양|간병|간호|1인|[2-9]인|[0-9]종|갱신|중환자|통원|재발|계속|주요|표적|면역|방사선|약물/

/**
 * 정정할 담보 찾기 — 이름이 정확히 같으면 그것, 아니면 '꾸밈말 없이' 이름만 더 긴 것이 하나뿐일 때만.
 * 맞는 담보가 없거나 여럿이면 -1 (잘못 덮어쓰지 않는다).
 */
export function findCoverageIndex(names: string[], target: string): number {
  const t = normCoverage(target)
  if (!t) return -1
  const exact = names.findIndex((n) => normCoverage(n) === t)
  if (exact >= 0) return exact
  const cands: number[] = []
  names.forEach((n, i) => {
    const k = normCoverage(n)
    if (!k) return
    const [long, short] = k.length >= t.length ? [k, t] : [t, k]
    if (!long.includes(short)) return
    const rest = long.replace(short, '')
    if (QUALIFIER.test(rest)) return
    cands.push(i)
  })
  return cands.length === 1 ? cands[0] : -1
}

/** 금액으로 쓸 수 있는 값인지 (빈 값·문자는 정정하지 않는다) */
export function correctionAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v.replace(/[,\s원]/g, ''))
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
  }
  return null
}

const bigrams = (s: string): Set<string> => {
  const n = normCoverage(s).replace(/무배당|\(무\)|보험|무해지|해약환급금|미지급형?|갱신형|비갱신형/g, '')
  const out = new Set<string>()
  for (let i = 0; i < n.length - 1; i += 1) out.add(n.slice(i, i + 2))
  return out
}

/** 상품명이 같은 상품으로 볼 만큼 닮았는지 (둘 중 하나가 비면 판단하지 않고 true) */
export function sameProduct(a: string, b: string): boolean {
  const x = bigrams(a)
  const y = bigrams(b)
  if (x.size === 0 || y.size === 0) return true
  let hit = 0
  for (const g of x) if (y.has(g)) hit += 1
  return hit / Math.min(x.size, y.size) >= 0.6
}

export interface TermRef {
  id: string
  insurer: string
  summary: unknown
  filePath?: string
}

const isWebTerm = (t: TermRef): boolean => {
  const s = t.summary as { source?: unknown } | null
  return s?.source === 'web' || t.filePath === 'web' || /^https?:\/\//.test(t.filePath ?? '')
}

/**
 * 증권들에 맞는 약관 고르기 — 보험사가 같고, 상품명도 닮은 것(상품명을 모르면 보험사만).
 * 웹 자동 수집 요약은 참고용이라 계산에 쓰지 않는다(직접 고른 것만 예외). 직접 등록한 약관이 앞에, 최대 10개.
 */
export function matchTerms(terms: TermRef[], docs: { insurer?: string | null; productName?: string | null }[], forcedIds: string[] = []): TermRef[] {
  const norm = (s: string): string => s.replace(/\s/g, '').toLowerCase()
  const policies = docs.map((d) => ({ ins: norm(String(d.insurer ?? '')), product: String(d.productName ?? '') })).filter((d) => d.ins)
  const ok = terms.filter((t) => {
    if (forcedIds.includes(t.id)) return true
    if (isWebTerm(t)) return false
    const ti = norm(t.insurer)
    if (!ti) return false
    const sameIns = policies.filter((p) => p.ins.includes(ti) || ti.includes(p.ins))
    if (sameIns.length === 0) return false
    const product = String((t.summary as { productName?: unknown } | null)?.productName ?? '')
    return sameIns.some((p) => sameProduct(product, p.product))
  })
  const rank = (t: TermRef): number => (forcedIds.includes(t.id) ? 0 : (t.summary as { structured?: boolean } | null)?.structured ? 1 : 2)
  return ok.sort((a, b) => rank(a) - rank(b)).slice(0, 10)
}
