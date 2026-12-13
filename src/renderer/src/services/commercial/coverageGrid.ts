import { COVERAGE_CATEGORIES, type CellItem, type Comparison, type CoverageCategory } from './beforeAfterCoverageService'
import { canonCoverage, type Canon } from './coverageCanon'

/**
 * 보장분석표 (이전·이후 격자) — 엑셀과 똑같은 모양의 표.
 * 왼쪽 '기존 보험 합계'(고정) · '이후 보험 합계'(자동) · 변화 · 내가 넣은 증권별 칸(직접 고침).
 * 금액 단위는 만원(입원일당 등도 원문 숫자 그대로 만원으로 본다).
 */

/** 칸 값 — 만원 숫자, 금액이 없는 가입 표시('가입' 등) 문자열, 비어 있으면 null. */
export type GridValue = number | string | null

export interface GridPlan {
  id: string
  label: string
  /** '생명' | '손해' | '' */
  kind: '생명' | '손해' | ''
  product: string
  /** 월 보험료(원) */
  premium: number
  /** 화면에서 직접 추가한 증권 */
  manual?: boolean
}
export interface GridRow {
  key: string
  category: CoverageCategory
  label: string
  before: GridValue
  plans: GridValue[]
  manual?: boolean
  /** 분야 칸에 보일 이름 — 없으면 category (예: '납입면제') */
  group?: string
}
export interface CoverageGrid {
  rows: GridRow[]
  plans: GridPlan[]
  beforePremium: number
  beforeInsurers: string[]
}

/** 화면에서 고친 내용 — 원본(AI 판독)은 그대로 두고 덮어쓴다. */
export interface GridEdits {
  /** `${rowKey}|${planId}` → 값 (null = 지움) */
  cells: Record<string, GridValue>
  /** planId → 월 보험료(원) */
  premiums: Record<string, number>
  addedRows: { key: string; category: CoverageCategory; label: string }[]
  removedRows: string[]
  extraPlans: { id: string; label: string; kind: '생명' | '손해' | '' }[]
  /** 줄 이름 고침 (직접 추가한 줄) */
  labels: Record<string, string>
}
export const EMPTY_EDITS: GridEdits = { cells: {}, premiums: {}, addedRows: [], removedRows: [], extraPlans: [], labels: {} }

export function insurerKind(name: string | null | undefined): '생명' | '손해' | '' {
  const s = name ?? ''
  if (/생명|라이프/.test(s)) return '생명'
  if (/화재|손해|해상|손보|캐롯|하나손|농협손/.test(s)) return '손해'
  return ''
}

/** 입원 일당 — 한 증권 안의 기간별 금액(1~3일 / 4~180일 등)은 더하지 않고 큰 값, 증권끼리는 더한다. */
function dailyValue(cells: CellItem[]): GridValue {
  if (cells.length === 0) return null
  const byIns = new Map<string, number>()
  for (const c of cells) {
    const n = c.amountManwon ?? 0
    if (n <= 0) continue
    const k = c.insurer ?? ''
    byIns.set(k, Math.max(byIns.get(k) ?? 0, n))
  }
  const sum = [...byIns.values()].reduce((s, n) => s + n, 0)
  return sum > 0 ? sum : cellsValue(cells)
}

function cellsValue(cells: CellItem[]): GridValue {
  if (cells.length === 0) return null
  const nums = cells.map((c) => c.amountManwon).filter((n): n is number => n != null && n > 0)
  if (nums.length) return nums.reduce((s, n) => s + n, 0)
  return (cells[0].amountText || '가입').slice(0, 10)
}

