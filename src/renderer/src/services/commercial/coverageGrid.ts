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
  /** 수술비 1~5종처럼 한 줄에 질병|상해 두 칸으로 보이는 줄 — 같은 pairId 두 줄(side 0=질병, 1=상해) */
  pairId?: string
  side?: 0 | 1
  /** 양식에 없는 담보('기타 담보 보기'에서만 보임) */
  extra?: boolean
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
  addedRows: { key: string; category: CoverageCategory; label: string; group?: string }[]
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

/** 표준 이름별로 묶은 줄 (양식에 넣기 전 단계). */
export function buildCanonRows(cmp: Comparison): GridRow[] {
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
      // 실손은 한도 금액을 더하면 뜻이 없다 — 세대(있으면) 또는 가입 여부만
      const silson = (cells: CellItem[]): GridValue => {
        if (!cells.length) return null
        const gen = cells.map((c) => `${c.label} ${c.amountText}`.match(/([1-5])\s*세대/)?.[1]).find(Boolean)
        return gen ? `${gen}세대` : '가입'
      }
      const v = (cells: CellItem[]): GridValue =>
        b.canon.category === '실손의료비' ? silson(cells) : b.canon.category === '입원비' ? dailyValue(cells) : cellsValue(cells)
      return { key, category: b.canon.category, group: b.canon.group, label: b.canon.name, before: v(b.before), plans: b.plans.map(v) }
    })
  return rows
}

