/**
 * 청구비서 결과를 '보장 종류별'로 묶는다 — "입원비는 ①②③ 회사에 청구하세요, 얼마 나옵니다"를 한눈에.
 * 순수 함수(서버 호출 없음) — 화면·테스트 공용.
 */
import { tierOf, type ClaimTier } from './claimTiers'

export type BenefitKind = '진단비' | '수술비' | '입원비' | '간병' | '통원' | '실손의료비' | '치료비' | '골절·화상' | '후유장해' | '사망' | '기타'

/** 화면에 보이는 순서 */
export const BENEFIT_ORDER: BenefitKind[] = ['진단비', '수술비', '입원비', '간병', '통원', '실손의료비', '치료비', '골절·화상', '후유장해', '사망', '기타']

/**
 * 담보 이름 → 보장 종류. 위에서부터 먼저 맞는 것.
 *  - 실손은 '입원의료비'처럼 입원이 들어가도 실손으로
 *  - 암수술·뇌수술은 수술비, 암입원은 입원비 (진단비보다 먼저 본다)
 */
export function benefitKindOf(coverage: string): BenefitKind {
  const s = coverage.replace(/\s+/g, '')
  if (/실손|의료비|급여|비급여/.test(s) && !/일당/.test(s)) return '실손의료비'
  if (/간병|간호/.test(s)) return '간병'
  if (/골절|화상|깁스/.test(s)) return '골절·화상'
  if (/수술|시술/.test(s)) return '수술비'
  if (/입원|일당/.test(s)) return '입원비'
  if (/통원|외래/.test(s)) return '통원'
  if (/후유|장해/.test(s)) return '후유장해'
  if (/사망/.test(s)) return '사망'
  if (/항암|방사선|표적|치료비|약물|호르몬/.test(s)) return '치료비'
  if (/진단|암|뇌|심장|심근|허혈|졸중|경색/.test(s)) return '진단비'
  return '기타'
}

export interface BenefitLine {
  company: string
  coverage: string
  amount: number
  calc?: string
  tier: ClaimTier
}

export interface BenefitGroup {
  kind: BenefitKind
  /** 확실한 금액 합 */
  sure: number
  /** 청구해 볼 만함 금액 합 */
  arguable: number
  /** 청구할 회사 (처음 나온 순서, 중복 없음) */
  companies: string[]
  lines: BenefitLine[]
}

export function groupByBenefit(companies: { name: string; items: { coverage: string; amount: number; calc?: string; tier?: ClaimTier }[] }[]): BenefitGroup[] {
  const map = new Map<BenefitKind, BenefitGroup>()
  for (const c of companies) {
    for (const it of c.items) {
      const kind = benefitKindOf(it.coverage)
      if (!map.has(kind)) map.set(kind, { kind, sure: 0, arguable: 0, companies: [], lines: [] })
      const g = map.get(kind)!
      const tier = tierOf(it)
      const amount = Number.isFinite(it.amount) && it.amount > 0 ? it.amount : 0
      if (tier === 'arguable') g.arguable += amount
      else g.sure += amount
      if (!g.companies.includes(c.name)) g.companies.push(c.name)
      g.lines.push({ company: c.name, coverage: it.coverage, amount, ...(it.calc ? { calc: it.calc } : {}), tier })
    }
  }
  return BENEFIT_ORDER.filter((k) => map.has(k)).map((k) => {
    const g = map.get(k)!
    // 같은 종류 안에서는 확실 → 청구해 볼 만함, 그다음 금액 큰 순
    g.lines.sort((a, b) => Number(a.tier === 'arguable') - Number(b.tier === 'arguable') || b.amount - a.amount)
    // 회사 번호(①②③)는 정렬된 줄에 처음 나오는 순서 — 화면에서 위에서부터 ①②③ 로 읽히게
    g.companies = [...new Set(g.lines.map((l) => l.company))]
    return g
  })
}