/** 회사별 비교(Comparison)를 담보 한 줄씩의 격자로 만든다 — 담보 이름은 표준 이름으로 묶는다. */
export function buildGrid(cmp: Comparison): CoverageGrid {
  const order = COVERAGE_CATEGORIES as readonly string[]
  const bucket = new Map<string, { canon: Canon; before: CellItem[]; plans: CellItem[][] }>()
  const put = (category: CoverageCategory, c: CellItem, side: number): void => {
    const canon = canonCoverage(category, c.label)
    if (!canon) return
    const k = `${canon.category}:${canon.name}`
    if (!bucket.has(k)) bucket.set(k, { canon, before: [], plans: cmp.plans.map(() => []) })
    const b = bucket.get(k)!
    if (side < 0) b.before.push(c)
    else b.plans[side].push(c)
  }
  for (const r of cmp.rows) {
    r.before.forEach((c) => put(r.category, c, -1))
    r.plans.forEach((cells, i) => cells.forEach((c) => put(r.category, c, i)))
  }
  const rows: GridRow[] = [...bucket.entries()]
    .sort(
      ([, a], [, b]) =>
        Number(!!a.canon.bottom) - Number(!!b.canon.bottom) ||
        order.indexOf(a.canon.category) - order.indexOf(b.canon.category) ||
        a.canon.order - b.canon.order ||
        a.canon.name.localeCompare(b.canon.name, 'ko')
    )
    .map(([key, b]) => {
      // 실손은 한도 금액을 더하면 뜻이 없다 — 가입 여부만
      const v = (cells: CellItem[]): GridValue =>
        b.canon.category === '실손의료비' ? (cells.length ? '가입' : null) : b.canon.category === '입원비' ? dailyValue(cells) : cellsValue(cells)
      return { key, category: b.canon.category, group: b.canon.group, label: b.canon.name, before: v(b.before), plans: b.plans.map(v) }
    })
  return {
    rows,
    plans: cmp.plans.map((p) => ({ id: p.id, label: p.insurer?.trim() || p.label, kind: insurerKind(p.insurer ?? p.label), product: (p.product ?? '').replace(/무배당|\(무\)/g, '').trim().slice(0, 16), premium: p.premium })),
    beforePremium: cmp.beforePremium,
    beforeInsurers: cmp.beforeInsurers
  }
}

/** 분야 칸 이름 (같은 이름끼리 칸을 합친다) */
export const rowGroup = (r: { category: string; group?: string }): string => r.group ?? r.category

/** 고친 내용을 덮어쓴 최종 격자. */
export function applyEdits(grid: CoverageGrid, e: GridEdits): CoverageGrid {
  const plans: GridPlan[] = [
    ...grid.plans.map((p) => ({ ...p, premium: e.premiums[p.id] ?? p.premium })),
    ...e.extraPlans.map((p) => ({ id: p.id, label: p.label, kind: p.kind, product: '', premium: e.premiums[p.id] ?? 0, manual: true }))
  ]
  const extraN = e.extraPlans.length
  const base: GridRow[] = grid.rows.filter((r) => !e.removedRows.includes(r.key)).map((r) => ({ ...r, plans: [...r.plans, ...Array<GridValue>(extraN).fill(null)] }))
  const added: GridRow[] = e.addedRows
    .filter((r) => !e.removedRows.includes(r.key))
    .map((r) => ({ key: r.key, category: r.category, label: r.label, before: null, plans: plans.map(() => null), manual: true }))
  // 직접 추가한 줄은 같은 분야 끝에 붙인다
  const rows: GridRow[] = []
  const cats = [...new Set([...base.map(rowGroup), ...added.map(rowGroup)])]
  for (const c of cats) rows.push(...base.filter((r) => rowGroup(r) === c), ...added.filter((r) => rowGroup(r) === c))
  return {
    ...grid,
    plans,
    rows: rows.map((r) => ({
      ...r,
      label: e.labels[r.key] ?? r.label,
      plans: r.plans.map((v, i) => {
        const k = `${r.key}|${plans[i].id}`
        return k in e.cells ? e.cells[k] : v
      })
    }))
  }
}

/** 이후 합계 — 숫자는 더하고, 숫자가 하나도 없으면 첫 가입 표시. */
export function afterValue(row: GridRow): GridValue {
  const nums = row.plans.filter((v): v is number => typeof v === 'number' && v > 0)
  if (nums.length) return nums.reduce((s, n) => s + n, 0)
  const txt = row.plans.find((v) => typeof v === 'string' && v.trim())
  return (txt as string | undefined) ?? null
}

