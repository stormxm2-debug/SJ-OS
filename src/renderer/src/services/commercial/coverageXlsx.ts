import * as XLSX from 'xlsx'
import { categoryAmount } from './silsonTerms'
import type { BeforeAfter, CellItem, Comparison } from './beforeAfterCoverageService'

/**
 * 보장분석 엑셀(.xlsx) — 엑셀에서 숫자를 고치면 합계·증감이 저절로 다시 계산되도록 수식을 넣는다.
 *
 * - `요약`/`숫자 요약` 시트: 카테고리별 합계 = SUMIFS('담보 상세'!…), 증감 = C−B, 총합계 = SUM(…),
 *   월 보험료 차액 = C−B.
 * - `담보 상세` 시트: 가입금액(만원)을 진짜 숫자(t:'n')로 기록 — 이 E열을 고치면 요약이 따라 바뀐다.
 * - 모든 수식 칸에는 미리 계산한 값(v)을 함께 넣어 모바일·미리보기 뷰어에서도 빈칸으로 안 보인다.
 * - 실손의료비는 한도가 서로 달라 합산하지 않는다(기존 categoryAmount 정책 = 가장 큰 한도 하나) —
 *   SUMIFS 대신 SUMPRODUCT(MAX(…)) 로 같은 규칙을 수식화하고, 총합계(=SUM)에서는 뺀다.
 *
 * 집계 규칙 자체(categoryAmount·buildBeforeAfter·buildComparison)는 그대로 쓰기만 한다.
 */

const NUM_FMT = '#,##0'
const DETAIL = '담보 상세'
const DETAIL_REF = `'${DETAIL}'`
const SILSON: string = '실손의료비'
const BEFORE_COL = '이전(기존)'

/** 금액 표시 글자 — beforeAfterCoverageService.fmtManwon 과 같은 규칙(순환 import 를 피하려고 여기 둔다). */
function fmtManwonText(manwon: number | null | undefined): string {
  if (manwon == null || manwon <= 0) return ''
  const eok = Math.floor(manwon / 10000)
  const man = manwon % 10000
  const korMan = (n: number): string => (n % 1000 === 0 && n >= 1000 ? `${n / 1000}천` : n.toLocaleString('ko-KR'))
  const parts: string[] = []
  if (eok) parts.push(`${eok}억`)
  if (man) parts.push(`${korMan(man)}만`)
  return `${parts.join(' ')}원`
}

/** 담보 상세 한 줄. */
interface DetailLine {
  category: string
  side: string
  label: string
  display: string
  manwon: number | null
  amountText: string
  insurer: string
}

function toDetailLine(category: string, side: string, c: CellItem): DetailLine {
  return {
    category,
    side,
    label: c.label,
    display: fmtManwonText(c.amountManwon) || c.amountText || '—',
    manwon: c.amountManwon,
    amountText: c.amountText,
    insurer: c.insurer ?? ''
  }
}

/** `담보 상세` 시트 — A 카테고리 · B 구분 · C 담보 · D 가입금액(표시) · E 가입금액(만원, 숫자) · F 가입금액(원문) · G 보험사. */
function buildDetailSheet(lines: DetailLine[]): { ws: XLSX.WorkSheet; lastRow: number } {
  const aoa: (string | number | null)[][] = [['카테고리', '구분', '담보', '가입금액(표시)', '가입금액(만원)', '가입금액(원문)', '보험사']]
  for (const l of lines) aoa.push([l.category, l.side, l.label, l.display, l.manwon, l.amountText, l.insurer])
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = [{ wch: 12 }, { wch: 12 }, { wch: 34 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 14 }]
  const lastRow = lines.length + 1
  for (let r = 2; r <= lastRow; r++) {
    const cell = ws[`E${r}`] as XLSX.CellObject | undefined
    if (cell && cell.t === 'n') cell.z = NUM_FMT
  }
  return { ws, lastRow }
}

