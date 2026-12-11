import * as XLSX from 'xlsx'
import type { PageItems, TextItem } from './proposalParser'

/**
 * 엑셀(.xlsx/.xls) 가입제안서 → PDF와 같은 '글자 + 위치' 모양으로 바꾼다 (2026-12-11 대표 지시).
 *
 * 담보표 해석기(parseCoverageTable)는 글자의 x·y 위치로 열(가입금액·납입기간·보험료)을 찾는다.
 * 엑셀 셀을 열마다 충분히 떨어진 x, 행마다 같은 간격의 y 에 놓으면 PDF 제안서와 똑같이 읽힌다
 * — 보험사별로 검증해 둔 규칙을 그대로 쓰기 위해서다. 시트 하나 = 쪽 하나.
 */

const ROW_GAP = 14
const CELL_HEIGHT = 10
const CHAR_W = 6

function cellText(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('ko-KR') : String(v)
  return String(v).replace(/\s+/g, ' ').trim()
}

export function workbookToPages(wb: XLSX.WorkBook): PageItems[] {
  const pages: PageItems[] = []
  wb.SheetNames.forEach((name, si) => {
    const ws = wb.Sheets[name]
    if (!ws) return
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, blankrows: true, defval: '' })
    const cols = rows.reduce((n, r) => Math.max(n, r.length), 0)
    if (cols === 0) return
    // 열 너비 = 그 열의 가장 긴 글자 + 여백 → 열끼리 붙어 한 단어로 합쳐지지 않게
    const widths = Array.from({ length: cols }, (_, c) => Math.max(4, ...rows.map((r) => cellText(r[c]).length)) * CHAR_W + 24)
    const xs: number[] = []
    widths.reduce((x, w, i) => ((xs[i] = x), x + w), 20)
    const items: TextItem[] = []
    rows.forEach((r, ri) => {
      r.forEach((v, c) => {
        const str = cellText(v)
        if (!str) return
        items.push({ str, x: xs[c], y: 20 + ri * ROW_GAP, width: str.length * CHAR_W, height: CELL_HEIGHT })
      })
    })
    if (items.length) pages.push({ pageNum: si + 1, items })
  })
  return pages
}

export async function extractXlsxPages(data: ArrayBuffer): Promise<{ pages: PageItems[]; scannedPages: number[] }> {
  const wb = XLSX.read(new Uint8Array(data), { type: 'array' })
  return { pages: workbookToPages(wb), scannedPages: [] }
}