export type ChangeKind = 'new' | 'gone' | 'same' | 'up' | 'down' | 'keep' | 'none'
export interface Change {
  kind: ChangeKind
  /** 화면 글자 — '+2,000' · '▲ 4,000' 등 */
  text: string
  /** 몇 배 / 몇 % */
  tag: string
}

const has = (v: GridValue): boolean => (typeof v === 'number' ? v > 0 : typeof v === 'string' ? v.trim() !== '' : false)

export function changeOf(row: GridRow): Change {
  const b = row.before
  const a = afterValue(row)
  if (!has(b) && !has(a)) return { kind: 'none', text: '', tag: '' }
  if (row.category === '실손의료비' && has(b) && !has(a)) return { kind: 'keep', text: '유지', tag: '' }
  if (!has(b)) return { kind: 'new', text: typeof a === 'number' ? `+${fmtGrid(a)}` : '', tag: '' }
  if (!has(a)) return { kind: 'gone', text: '', tag: '' }
  if (typeof a !== 'number' || typeof b !== 'number' || a === b) return { kind: 'same', text: '', tag: '' }
  const d = a - b
  const r = a / b
  if (d > 0) return { kind: 'up', text: fmtGrid(d), tag: r >= 2 ? `${Math.round(r * 10) / 10}배` : `+${Math.round((r - 1) * 100)}%` }
  return { kind: 'down', text: fmtGrid(-d), tag: `−${Math.round((1 - r) * 100)}%` }
}

/** 만원 숫자 → '5,000' · '1억' · '1억2,000'. 문자열은 그대로. */
export function fmtGrid(v: GridValue): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (v <= 0) return ''
  const eok = Math.floor(v / 10000)
  const rest = Math.round(v % 10000)
  if (!eok) return rest.toLocaleString('ko-KR')
  return rest ? `${eok}억${rest.toLocaleString('ko-KR')}` : `${eok}억`
}

/** 입력값 → 만원 숫자/문자열. '1억', '1억 2천', '5,000', '3천만', '가입' 모두 받는다. 빈칸 → null. */
export function parseGridInput(raw: string): GridValue {
  const s = raw.replace(/\s+/g, '').replace(/원$/, '')
  if (!s) return null
  const m = s.match(/^(?:(\d+(?:\.\d+)?)억)?(?:(\d[\d,]*(?:\.\d+)?)(천)?만?)?$/)
  if (m && (m[1] || m[2])) {
    const eok = m[1] ? Number(m[1]) * 10000 : 0
    let man = m[2] ? Number(m[2].replace(/,/g, '')) : 0
    if (m[3]) man *= 1000
    const v = Math.round(eok + man)
    return v > 0 ? v : null
  }
  return s.slice(0, 10)
}

/** 원 단위 입력 → 숫자 */
export function parseWon(raw: string): number {
  const n = Number(raw.replace(/[^0-9]/g, ''))
  return Number.isFinite(n) ? n : 0
}

export function gridPremiumAfter(g: CoverageGrid): number {
  return g.plans.reduce((s, p) => s + (p.premium || 0), 0)
}

// ── 엑셀 (화면과 같은 모양) ─────────────────────────────────────────────────
async function loadExcelJs(): Promise<typeof import('exceljs')> {
  const mod = await import('exceljs')
  return ((mod as unknown as { default?: typeof import('exceljs') }).default ?? mod) as typeof import('exceljs')
}

const ARGB = (hex: string): string => `FF${hex.replace('#', '').toUpperCase()}`