function setFormula(ws: XLSX.WorkSheet, addr: string, f: string, cached: number): void {
  const cell = ws[addr] as XLSX.CellObject | undefined
  if (!cell) {
    ws[addr] = { t: 'n', v: cached, f, z: NUM_FMT } as XLSX.CellObject
    return
  }
  cell.t = 'n'
  cell.v = cached
  cell.f = f
  cell.z = NUM_FMT
}

function setNumberFormat(ws: XLSX.WorkSheet, addr: string): void {
  const cell = ws[addr] as XLSX.CellObject | undefined
  if (cell && cell.t === 'n') cell.z = NUM_FMT
}

/** 행 번호 목록을 연속 구간으로 — SUM(B6:B7,B9:B9) 처럼 실손 줄을 뺀 합계 범위를 만들 때 쓴다. */
function contiguousRuns(rows: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const r of rows) {
    const last = out[out.length - 1]
    if (last && last[1] + 1 === r) last[1] = r
    else out.push([r, r])
  }
  return out
}

function sumRanges(colLetter: string, runs: [number, number][]): string {
  return runs.map(([a, b]) => (b > a ? `${colLetter}${a}:${colLetter}${b}` : `${colLetter}${a}`)).join(',')
}

/** SheetJS(xlsx) 는 CalcPr 를 메모리에만 두고 실제 xlsx 기록 시에는 calcPr 를 쓰지 않는다(0.18.5).
 *  그래도 속성은 지정해 둔다 — 캐시 값(v)이 있어 열자마자 값이 보이고, 엑셀에서 숫자를 고치면 자동 재계산된다. */
function applyCalcProps(wb: XLSX.WorkBook): void {
  wb.Workbook = { ...(wb.Workbook ?? {}), CalcPr: { fullCalcOnLoad: true } } as unknown as XLSX.WBProps
}

const safeName = (customerName: string): string => (customerName || '고객').replace(/[\\/?*[\]:]/g, ' ')
const dayStamp = (): string => new Date().toISOString().slice(0, 10)

function newBook(): XLSX.WorkBook {
  return XLSX.utils.book_new()
}

// ── 이전 → 이후 (`exportBeforeAfterXlsx`) ─────────────────────────────────────

