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
  paidUp?: boolean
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
    // 납입완료 표시를 잃으면 이미 다 낸 보험료가 월 보험료 합계에 들어간다
    ...(docs.some((d) => d.paidUp) ? { paidUp: true } : {}),
    items
  }
}

const normKey = (s: string | null | undefined): string => (s ?? '').replace(/[\s()（）\[\]·.,-]/g, '').toLowerCase()

/**
 * KB 보장분석표처럼 '여러 증권이 한 파일에' 있는 자료를 묶음별로 읽었을 때, 증권별로 다시 모은다.
 * - 같은 보험사·상품·계약일이면 같은 증권으로 보고 담보를 합친다(겹친 줄은 한 번만).
 * - 보험사·상품을 모르는 덩어리(앞 묶음에서 이어진 표)는 바로 앞 묶음의 마지막 증권에 붙인다.
 * 원래 순서(문서에 나온 순서)를 지킨다.
 */
export function mergePolicyChunks<I extends ItemLike, D extends DocLike<I>>(chunks: D[][]): DocLike<I>[] {
  const order: string[] = []
  const groups = new Map<string, D[]>()
  let lastKey: string | null = null
  for (const chunk of chunks) {
    let lastInChunk: string | null = null
    for (const d of chunk) {
      if (d.items.length === 0 && !d.insurer && !d.product) continue
      const unknown = !normKey(d.insurer) && !normKey(d.product)
      let key: string
      if (unknown && lastKey) key = lastKey
      else {
        const exact = `${normKey(d.insurer)}|${normKey(d.product)}|${d.contractDate ?? ''}`
        // 계약일이나 상품명이 한쪽에만 보이는 경우 — 같은 보험사의 같은 상품(또는 같은 날짜)이면 같은 증권
        key =
          order.find((k) => {
            const [ins, prod, date] = k.split('|')
            if (ins !== normKey(d.insurer)) return false
            const sameProd = prod && normKey(d.product) ? prod === normKey(d.product) : false
            const sameDate = date && d.contractDate ? date === d.contractDate : false
            if (prod && normKey(d.product) && prod !== normKey(d.product)) return false
            if (date && d.contractDate && date !== d.contractDate) return false
            return sameProd || sameDate
          }) ?? exact
      }
      if (!groups.has(key)) {
        groups.set(key, [])
        order.push(key)
      }
      groups.get(key)!.push(d)
      lastInChunk = key
    }
    if (lastInChunk) lastKey = lastInChunk
  }
  return order.map((k) => mergeDocs(groups.get(k)!))
}