export async function buildGridWorkbook(g: CoverageGrid, meta: { customerName: string; staffName?: string; date?: string }): Promise<import('exceljs').Workbook> {
  const ExcelJS = await loadExcelJs()
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('보장분석표', { views: [{ state: 'frozen', xSplit: 2, ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } })
  const P = g.plans.length
  const lastCol = 5 + P
  const thin = { style: 'thin' as const, color: { argb: ARGB('#a3acb9') } }
  const border = { top: thin, left: thin, bottom: thin, right: thin }
  const fill = (hex: string): import('exceljs').Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(hex) } })
  const font = (o: { bold?: boolean; color?: string; size?: number } = {}): Partial<import('exceljs').Font> => ({ name: '맑은 고딕', size: o.size ?? 10, bold: o.bold, color: { argb: ARGB(o.color ?? '#0e1e3a') } })

  const after = gridPremiumAfter(g)
  const diff = after - g.beforePremium
  const date = meta.date ?? new Date().toISOString().slice(0, 10)

  // 1) 제목
  ws.mergeCells(1, 1, 1, lastCol)
  const t = ws.getCell(1, 1)
  t.value = '보 장 분 석 표'
  t.font = font({ bold: true, size: 15 })
  t.alignment = { horizontal: 'center', vertical: 'middle' }
  t.border = { top: { style: 'medium' }, left: { style: 'medium' }, bottom: { style: 'medium' }, right: { style: 'medium' } }
  ws.getRow(1).height = 30
  // 2) 정보 줄
  ws.mergeCells(2, 1, 2, lastCol)
  const info = ws.getCell(2, 1)
  const saveTxt = diff < 0 ? `매달 ${Math.abs(diff).toLocaleString('ko-KR')}원 절약` : diff > 0 ? `매달 ${diff.toLocaleString('ko-KR')}원 증가` : '보험료 동일'
  info.value = `고객 ${meta.customerName || '고객'}  |  ${date}${meta.staffName ? `  |  ${meta.staffName}` : ''}  |  단위 만원  |  월 보험료 ${g.beforePremium.toLocaleString('ko-KR')}원 → ${after.toLocaleString('ko-KR')}원 (${saveTxt})`
  info.font = font({ size: 9.5, color: '#334155' })
  info.border = border
  // 3~4) 머리
  const head = (r: number, c: number, v: string, bg: string, color = '#0e1e3a'): void => {
    const cell = ws.getCell(r, c)
    cell.value = v
    cell.fill = fill(bg)
    cell.font = font({ bold: true, color })
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.border = border
  }
  for (const [c, v, bg, color] of [
    [1, '분야', '#e2e8f0', '#0e1e3a'],
    [2, '담보', '#e2e8f0', '#0e1e3a'],
    [3, '기존 보험\n합계', '#475569', '#ffffff'],
    [4, '이후 보험\n합계', '#1e3a8a', '#ffffff'],
    [5, '변화', '#e2e8f0', '#0e1e3a']
  ] as [number, string, string, string][]) {
    ws.mergeCells(3, c, 4, c)
    head(3, c, v, bg, color)
  }
  if (P > 0) {
    ws.mergeCells(3, 6, 3, lastCol)
    head(3, 6, `내가 넣은 증권 (${P}건)`, '#3b5bab', '#ffffff')
    g.plans.forEach((p, i) => head(4, 6 + i, `${p.label}\n${[p.kind, p.product].filter(Boolean).join(' ')}`.trim(), '#eff6ff', '#1e3a8a'))
  }
  ws.getRow(3).height = 20
  ws.getRow(4).height = 34

  // 본문
  let r = 5
  const catStart = new Map<string, number>()
  for (const row of g.rows) {
    if (!catStart.has(rowGroup(row))) catStart.set(rowGroup(row), r)
    const ch = changeOf(row)
    const av = afterValue(row)
    const put = (c: number, v: string | number, o: { bg?: string; color?: string; bold?: boolean; align?: 'left' | 'right' | 'center' } = {}): void => {
      const cell = ws.getCell(r, c)
      cell.value = v
      if (o.bg) cell.fill = fill(o.bg)
      cell.font = font({ bold: o.bold, color: o.color })
      cell.alignment = { horizontal: o.align ?? 'right', vertical: 'middle', indent: (o.align ?? 'right') === 'center' ? 0 : 1 }
      cell.border = border
    }
    put(1, rowGroup(row), { bg: '#f1f5f9', bold: true, align: 'center' })
    put(2, row.label, { align: 'left', bold: true })
    put(3, has(row.before) ? fmtGrid(row.before) : '없음', { bg: '#f1f5f9', bold: true, color: has(row.before) ? '#334155' : '#be123c' })
    put(4, row.category === '실손의료비' && !has(av) && has(row.before) ? '기존 유지' : fmtGrid(av), { bg: '#dbeafe', bold: true })
    const chText =
      ch.kind === 'new' ? `★ 신규 ${ch.text}` : ch.kind === 'gone' ? '✕ 빠짐' : ch.kind === 'up' ? `▲ ${ch.text}  ${ch.tag}` : ch.kind === 'down' ? `▼ ${ch.text}  ${ch.tag}` : ch.kind === 'keep' ? '유지' : '—'
    const chStyle =
      ch.kind === 'new' ? { bg: '#059669', color: '#ffffff', bold: true } : ch.kind === 'gone' ? { bg: '#ffe4e6', color: '#be123c', bold: true } : ch.kind === 'up' ? { bg: '#ecfdf5', color: '#047857', bold: true } : ch.kind === 'down' ? { bg: '#fff1f2', color: '#be123c', bold: true } : { color: '#94a3b8' }
    put(5, chText, { ...chStyle, align: 'left' })
    row.plans.forEach((v, i) => put(6 + i, fmtGrid(v), { color: '#1e293b' }))
    r++
  }
  // 분야 칸 합치기
  const cats = [...catStart.entries()]
  cats.forEach(([, start], i) => {
    const end = (cats[i + 1]?.[1] ?? r) - 1
    if (end > start) ws.mergeCells(start, 1, end, 1)
  })
  // 월 보험료
  const sum = (c: number, v: string, o: { bg?: string; color?: string } = {}): void => {
    const cell = ws.getCell(r, c)
    cell.value = v
    cell.fill = fill(o.bg ?? '#fef3c7')
    cell.font = font({ bold: true, color: o.color })
    cell.alignment = { horizontal: c <= 2 ? 'center' : c === 5 ? 'left' : 'right', vertical: 'middle' }
    cell.border = border
  }
  ws.mergeCells(r, 1, r, 2)
  sum(1, '월 보험료')
  sum(3, g.beforePremium.toLocaleString('ko-KR'))
  sum(4, after.toLocaleString('ko-KR'))
  sum(5, diff < 0 ? `💰 −${Math.abs(diff).toLocaleString('ko-KR')}원` : diff > 0 ? `+${diff.toLocaleString('ko-KR')}원` : '—', diff < 0 ? { bg: '#059669', color: '#ffffff' } : {})
  g.plans.forEach((p, i) => sum(6 + i, p.premium ? p.premium.toLocaleString('ko-KR') : ''))
  ws.getRow(r).height = 22
  for (let i = 5; i < r; i++) ws.getRow(i).height = 20

  // 칸 너비 — 담보는 가장 긴 이름에 맞춤, 기존·이후는 같은 너비
  const w = (s: string): number => [...s].reduce((n, ch) => n + (/[ㄱ-힣]/.test(ch) ? 2 : 1), 0)
  ws.getColumn(1).width = Math.max(6, ...g.rows.map((x) => w(rowGroup(x)))) + 2
  ws.getColumn(2).width = Math.max(8, ...g.rows.map((x) => w(x.label))) + 2
  ws.getColumn(3).width = 12
  ws.getColumn(4).width = 12
  ws.getColumn(5).width = 18
  g.plans.forEach((p, i) => (ws.getColumn(6 + i).width = Math.min(26, Math.max(12, w(p.label) + 3, w(`${p.kind} ${p.product}`) + 3))))
  return wb
}

export async function exportGridXlsx(g: CoverageGrid, meta: { customerName: string; staffName?: string }): Promise<void> {
  const wb = await buildGridWorkbook(g, meta)
  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const day = new Date().toISOString().slice(0, 10)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `보장분석표_${(meta.customerName || '고객').replace(/[\\/?*[\]:]/g, ' ')}_${day}.xlsx`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