// ── 대표 양식 (보장분석 엑셀) — 줄 순서·이름 고정 ─────────────────────────────
interface TplRow {
  id: string
  group: string
  label: string
  from: string[]
  /** 값이 있을 때만 보이는 줄 */
  optional?: boolean
  /** cost: 비용담보(가입) · brainHeart: '뇌500 심500' */
  mode?: 'cost' | 'brainHeart'
  /** 질병|상해 두 칸 (수술비 1~5종) */
  pair?: [string[], string[]]
}
const SURGERY_TIERS: TplRow[] = [1, 2, 3, 4, 5].map((n) => ({ id: `surg${n}`, group: '수술비', label: `${n}종 수술비`, from: [], pair: [[`질병수술 ${n}종`, `수술 ${n}종`], [`상해수술 ${n}종`]] }))
export const GRID_TEMPLATE: TplRow[] = [
  { id: 'death', group: '사망', label: '일반/재해', from: ['일반사망', '상해사망'] },
  { id: 'deathSick', group: '사망', label: '질병사망', from: ['질병사망'], optional: true },
  { id: 'disInj', group: '후유장해', label: '상해3%후유장해', from: ['상해후유장해(3~80%미만)'] },
  { id: 'disSick', group: '후유장해', label: '질병3%후유장해', from: ['질병후유장해(3~80%미만)'] },
  { id: 'cancer', group: '암 진단비', label: '일반암', from: ['일반암 진단', '재진단암'] },
  { id: 'cancerSmall', group: '암 진단비', label: '유사암', from: ['유사암 진단'] },
  { id: 'cancerRad', group: '암 진단비', label: '항암방사선치료', from: ['항암방사선 치료'] },
  { id: 'cancerDrug', group: '암 진단비', label: '항암약물치료', from: ['항암약물 치료'] },
  { id: 'cancerTarget', group: '암 진단비', label: '표적항암치료', from: ['표적·면역 항암치료'] },
  { id: 'cancerProton', group: '암 진단비', label: '중입자·양성자', from: ['중입자·양성자 치료'], optional: true },
  { id: 'brain', group: '뇌 진단비', label: '뇌혈관 진단', from: ['뇌혈관질환 진단'] },
  { id: 'stroke', group: '뇌 진단비', label: '뇌졸중 진단', from: ['뇌졸중 진단'] },
  { id: 'bleed', group: '뇌 진단비', label: '뇌출혈진단비', from: ['뇌출혈 진단'] },
  { id: 'heart', group: '심장', label: '허혈성 진단', from: ['허혈성심장질환 진단'] },
  { id: 'ami', group: '심장', label: '급성심근경색', from: ['급성심근경색 진단'] },
  { id: 'arrhythmia', group: '심장', label: '부정맥 진단', from: ['부정맥 진단'], optional: true },
  { id: 'cardio', group: '심장', label: '심혈관질환 진단', from: ['심혈관질환 진단'], optional: true },
  { id: 'carer', group: '입원비', label: '간병인지원비', from: ['간병인사용 일당(상해)', '간병인사용 일당(질병)', '간병인사용 일당'] },
  { id: 'nursing', group: '입원비', label: '통합간호간병', from: ['통합간호간병'], optional: true },
  { id: 'hospInj', group: '입원비', label: '상해 입원비', from: ['상해입원 일당'] },
  { id: 'hospSick', group: '입원비', label: '질병 입원비', from: ['질병입원 일당'] },
  ...SURGERY_TIERS,
  { id: 'surgSick', group: '화재사', label: '질병 수술비', from: ['질병 수술', '질병수술(1~5종)', '수술(1~5종)'] },
  { id: 'surgInj', group: '화재사', label: '상해 수술비', from: ['상해 수술', '상해수술(1~5종)'] },
  { id: 'surgBH', group: '화재사', label: '뇌+심질병수술비', from: ['뇌혈관질환 수술', '심장질환 수술'], mode: 'brainHeart' },
  { id: 'cancerSurg', group: '암 수술비', label: '암 수술비', from: ['암 수술'] },
  { id: 'cancerSmallSurg', group: '암 수술비', label: '유사암 수술비', from: ['유사암 수술'], optional: true },
  { id: 'cancerHosp', group: '암 입원비', label: '암 입원비', from: ['암 입원일당'] },
  { id: 'fxSurg', group: '상해', label: '골절 수술비', from: ['골절 수술비'] },
  { id: 'cast', group: '상해', label: '깁스 치료비', from: ['깁스 치료비'] },
  { id: 'fx', group: '상해', label: '골절 진단비', from: ['골절 진단비'] },
  { id: 'burn', group: '상해', label: '화상 진단비', from: ['화상 진단비'] },
  { id: 'burnSurg', group: '상해', label: '화상 수술비', from: ['화상 수술비'], optional: true },
  { id: 'silson', group: '실손의료', label: '실비', from: ['실손의료비'] },
  { id: 'liability', group: '일배책', label: '일상배상책임', from: ['일상배상책임'] },
  { id: 'car11', group: '운전자', label: '11급', from: ['자동차사고부상 11급'] },
  { id: 'car14', group: '운전자', label: '14급', from: ['자동차사고부상 14급'] },
  { id: 'carInj', group: '운전자', label: '자동차사고부상', from: ['자동차사고부상'], optional: true },
  { id: 'carCost', group: '운전자', label: '비용담보', from: ['벌금(대인)', '벌금(대물)', '교통사고처리지원금', '변호사선임비용'], mode: 'cost' },
  { id: 'nSurg', group: '질병수술', label: 'N대수술', from: ['N대수술'] },
  { id: 'tooth', group: '치아', label: '치아보장', from: ['치아보장'] },
  { id: 'saving', group: '적금+연', label: '적립·연금', from: ['적립·연금'] }
]

const isSet = (v: GridValue): boolean => (typeof v === 'number' ? v > 0 : typeof v === 'string' ? v.trim() !== '' : false)

