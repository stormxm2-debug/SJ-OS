import type { CellItem, Comparison, CoverageCategory } from './beforeAfterCoverageService'

/**
 * 보장 종합 — 종합 제안서를 회사별로 한눈에 보는 표 (한 칸에 숫자 하나).
 * - sum: 금액을 더해 비교할 수 있는 담보(사망·후유장해·치아 등) → 카테고리 합계
 * - count: 더하면 뜻이 없는 담보 → 가입 개수만
 *   (진단비·항암치료·입원비·수술비·골절은 종류마다 보장 범위가 달라 각 탭에서 종류별로 본다)
 */
const COUNT_ONLY: CoverageCategory[] = ['암진단', '유사암', '항암치료', '뇌혈관진단', '심장진단', '입원비', '수술비', '상해골절', '실손의료비', '배상책임', '운전자', '적립연금', '기타']

export interface OverviewCell {
  /** 카테고리 합계(만원). count 모드이거나 금액을 못 읽었으면 0. */
  sum: number
  /** 담보 개수 */
  count: number
}
export interface OverviewRow {
  category: CoverageCategory
  mode: 'sum' | 'count'
  before: OverviewCell
  plans: OverviewCell[]
  /** 회사안끼리 금액이 갈릴 때 합계가 가장 큰 안들의 index (sum 모드만) */
  best: number[]
  /** 이 보장이 아예 없는 안들의 index */
  missing: number[]
}
export interface CoverageOverview {
  rows: OverviewRow[]
  /** 안별 요약: 최고 개수, 없는 보장(다른 안에는 있는데 이 안에는 없는 카테고리) */
  plans: { bestCount: number; missing: CoverageCategory[] }[]
}

export function buildCoverageOverview(cmp: Comparison): CoverageOverview {
  const cell = (cells: CellItem[], mode: 'sum' | 'count'): OverviewCell => ({ sum: mode === 'sum' ? cells.reduce((t, c) => t + (c.amountManwon ?? 0), 0) : 0, count: cells.length })
  const rows: OverviewRow[] = cmp.rows.map((row) => {
    const mode: 'sum' | 'count' = COUNT_ONLY.includes(row.category) ? 'count' : 'sum'
    const plans = row.plans.map((c) => cell(c, mode))
    const top = Math.max(0, ...plans.map((p) => p.sum))
    const differs = plans.some((p) => p.sum !== top)
    return {
      category: row.category,
      mode,
      before: cell(row.before, mode),
      plans,
      best: mode === 'sum' && top > 0 && differs ? plans.flatMap((p, i) => (p.sum === top ? [i] : [])) : [],
      missing: plans.flatMap((p, i) => (p.count === 0 ? [i] : []))
    }
  })
  return {
    rows,
    plans: cmp.plans.map((_, i) => ({
      bestCount: rows.filter((r) => r.best.includes(i)).length,
      missing: rows.filter((r) => r.missing.includes(i)).map((r) => r.category)
    }))
  }
}