export function buildBeforeAfterWorkbook(ba: BeforeAfter, customerName: string): XLSX.WorkBook {
  const name = customerName || '고객'

  const lines: DetailLine[] = []
  for (const row of ba.rows) {
    for (const c of row.before) lines.push(toDetailLine(row.category, '이전', c))
    for (const c of row.after) lines.push(toDetailLine(row.category, '이후', c))
  }
  const detail = buildDetailSheet(lines)
  const last = Math.max(2, detail.lastRow)

  // 요약 — 1행 제목 · 2행 월보험료 머리 · 3행 월보험료 · 5행 카테고리 머리 · 6행부터 카테고리 · 맨 아래 총합계
  const FIRST = 6
  const aoa: (string | number)[][] = []
  aoa.push([`${name} 보장분석 (이전 → 이후)`]) // 1
  aoa.push(['월 보험료', '이전(원)', '이후(원)', '차액(원)']) // 2
  aoa.push(['합계', ba.beforePremium, ba.afterPremium, ba.afterPremium - ba.beforePremium]) // 3
  aoa.push([]) // 4
  aoa.push(['카테고리', '이전 합계(만원)', '이후 합계(만원)', '증감(만원)']) // 5
  const rowInfos = ba.rows.map((row, i) => {
    const r = FIRST + i
    const before = categoryAmount(row.category, row.before)
    const after = categoryAmount(row.category, row.after)
    aoa.push([row.category, before, after, after - before])
    return { row, r, before, after }
  })
  const totalRow = FIRST + ba.rows.length
  const summed = rowInfos.filter((x) => x.row.category !== SILSON)
  const totalBefore = summed.reduce((s, x) => s + x.before, 0)
  const totalAfter = summed.reduce((s, x) => s + x.after, 0)
  aoa.push(['총합계', totalBefore, totalAfter, totalAfter - totalBefore])
  aoa.push([])
  aoa.push([`※ '${DETAIL}' 시트의 가입금액(만원)(E열)을 고치면 카테고리 합계·증감·총합계가 자동으로 다시 계산됩니다.`])
  aoa.push(['※ 실손의료비는 한도를 합산하지 않고 가장 큰 한도 하나만 씁니다(기존 계산과 동일) — 총합계에서도 뺍니다.'])
  aoa.push(['※ 월 보험료 차액 = 이후 − 이전 (음수면 절감). 단위: 보험료 원 · 담보 만원.'])

  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = [{ wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 14 }]
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }]

  // 월 보험료 차액(원) = C3-B3
  setFormula(ws, 'D3', 'C3-B3', ba.afterPremium - ba.beforePremium)
  setNumberFormat(ws, 'B3')
  setNumberFormat(ws, 'C3')

  for (const x of rowInfos) {
    const r = x.r
    if (x.row.category === SILSON) {
      // 한도가 서로 달라 더하면 안 된다(기존 정책 = 가장 큰 한도 하나)
      setFormula(
        ws,
        `B${r}`,
        `SUMPRODUCT(MAX((${DETAIL_REF}!$A$2:$A$${last}=$A${r})*(${DETAIL_REF}!$B$2:$B$${last}="이전")*${DETAIL_REF}!$E$2:$E$${last}))`,
        x.before
      )
      setFormula(
        ws,
        `C${r}`,
        `SUMPRODUCT(MAX((${DETAIL_REF}!$A$2:$A$${last}=$A${r})*(${DETAIL_REF}!$B$2:$B$${last}="이후")*${DETAIL_REF}!$E$2:$E$${last}))`,
        x.after
      )
    } else {
      setFormula(ws, `B${r}`, `SUMIFS(${DETAIL_REF}!$E$2:$E$${last},${DETAIL_REF}!$A$2:$A$${last},$A${r},${DETAIL_REF}!$B$2:$B$${last},"이전")`, x.before)
      setFormula(ws, `C${r}`, `SUMIFS(${DETAIL_REF}!$E$2:$E$${last},${DETAIL_REF}!$A$2:$A$${last},$A${r},${DETAIL_REF}!$B$2:$B$${last},"이후")`, x.after)
    }
    setFormula(ws, `D${r}`, `C${r}-B${r}`, x.after - x.before)
  }

  // 총합계 — 합산 대상(실손의료비 제외)만 =SUM(...)
  const runs = contiguousRuns(summed.map((x) => x.r))
  if (runs.length) {
    setFormula(ws, `B${totalRow}`, `SUM(${sumRanges('B', runs)})`, totalBefore)
    setFormula(ws, `C${totalRow}`, `SUM(${sumRanges('C', runs)})`, totalAfter)
  } else {
    setNumberFormat(ws, `B${totalRow}`)
    setNumberFormat(ws, `C${totalRow}`)
  }
  setFormula(ws, `D${totalRow}`, `C${totalRow}-B${totalRow}`, totalAfter - totalBefore)

  const wb = newBook()
  XLSX.utils.book_append_sheet(wb, ws, '요약')
  XLSX.utils.book_append_sheet(wb, detail.ws, DETAIL)
  applyCalcProps(wb)
  return wb
}

/** 이전이후 비교표를 엑셀(.xlsx)로 내려받기 — `요약`(수식) + `담보 상세`(숫자). */
export function writeBeforeAfterXlsx(ba: BeforeAfter, customerName: string): void {
  const wb = buildBeforeAfterWorkbook(ba, customerName)
  XLSX.writeFile(wb, `보장분석_${safeName(customerName)}_${dayStamp()}.xlsx`)
}