function combine(vals: GridValue[], mode?: TplRow['mode'], names?: string[]): GridValue {
  const set = vals.map((v, i) => ({ v, n: names?.[i] ?? '' })).filter((x) => isSet(x.v))
  if (!set.length) return null
  if (mode === 'cost') return '가입'
  if (mode === 'brainHeart') {
    const part = (re: RegExp, tag: string): string => {
      const x = set.filter((s) => re.test(s.n) && typeof s.v === 'number').reduce((a, s) => a + (s.v as number), 0)
      return x > 0 ? `${tag}${fmtGrid(x)}` : ''
    }
    const both = [part(/뇌/, '뇌'), part(/심장/, '심')].filter(Boolean)
    if (both.length === 2) return both.join(' ')
  }
  const nums = set.filter((x) => typeof x.v === 'number').map((x) => x.v as number)
  if (nums.length) return nums.reduce((a, n) => a + n, 0)
  return set[0].v
}

/** 회사별 비교를 대표 양식(고정 줄)의 격자로 만든다. 양식에 없는 담보는 extra(기타)로 뒤에. */
export function buildGrid(cmp: Comparison): CoverageGrid {
  const canon = buildCanonRows(cmp)
  const byName = new Map(canon.map((r) => [r.label, r]))
  const used = new Set<string>()
  const P = cmp.plans.length
  const pick = (names: string[]): { before: GridValue[]; plans: GridValue[][]; names: string[] } => {
    const rows = names.map((n) => byName.get(n)).filter((r): r is GridRow => !!r)
    rows.forEach((r) => used.add(r.label))
    return { before: rows.map((r) => r.before), plans: Array.from({ length: P }, (_, i) => rows.map((r) => r.plans[i])), names: rows.map((r) => r.label) }
  }
  const rows: GridRow[] = []
  for (const t of GRID_TEMPLATE) {
    if (t.pair) {
      t.pair.forEach((names, side) => {
        const x = pick(names)
        rows.push({ key: `${t.id}:${side ? '상해' : '질병'}`, category: '수술비', group: t.group, label: t.label, before: combine(x.before), plans: x.plans.map((v) => combine(v)), pairId: t.id, side: side as 0 | 1 })
      })
      continue
    }
    const x = pick(t.from)
    const row: GridRow = { key: t.id, category: '기타', group: t.group, label: t.label, before: combine(x.before, t.mode, x.names), plans: x.plans.map((v) => combine(v, t.mode, x.names)) }
    if (t.optional && !isSet(row.before) && !row.plans.some(isSet)) continue
    rows.push(row)
  }
  // 납입면제는 양식 맨 아래(값 있을 때), 그 밖에 양식에 없는 담보는 '기타'
  for (const r of canon) {
    if (used.has(r.label)) continue
    if (r.group === '납입면제') rows.push({ ...r, key: `w:${r.key}` })
  }
  for (const r of canon) {
    if (used.has(r.label) || r.group === '납입면제') continue
    rows.push({ ...r, key: `x:${r.key}`, group: '기타', extra: true })
  }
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
    .map((r) => ({ key: r.key, category: r.category, group: r.group, label: r.label, before: null, plans: plans.map(() => null), manual: true }))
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

export async function buildGridWorkbook(g: CoverageGrid, meta: { customerName: string; staffName?: string; date?: string; includeExtra?: boolean }): Promise<import('exceljs').Workbook> {
  const ExcelJS = await loadExcelJs()
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('보장분석표', { views: [{ state: 'frozen', xSplit: 4, ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } })
  const P = g.plans.length
  // 칸: 1-2 기존 합계 · 3 보장범위 · 4 담보내용 · 5-6 이후 합계 · 7.. 증권마다 두 칸(질병|상해)
  const PC = (i: number): number => 7 + i * 2
  const lastCol = 6 + P * 2
  const thin = { style: 'thin' as const, color: { argb: ARGB('#7f7f7f') } }
  const border = { top: thin, left: thin, bottom: thin, right: thin }
  const fill = (hex: string): import('exceljs').Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(hex) } })
  const font = (o: { bold?: boolean; color?: string; size?: number } = {}): Partial<import('exceljs').Font> => ({ name: '맑은 고딕', size: o.size ?? 10, bold: o.bold, color: { argb: ARGB(o.color ?? '#000000') } })
  type St = { bg?: string; color?: string; bold?: boolean; align?: 'left' | 'right' | 'center'; size?: number; wrap?: boolean }
  const set = (r: number, c: number, v: string | number, o: St = {}, c2?: number): void => {
    if (c2 && c2 > c) ws.mergeCells(r, c, r, c2)
    const cell = ws.getCell(r, c)
    cell.value = v
    if (o.bg) cell.fill = fill(o.bg)
    cell.font = font({ bold: o.bold, color: o.color, size: o.size })
    cell.alignment = { horizontal: o.align ?? 'center', vertical: 'middle', wrapText: o.wrap }
    for (let k = c; k <= (c2 ?? c); k++) ws.getCell(r, k).border = border
  }
  const rows = g.rows.filter((r) => meta.includeExtra || !r.extra)
  const after = gridPremiumAfter(g)
  const diff = after - g.beforePremium
  const date = meta.date ?? new Date().toISOString().slice(0, 10)
  const NAVY = '#1f3864'
  const PINK = '#f4cccc'
  const GREEN = '#d9ead3'

  // 제목 · 정보
  set(1, 1, '보 장 분 석 표', { bold: true, size: 15 }, lastCol)
  ws.getRow(1).height = 30
  const saveTxt = diff < 0 ? `매달 ${Math.abs(diff).toLocaleString('ko-KR')}원 절약` : diff > 0 ? `매달 ${diff.toLocaleString('ko-KR')}원 증가` : '보험료 동일'
  set(2, 1, `고객 ${meta.customerName || '고객'}  |  ${date}${meta.staffName ? `  |  ${meta.staffName}` : ''}  |  단위 만원  |  보험료 ${g.beforePremium.toLocaleString('ko-KR')}원 → ${after.toLocaleString('ko-KR')}원 (${saveTxt})`, { align: 'left', size: 9.5, color: '#334155' }, lastCol)
  // 머리 (3~4행)
  const head = (c: number, c2: number, v: string): void => {
    ws.mergeCells(3, c, 4, c2)
    const cell = ws.getCell(3, c)
    cell.value = v
    cell.fill = fill(NAVY)
    cell.font = font({ bold: true, color: '#ffffff' })
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    for (const r of [3, 4]) for (let k = c; k <= c2; k++) ws.getCell(r, k).border = border
  }
  head(1, 2, '기존 합계')
  head(3, 3, '보장범위')
  head(4, 4, '담보내용')
  head(5, 6, '이후 합계')
  g.plans.forEach((p, i) => {
    set(3, PC(i), p.label, { bg: '#8497b0', color: '#ffffff', bold: true }, PC(i) + 1)
    set(4, PC(i), [p.kind, p.product].filter(Boolean).join(' ') || ' ', { bg: '#d9d9d9', color: '#c00000', bold: true, size: 9 }, PC(i) + 1)
  })
  ws.getRow(3).height = 20
  ws.getRow(4).height = 18

  // 본문
  let r = 5
  const groupStart = new Map<string, number>()
  const pairLookup = new Map<string, GridRow>()
  rows.forEach((x) => x.pairId && x.side === 1 && pairLookup.set(x.pairId, x))
  let pairHeaderDone = false
  const numOrText = (v: GridValue): string => fmtGrid(v)
  for (const row of rows) {
    if (row.pairId && row.side === 1) continue
    const grp = rowGroup(row)
    if (row.pairId && !pairHeaderDone) {
      // 질병 / 상해 머리줄
      if (!groupStart.has(grp)) groupStart.set(grp, r)
      const sub: St = { bg: '#f2f2f2', bold: true, size: 9.5 }
      set(r, 1, '질병', { ...sub, bg: PINK })
      set(r, 2, '상해', { ...sub, bg: PINK })
      set(r, 3, grp, { bold: true })
      set(r, 4, '질병 / 상해', sub)
      set(r, 5, '질병', { ...sub, bg: GREEN })
      set(r, 6, '상해', { ...sub, bg: GREEN })
      g.plans.forEach((_, i) => {
        set(r, PC(i), '질병', sub)
        set(r, PC(i) + 1, '상해', sub)
      })
      pairHeaderDone = true
      r++
    }
    if (!groupStart.has(grp)) groupStart.set(grp, r)
    const beforeCell = (v: GridValue, c: number, c2?: number): void =>
      set(r, c, isSet(v) ? numOrText(v) : '없음', { bg: PINK, bold: true, align: 'right', color: isSet(v) ? '#000000' : '#c00000' }, c2)
    set(r, 3, grp, { bold: true })
    set(r, 4, row.label, { bold: true })
    if (row.pairId) {
      const other = pairLookup.get(row.pairId)
      beforeCell(row.before, 1)
      beforeCell(other?.before ?? null, 2)
      set(r, 5, numOrText(afterValue(row)) || '0', { bg: GREEN, bold: true, align: 'right' })
      set(r, 6, numOrText(other ? afterValue(other) : null) || '0', { bg: GREEN, bold: true, align: 'right' })
      g.plans.forEach((_, i) => {
        set(r, PC(i), numOrText(row.plans[i]), { align: 'right' })
        set(r, PC(i) + 1, numOrText(other?.plans[i] ?? null), { align: 'right' })
      })
    } else {
      beforeCell(row.before, 1, 2)
      const av = afterValue(row)
      set(r, 5, row.label === '실비' && !isSet(av) && isSet(row.before) ? '기존 유지' : numOrText(av) || '0', { bg: GREEN, bold: true, align: 'right' }, 6)
      g.plans.forEach((_, i) => set(r, PC(i), numOrText(row.plans[i]), { align: 'right' }, PC(i) + 1))
    }
    ws.getRow(r).height = 19
    r++
  }
  // 보장범위 칸 합치기
  const starts = [...groupStart.entries()]
  starts.forEach(([, st], i) => {
    const end = (starts[i + 1]?.[1] ?? r) - 1
    if (end > st) ws.mergeCells(st, 3, end, 3)
  })
  // 보험료
  const GRAY = '#e7e6e6'
  set(r, 1, g.beforePremium.toLocaleString('ko-KR'), { bg: GRAY, bold: true, align: 'right' }, 2)
  set(r, 3, '보험료', { bg: GRAY, bold: true })
  set(r, 4, '보험료 합계', { bg: GRAY, bold: true })
  set(r, 5, after.toLocaleString('ko-KR'), { bg: GRAY, bold: true, align: 'right' }, 6)
  g.plans.forEach((p, i) => set(r, PC(i), p.premium ? p.premium.toLocaleString('ko-KR') : '', { bg: GRAY, bold: true, align: 'right' }, PC(i) + 1))
  ws.getRow(r).height = 22

  // 칸 너비 — 담보는 가장 긴 이름에 맞춤, 기존·이후는 같은 너비
  const w = (s: string): number => [...s].reduce((n, ch) => n + (/[ㄱ-힣]/.test(ch) ? 2 : 1), 0)
  ws.getColumn(1).width = 7.5
  ws.getColumn(2).width = 7.5
  ws.getColumn(3).width = Math.max(8, ...rows.map((x) => w(rowGroup(x)))) + 2
  ws.getColumn(4).width = Math.max(10, ...rows.map((x) => w(x.label))) + 2
  ws.getColumn(5).width = 7.5
  ws.getColumn(6).width = 7.5
  g.plans.forEach((p, i) => {
    const half = Math.max(7, Math.ceil((Math.max(w(p.label), w(`${p.kind} ${p.product}`)) + 2) / 2))
    ws.getColumn(PC(i)).width = half
    ws.getColumn(PC(i) + 1).width = half
  })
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
