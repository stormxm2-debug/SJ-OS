/**
 * 긴 보장분석·증권 PDF를 여러 묶음으로 나눠 읽기 위한 순수 계산.
 * 서버 판독은 150초에서 끊기므로, 쪽수가 많으면 몇 쪽씩 나눠 따로 읽고 결과를 합친다.
 */

/** 이 쪽수를 넘으면 나눠 읽는다 */
export const CHUNK_OVER_PAGES = 8
/** 한 묶음의 쪽수 */
export const CHUNK_PAGES = 6
/** 한꺼번에 읽는 묶음 수 */
export const CHUNK_PARALLEL = 3

/** 쪽 번호(0부터) 묶음. 예: 14쪽·6쪽씩 → [0..5] [6..11] [12,13] */
export function chunkRanges(pageCount: number, size: number = CHUNK_PAGES): number[][] {
  const out: number[][] = []
  for (let from = 0; from < pageCount; from += size) {
    out.push(Array.from({ length: Math.min(size, pageCount - from) }, (_, i) => from + i))
  }
  return out
}

/** 사람이 읽는 쪽 범위 — "7~12쪽" */
export function rangeLabel(pages: number[]): string {
  if (pages.length === 0) return ''
  const a = pages[0] + 1
  const b = pages[pages.length - 1] + 1
  return a === b ? `${a}쪽` : `${a}~${b}쪽`
}

interface DocLike<I> {
  insurer: string | null
  product: string | null
  monthlyPremium: number | null
  contractDate?: string | null
  items: I[]
}
interface ItemLike {
  category: string
  label: string
  amountText: string
  amountManwon: number | null
}

/**
 * 묶음별 판독 결과를 쪽 순서대로 하나로 합친다.
 * 보험사·상품·보험료·계약일은 먼저 나온 값을 쓰고, 담보는 이어 붙이되
 * 같은 담보(분류·이름·금액이 같은 줄)가 묶음 경계에서 겹치면 한 번만 남긴다.
 */
export function mergeDocs<I extends ItemLike, D extends DocLike<I>>(docs: D[]): DocLike<I> {
  const seen = new Set<string>()
  const items: I[] = []
  for (const d of docs) {
    for (const it of d.items) {
      const key = `${it.category}|${it.label.replace(/\s+/g, '')}|${it.amountManwon ?? it.amountText}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push(it)
    }
  }
  const first = <T>(pick: (d: D) => T | null | undefined): T | null => {
    for (const d of docs) {
      const v = pick(d)
      if (v !== null && v !== undefined && v !== '') return v
    }
    return null
  }
  return {
    insurer: first((d) => d.insurer),
    product: first((d) => d.product),
    monthlyPremium: first((d) => d.monthlyPremium),
    contractDate: first((d) => d.contractDate),
    items
  }
}
