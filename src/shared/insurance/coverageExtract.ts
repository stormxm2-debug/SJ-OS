/**
 * 담보 판독 서버(coverage-extract)의 응답을 보장분석표가 쓰는 모양으로 바꾼다 — 순수 계산.
 * 웹 화면(beforeAfterCoverageService)과 PC 워커(KB 보장분석 자동 받기)가 같은 규칙을 쓴다.
 */

export const COVERAGE_CATEGORIES = [
  '사망',
  '후유장해',
  '암진단',
  '유사암',
  '항암치료',
  '뇌혈관진단',
  '심장진단',
  '입원비',
  '수술비',
  '암수술입원',
  '상해골절',
  '실손의료비',
  '배상책임',
  '운전자',
  '치아',
  '적립연금',
  '기타'
] as const
export type CoverageCategory = (typeof COVERAGE_CATEGORIES)[number]

export interface CoverageItem {
  category: CoverageCategory
  label: string
  amountText: string
  amountManwon: number | null
  premium: number | null
}

export interface ExtractedDoc {
  insurer: string | null
  product: string | null
  monthlyPremium: number | null
  /** 납입완료(완납)·납입면제 상태 — 더 낼 보험료가 없어 월 보험료 합계에서 뺀다 */
  paidUp?: boolean
  /** 계약일(가입일) 'YYYY-MM-DD' 또는 'YYYY-MM' — 실손 세대 판단용, 모르면 없음 */
  contractDate?: string | null
  items: CoverageItem[]
}

function toCategory(v: unknown): CoverageCategory {
  return (COVERAGE_CATEGORIES as readonly string[]).includes(String(v)) ? (String(v) as CoverageCategory) : '기타'
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.]/g, ''))
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null
  }
  return null
}

/** 서버가 준 증권 1건 → 화면에서 쓰는 값. 이름 없는 담보 줄은 버린다. */
export function toExtractedDoc(raw: Record<string, unknown>): ExtractedDoc {
  return {
    insurer: raw.insurer ? String(raw.insurer).trim().slice(0, 40) : null,
    product: raw.product ? String(raw.product).trim().slice(0, 80) : null,
    monthlyPremium: toNumber(raw.monthlyPremium),
    paidUp: raw.paidUp === true,
    contractDate: typeof raw.contractDate === 'string' && /^\d{4}(-\d{2})?(-\d{2})?$/.test(raw.contractDate.trim()) ? raw.contractDate.trim() : null,
    items: (Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [])
      .map((it) => ({
        category: toCategory(it.category),
        label: String(it.label ?? '').trim().slice(0, 60),
        amountText: String(it.amountText ?? '').trim().slice(0, 40),
        amountManwon: toNumber(it.amountManwon),
        premium: toNumber(it.premium)
      }))
      .filter((it) => it.label)
  }
}
