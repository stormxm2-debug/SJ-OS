/**
 * 폰 화면에서 가로로 넘치는 <table> 을 "한 줄 = 카드" 모양으로 바꿔 준다.
 *
 * PC용으로 만든 넓은 표(min-width 600~900px)는 폰에서 옆으로 밀어야만 보인다. 표마다 폰용
 * 화면을 따로 만들지 않고, 넘치는 표에만 data-sj-stack 표시를 달고 각 칸에 머리글(data-label)을
 * 붙여 CSS(index.css)가 세로 카드로 그리게 한다. 넘치지 않는 표는 건드리지 않는다.
 *
 * - 표에 data-no-stack 이 있으면 제외(달력처럼 격자 모양이 의미인 표).
 * - React 가 관리하지 않는 data-* 속성만 쓰므로 다시 그려져도 충돌하지 않는다.
 */

const OVERFLOW_PX = 24

function headerLabels(table: HTMLTableElement): string[] | null {
  const rows = table.tHead?.rows
  if (!rows || rows.length === 0) return null
  const last = rows[rows.length - 1]
  const labels: string[] = []
  for (const th of Array.from(last.cells)) {
    const text = (th.textContent ?? '').replace(/\s+/g, ' ').trim()
    for (let i = 0; i < Math.max(1, th.colSpan); i++) labels.push(text)
  }
  return labels.length >= 2 ? labels : null
}

function labelCells(table: HTMLTableElement, labels: string[]): void {
  // 본문 + 합계 줄(tfoot) 모두 머리글을 붙인다
  const sections: HTMLTableSectionElement[] = [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])]
  for (const body of sections) {
    for (const row of Array.from(body.rows)) {
      let col = 0
      for (const cell of Array.from(row.cells)) {
        const span = Math.max(1, cell.colSpan)
        // 여러 칸을 합친 안내 줄(빈 목록 문구 등)은 머리글 없이 그대로
        const label = span > 1 ? '' : (labels[col] ?? '')
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label)
        col += span
      }
    }
  }
}

/** root 안의 넘치는 표를 카드형으로 표시한다. 이미 표시된 표는 새 줄에 머리글만 보충. */
export function stackWideTables(root: HTMLElement): void {
  const limit = root.clientWidth
  if (limit <= 0) return
  for (const table of Array.from(root.querySelectorAll('table'))) {
    if (table.hasAttribute('data-no-stack')) continue
    const labels = headerLabels(table)
    if (!labels) continue
    if (table.hasAttribute('data-sj-stack')) {
      labelCells(table, labels)
      continue
    }
    const box = table.parentElement
    const room = box ? box.clientWidth : limit
    if (table.scrollWidth - room > OVERFLOW_PX || table.getBoundingClientRect().width - limit > OVERFLOW_PX) {
      labelCells(table, labels)
      table.setAttribute('data-sj-stack', '')
    }
  }
}