// ── 회사별 비교 (`exportComparisonXlsx`) ──────────────────────────────────────

export function buildComparisonWorkbook(cmp: Comparison, customerName: string): XLSX.WorkBook {
  const name = customerName || '고객'
  const colLabels = [...(cmp.hasBefore ? [BEFORE_COL] : []), ...cmp.plans.map((p) => p.label)]
  // 열 순서: [이전(기존)] · 설계안1 · 설계안2 …
  const beforeOffset = cmp.hasBefore ? 1 : 0

  const lines: DetailLine[] = []
  for (const row of cmp.rows) {
    if (cmp.hasBefore) for (const c of row.before) lines.push(toDetailLine(row.category, BEFORE_COL, c))
    row.plans.forEach((cells, i) => {
      const side = cmp.plans[i]?.label ?? `안 ${i + 1}`
      for (const c of cells) lines.push(toDetailLine(row.category, side, c))
    })
  }
  const detail = buildDetailSheet(lines)
  const last = Math.max(2, detail.lastRow)

  // ── 회사별 비교(시각용) — 기존 모양 그대로, 월 보험료 줄만 숫자 셀 ──
  const cellText = (cells: CellItem[], category?: string): string => {
    if (cells.length === 0) return ''
    const ls = cells.map((c) => `${c.label} ${fmtManwonText(c.amountManwon) || c.amountText || '—'}`)
    const sum = categoryAmount(category, cells)
    return cells.length > 1 && sum > 0 && category !== SILSON ? [`합계 ${fmtManwonText(sum)}`, ...ls].join('\n') : ls.join('\n')
  }
  const view: (string | number)[][] = []
  view.push([`${name} 보장분석 (회사별 비교)`])
  view.push([])
  view.push(['구분', ...(cmp.hasBefore ? [BEFORE_COL] : []), ...cmp.plans.map((p) => p.label)])
  view.push(['월 보험료', ...(cmp.hasBefore ? [cmp.beforePremium] : []), ...cmp.plans.map((p) => p.premium)])
  view.push(['상품', ...(cmp.hasBefore ? [cmp.beforeInsurers.join(', ')] : []), ...cmp.plans.map((p) => p.product ?? '')])
  for (const row of cmp.rows) view.push([row.category, ...(cmp.hasBefore ? [cellText(row.before, row.category)] : []), ...row.plans.map((c) => cellText(c, row.category))])
  const viewWs = XLSX.utils.aoa_to_sheet(view)
  viewWs['!cols'] = [{ wch: 12 }, ...(cmp.hasBefore ? [{ wch: 34 }] : []), ...cmp.plans.map(() => ({ wch: 34 }))]
  for (let c = 1; c <= colLabels.length; c++) setNumberFormat(viewWs, `${XLSX.utils.encode_col(c)}4`)

  // ── 숫자 요약 — 안별 합계를 SUMIFS 로 자동 계산 ──
  const sum: (string | number)[][] = []
  sum.push([`${name} 보장분석 (회사별 비교) — 숫자 요약`]) // 1
  sum.push([`※ '${DETAIL}' 시트의 가입금액(만원)(E열)을 고치면 안별 합계·총합계가 자동으로 다시 계산됩니다.`]) // 2
  sum.push(['카테고리', ...colLabels]) // 3
  const premiumRow = 4
  sum.push(['월 보험료(원)', ...(cmp.hasBefore ? [cmp.beforePremium] : []), ...cmp.plans.map((p) => p.premium)])
  let nextRow = 5
  let diffRow = 0
  if (cmp.hasBefore) {
    diffRow = nextRow++
    sum.push(['이전 대비 보험료 차액(원)', '—', ...cmp.plans.map((p) => p.premium - cmp.beforePremium)])
  }
  const catStart = nextRow
  const catInfos = cmp.rows.map((row, i) => {
    const r = catStart + i
    const values: number[] = []
    const cellsAt = (j: number): CellItem[] => (cmp.hasBefore && j === 0 ? row.before : row.plans[j - beforeOffset] ?? [])
    for (let j = 0; j < colLabels.length; j++) values.push(categoryAmount(row.category, cellsAt(j)))
    sum.push([row.category, ...values])
    return { row, r, values }
  })
  const totalRow = catStart + cmp.rows.length
  const summed = catInfos.filter((x) => x.row.category !== SILSON)
  const totals = colLabels.map((_, j) => summed.reduce((s, x) => s + x.values[j], 0))
  sum.push(['총합계(만원)', ...totals])
  sum.push([])
  sum.push(['※ 실손의료비는 한도를 합산하지 않고 가장 큰 한도 하나만 씁니다(기존 계산과 동일) — 총합계에서도 뺍니다.'])
  sum.push(['※ 월 보험료 차액 = 그 안 − 이전(기존). 단위: 보험료 원 · 담보 만원.'])

  const sumWs = XLSX.utils.aoa_to_sheet(sum)
  sumWs['!cols'] = [{ wch: 26 }, ...colLabels.map(() => ({ wch: 16 }))]
  sumWs['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(1, colLabels.length) } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: Math.max(1, colLabels.length) } }
  ]
  for (let j = 0; j < colLabels.length; j++) setNumberFormat(sumWs, `${XLSX.utils.encode_col(j + 1)}${premiumRow}`)
  if (cmp.hasBefore) {
    for (let j = 1; j < colLabels.length; j++) {
      const col = XLSX.utils.encode_col(j + 1)
      setFormula(sumWs, `${col}${diffRow}`, `${col}${premiumRow}-$B$${premiumRow}`, cmp.plans[j - 1].premium - cmp.beforePremium)
    }
  }
  for (const x of catInfos) {
    const r = x.r
    for (let j = 0; j < colLabels.length; j++) {
      const col = XLSX.utils.encode_col(j + 1)
      const cached = x.values[j]
      if (x.row.category === SILSON) {
        setFormula(
          sumWs,
          `${col}${r}`,
          `SUMPRODUCT(MAX((${DETAIL_REF}!$A$2:$A$${last}=$A${r})*(${DETAIL_REF}!$B$2:$B$${last}=${col}$3)*${DETAIL_REF}!$E$2:$E$${last}))`,
          cached
        )
      } else {
        setFormula(sumWs, `${col}${r}`, `SUMIFS(${DETAIL_REF}!$E$2:$E$${last},${DETAIL_REF}!$A$2:$A$${last},$A${r},${DETAIL_REF}!$B$2:$B$${last},${col}$3)`, cached)
      }
    }
  }
  const runs = contiguousRuns(summed.map((x) => x.r))
  for (let j = 0; j < colLabels.length; j++) {
    const col = XLSX.utils.encode_col(j + 1)
    if (runs.length) setFormula(sumWs, `${col}${totalRow}`, `SUM(${sumRanges(col, runs)})`, totals[j])
    else setNumberFormat(sumWs, `${col}${totalRow}`)
  }

  const wb = newBook()
  XLSX.utils.book_append_sheet(wb, viewWs, '회사별 비교')
  XLSX.utils.book_append_sheet(wb, sumWs, '숫자 요약')
  XLSX.utils.book_append_sheet(wb, detail.ws, DETAIL)
  applyCalcProps(wb)
  return wb
}

/** 회사별 비교표를 엑셀(.xlsx)로 내려받기 — `회사별 비교`(시각용) + `숫자 요약`(수식) + `담보 상세`(숫자). */
export function writeComparisonXlsx(cmp: Comparison, customerName: string): void {
  const wb = buildComparisonWorkbook(cmp, customerName)
  XLSX.writeFile(wb, `보장분석_회사비교_${safeName(customerName)}_${dayStamp()}.xlsx`)
}
