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
  /** 기존 보험에 표시한 처리 — keep: 그대로 유지(이후 보험에도 들어감) · cancel: 해지할 보험 */
  status?: 'keep' | 'cancel'
  /** 이후 보험 칸 중 '유지'로 기존 보험에서 그대로 가져온 칸 (고칠 수 없음, 값은 기존 칸을 따라감) */
  kept?: boolean
}
export interface GridRow {
  key: string
  category: CoverageCategory
  label: string
  before: GridValue
  /** 기존 보험 증권별 값 — beforeBy[i] = CoverageGrid.beforePlans[i]. 있으면 before(기존 합계)는 이 칸들의 합. */
  beforeBy?: GridValue[]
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
  /** 기존 보험 증권 칸 (회사별 정리·수정용) */
  beforePlans?: GridPlan[]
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
  /** 기존 보험 증권별 처리 — planId → 유지/해지 */
  beforeStatus?: Record<string, 'keep' | 'cancel'>
  /** 직접 추가한 기존 보험 증권 */
  extraBeforePlans?: { id: string; label: string; kind: '생명' | '손해' | '' }[]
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

/**
 * 실손 세대 — 문서에 적힌 세대가 우선, 없으면 계약일로 판단.
 * 1세대 ~2009.09 · 2세대 2009.10~2017.03 · 3세대 2017.04~2021.06 · 4세대 2021.07~2026.05.05 · 5세대 2026.05.06~
 */
export function silsonGeneration(labelText: string, contractDate?: string | null): number | null {
  const m = labelText.match(/([1-5])\s*세대/)
  if (m) return Number(m[1])
  if (!contractDate) return null
  const [y, mo = '01', d] = contractDate.split('-')
  const ym = Number(y) * 100 + Number(mo)
  if (!Number.isFinite(ym)) return null
  if (ym < 200910) return 1
  if (ym < 201704) return 2
  if (ym < 202107) return 3
  // 5세대는 2026-05-06 출시 (날짜를 모르는 2026-05 는 5세대로 본다)
  if (ym < 202605 || (ym === 202605 && d !== undefined && Number(d) < 6)) return 4
  return 5
}

/** 실비 칸을 눌렀을 때 띄우는 상세 창용 정보 — 세대·계약일·이 증권의 실손 담보. */
export function silsonDetail(cells: CellItem[]): { gen: number | null; contractDate: string | null; items: { label: string; amount: string }[] } {
  const text = cells.map((c) => `${c.label} ${c.amountText}`).join(' ')
  const contractDate = cells.map((c) => c.contractDate).find((d): d is string => !!d) ?? null
  return {
    gen: silsonGeneration(text, contractDate),
    contractDate,
    items: cells.map((c) => ({ label: c.label, amount: c.amountManwon ? `${fmtGrid(c.amountManwon)}만원` : c.amountText || '가입' }))
  }
}

/** 실손 칸 — '2세대 · 2015.03.02 가입' (세대와 가입한 날짜만. 모르는 부분은 빼고, 아무것도 모르면 '가입'). 한도·면책은 칸을 누르면 뜨는 약관 창에서 본다. */
export function silsonValue(cells: CellItem[]): GridValue {
  if (!cells.length) return null
  const text = cells.map((c) => `${c.label} ${c.amountText}`).join(' ')
  const date = cells.map((c) => c.contractDate).find((d): d is string => !!d) ?? null
  const gen = silsonGeneration(text, date)
  const parts = [gen ? `${gen}세대` : '', date ? `${date.slice(0, 10).replace(/-/g, '.')} 가입` : ''].filter(Boolean)
  return parts.length ? parts.join(' · ') : '가입'
}

/** 자동차사고부상 — 14급 금액 기준. 원문에 '14급 ○만원'이 있으면 그 금액, 없으면 판독 금액. */
export function car14Value(cells: CellItem[]): GridValue {
  if (!cells.length) return null
  let sum = 0
  for (const c of cells) {
    const m = `${c.amountText} ${c.label}`.match(/14\s*급[^0-9]{0,6}([\d,.]+)\s*(억|만|원)?/)
    if (m) {
      const n = Number(m[1].replace(/,/g, ''))
      sum += m[2] === '원' ? Math.round(n / 10000) : m[2] === '억' ? n * 10000 : n
    } else sum += c.amountManwon ?? 0
  }
  return sum > 0 ? sum : cellsValue(cells)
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

/**
 * 간병인 사용일당·통합간호간병 일당 — 한 회사 안에서 특약이 여러 개면 각각 받으므로 더한다
 * (KB: 간병인사용 질병입원일당Ⅱ 5만 + (감액없음) 10만 = 15만). 같은 이름·같은 금액이
 * 두 번 읽히면(상해·질병 구분이 회사 담보명에 없는 한화 등) 한 번만 센다.
 */
function carerValue(cells: CellItem[]): GridValue {
  if (cells.length === 0) return null
  const seen = new Map<string, number>()
  for (const c of cells) {
    const n = c.amountManwon ?? 0
    if (n <= 0) continue
    const k = `${c.insurer ?? ''}|${(c.label ?? '').replace(/\s+/g, '')}`
    seen.set(k, Math.max(seen.get(k) ?? 0, n))
  }
  const sum = [...seen.values()].reduce((a, n) => a + n, 0)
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
      const v = (cells: CellItem[]): GridValue =>
        b.canon.category === '실손의료비'
          ? silsonValue(cells)
          : b.canon.name.startsWith('자동차사고부상')
            ? car14Value(cells)
            : b.canon.name.startsWith('간병인사용 일당') || b.canon.name.startsWith('통합간호간병')
              ? carerValue(cells)
              : b.canon.category === '입원비'
                ? dailyValue(cells)
              : cellsValue(cells)
      const beforeBy = cmp.beforeDocs?.map((d) => v(b.before.filter((c) => c.docId === d.id)))
      return { key, category: b.canon.category, group: b.canon.group, label: b.canon.name, before: v(b.before), ...(beforeBy ? { beforeBy } : {}), plans: b.plans.map(v) }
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
  /** cost: 비용담보(가입) · brainHeart: '뇌500 심500' · carer: 간병인 일당(상해·질병은 더하지 않는다) */
  mode?: 'cost' | 'brainHeart' | 'carer'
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
  // 넓은 담보는 좁은 병도 보장한다 — 뇌혈관 ⊃ 뇌졸중 ⊃ 뇌출혈, 허혈성 ⊃ 급성심근경색.
  // 그래서 좁은 줄에는 넓은 담보 금액까지 더해 "그 병에 걸리면 받는 돈"을 보여 준다.
  { id: 'stroke', group: '뇌 진단비', label: '뇌졸중 진단', from: ['뇌졸중 진단', '뇌혈관질환 진단'] },
  { id: 'bleed', group: '뇌 진단비', label: '뇌출혈진단비', from: ['뇌출혈 진단', '뇌졸중 진단', '뇌혈관질환 진단'] },
  { id: 'heart', group: '심장', label: '허혈성 진단', from: ['허혈성심장질환 진단'] },
  { id: 'ami', group: '심장', label: '급성심근경색', from: ['급성심근경색 진단', '허혈성심장질환 진단'] },
  { id: 'arrhythmia', group: '심장', label: '부정맥 진단', from: ['부정맥 진단'], optional: true },
  { id: 'cardio', group: '심장', label: '심혈관질환 진단', from: ['심혈관질환 진단'], optional: true },
  // 간병인 사용일당만 — 질병|상해 두 칸 (2026-12-22 대표: 간병인 사용했을 때 받는 돈만, 상해·질병 쪼개서)
  // 상해·질병 구분 없는 담보(한화 '간병인사용입원생활비' 등)는 어느 쪽이든 받으므로 양쪽에 넣는다.
  { id: 'carer', group: '입원비', label: '간병인 사용일당', from: [], pair: [['간병인사용 일당(질병)', '간병인사용 일당'], ['간병인사용 일당(상해)', '간병인사용 일당']] },
  // 통합간호간병(간호·간병통합서비스 1~180일) — 질병|상해 두 칸, 구분 없는 담보(한화)는 양쪽에. 181일 이상은 빼고 계산한다.
  { id: 'nursing', group: '입원비', label: '통합간호간병', from: [], pair: [['통합간호간병(질병)', '통합간호간병'], ['통합간호간병(상해)', '통합간호간병']], optional: true },
  { id: 'hospInj', group: '입원비', label: '상해 입원비', from: ['상해입원 일당'] },
  { id: 'hospSick', group: '입원비', label: '질병 입원비', from: ['질병입원 일당'] },
  { id: 'hospIcu', group: '입원비', label: '중환자실 입원비', from: ['중환자실 입원일당'], optional: true },
  { id: 'hospGeneral', group: '입원비', label: '종합병원 입원비', from: ['종합병원 입원일당'], optional: true },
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
  { id: 'car14', group: '운전자', label: '자동차사고부상(14급)', from: ['자동차사고부상 14급', '자동차사고부상'] },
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
  if (mode === 'carer') {
    // 상해 일당과 질병 일당은 같은 날 둘 다 받는 돈이 아니다 — 더하면 하루 금액이 두 배로 보인다.
    // 상해·질병 구분 없는 담보(공통)는 어느 쪽이든 받으므로 양쪽에 더한다.
    const num = (re: RegExp, not?: RegExp): number =>
      set.filter((x) => typeof x.v === 'number' && re.test(x.n) && !(not && not.test(x.n))).reduce((a, x) => a + (x.v as number), 0)
    const inj = num(/[(·]상해\)/)
    const sick = num(/[(·]질병\)/)
    const common = num(/./, /[(·](상해|질병)\)/)
    if (inj + sick + common > 0) {
      if (inj > 0 && sick > 0 && inj !== sick) return `상이(상해${fmtGrid(common + inj)}·질병${fmtGrid(common + sick)})`
      return common + Math.max(inj, sick)
    }
  }
  const nums = set.filter((x) => typeof x.v === 'number').map((x) => x.v as number)
  if (nums.length) return nums.reduce((a, n) => a + n, 0)
  return set[0].v
}

const toGridPlan = (p: { id: string; label: string; insurer: string | null; product: string | null; premium: number }): GridPlan => ({
  id: p.id,
  label: p.insurer?.trim() || p.label,
  kind: insurerKind(p.insurer ?? p.label),
  product: (p.product ?? '').replace(/무배당|\(무\)/g, '').trim().slice(0, 16),
  premium: p.premium
})

/** 칸들의 합 — 숫자는 더하고, 숫자가 하나도 없으면 첫 글자값(가입 등). */
export function sumValues(vals: GridValue[]): GridValue {
  const nums = vals.filter((v): v is number => typeof v === 'number' && v > 0)
  if (nums.length) return nums.reduce((s, n) => s + n, 0)
  const txt = vals.find((v) => typeof v === 'string' && v.trim())
  return (txt as string | undefined) ?? null
}

/** 회사별 비교를 대표 양식(고정 줄)의 격자로 만든다. 양식에 없는 담보는 extra(기타)로 뒤에. */
export function buildGrid(cmp: Comparison): CoverageGrid {
  const canon = buildCanonRows(cmp)
  const byName = new Map(canon.map((r) => [r.label, r]))
  const used = new Set<string>()
  const P = cmp.plans.length
  const B = cmp.beforeDocs?.length ?? 0
  const pick = (names: string[]): { before: GridValue[]; by: GridValue[][]; plans: GridValue[][]; names: string[] } => {
    const rows = names.map((n) => byName.get(n)).filter((r): r is GridRow => !!r)
    rows.forEach((r) => used.add(r.label))
    return {
      before: rows.map((r) => r.before),
      by: Array.from({ length: B }, (_, i) => rows.map((r) => r.beforeBy?.[i] ?? null)),
      plans: Array.from({ length: P }, (_, i) => rows.map((r) => r.plans[i])),
      names: rows.map((r) => r.label)
    }
  }
  // 기존 보험을 증권별로 나눴으면 '기존 합계'는 그 칸들의 합 — 표에서 칸을 더한 값과 합계가 항상 맞는다.
  const withBy = (row: GridRow, by: GridValue[]): GridRow => (B ? { ...row, beforeBy: by, before: sumValues(by) } : row)
  const rows: GridRow[] = []
  for (const t of GRID_TEMPLATE) {
    if (t.pair) {
      const made = t.pair.map((names, side) => {
        const x = pick(names)
        return withBy({ key: `${t.id}:${side ? '상해' : '질병'}`, category: '수술비', group: t.group, label: t.label, before: combine(x.before), plans: x.plans.map((v) => combine(v)), pairId: t.id, side: side as 0 | 1 }, x.by.map((v) => combine(v)))
      })
      // optional pair(통합간호간병 등)는 값이 있을 때만 보인다
      if (t.optional && !made.some((r) => isSet(r.before) || r.plans.some(isSet))) continue
      rows.push(...made)
      continue
    }
    const x = pick(t.from)
    const row: GridRow = withBy({ key: t.id, category: t.id === 'silson' ? '실손의료비' : '기타', group: t.group, label: t.label, before: combine(x.before, t.mode, x.names), plans: x.plans.map((v) => combine(v, t.mode, x.names)) }, x.by.map((v) => combine(v, t.mode, x.names)))
    if (t.optional && !isSet(row.before) && !row.plans.some(isSet)) continue
    rows.push(row)
  }
  // 납입면제는 양식 맨 아래(값 있을 때), 그 밖에 양식에 없는 담보는 '기타'
  // 납입면제는 종류가 많아 표가 지저분해진다 — 한 줄로 모아 '있음'만 적는다(없으면 빈칸 → 화면에서 '없음').
  const waivers = canon.filter((r) => !used.has(r.label) && r.group === '납입면제')
  if (waivers.length) {
    const any = (vals: GridValue[]): GridValue => (vals.some(isSet) ? '있음' : null)
    rows.push(
      withBy(
        { key: 'waiver', category: '기타', group: '납입면제', label: '납입면제', before: any(waivers.map((r) => r.before)), plans: Array.from({ length: P }, (_, i) => any(waivers.map((r) => r.plans[i]))) },
        Array.from({ length: B }, (_, i) => any(waivers.map((r) => r.beforeBy?.[i] ?? null)))
      )
    )
  }
  for (const r of canon) {
    if (used.has(r.label) || r.group === '납입면제') continue
    rows.push(withBy({ ...r, key: `x:${r.key}`, group: '기타', extra: true }, r.beforeBy ?? []))
  }
  return {
    rows,
    plans: cmp.plans.map(toGridPlan),
    ...(cmp.beforeDocs ? { beforePlans: cmp.beforeDocs.map(toGridPlan) } : {}),
    beforePremium: cmp.beforePremium,
    beforeInsurers: cmp.beforeInsurers
  }
}

/** 분야 칸 이름 (같은 이름끼리 칸을 합친다) */
export const rowGroup = (r: { category: string; group?: string }): string => r.group ?? r.category

/** 고친 내용을 덮어쓴 최종 격자. */
export function applyEdits(grid: CoverageGrid, e: GridEdits): CoverageGrid {
  const manualPlan = (p: { id: string; label: string; kind: '생명' | '손해' | '' }): GridPlan => ({ id: p.id, label: p.label, kind: p.kind, product: '', premium: e.premiums[p.id] ?? 0, manual: true })
  const plans: GridPlan[] = [...grid.plans.map((p) => ({ ...p, premium: e.premiums[p.id] ?? p.premium })), ...e.extraPlans.map(manualPlan)]
  const extraBefore = e.extraBeforePlans ?? []
  // 기존 보험 증권 칸 — 판독된 증권 + 직접 넣은 증권. 하나도 없으면 예전처럼 합계만 쓴다.
  const status = e.beforeStatus ?? {}
  const beforePlans: GridPlan[] = [...(grid.beforePlans ?? []).map((p) => ({ ...p, premium: e.premiums[p.id] ?? p.premium })), ...extraBefore.map(manualPlan)].map((p) => (status[p.id] ? { ...p, status: status[p.id] } : p))
  // '유지'로 표시한 기존 보험은 이후 보험에도 같은 값으로 들어간다
  const keptIdx = beforePlans.map((p, i) => (p.status === 'keep' ? i : -1)).filter((i) => i >= 0)
  const keptPlans: GridPlan[] = keptIdx.map((i) => ({ ...beforePlans[i], id: `keep:${beforePlans[i].id}`, status: undefined, kept: true }))
  const BN = grid.beforePlans?.length ?? 0
  const useBy = beforePlans.length > 0
  const extraN = e.extraPlans.length
  const base: GridRow[] = grid.rows.filter((r) => !e.removedRows.includes(r.key)).map((r) => ({ ...r, plans: [...r.plans, ...Array<GridValue>(extraN).fill(null)] }))
  const added: GridRow[] = e.addedRows
    .filter((r) => !e.removedRows.includes(r.key))
    .map((r) => ({ key: r.key, category: r.category, group: r.group, label: r.label, before: null, plans: plans.map(() => null), manual: true }))
  // 직접 추가한 줄은 같은 분야 끝에 붙인다
  const rows: GridRow[] = []
  const cats = [...new Set([...base.map(rowGroup), ...added.map(rowGroup)])]
  for (const c of cats) rows.push(...base.filter((r) => rowGroup(r) === c), ...added.filter((r) => rowGroup(r) === c))
  const cell = (rowKey: string, planId: string, v: GridValue): GridValue => {
    const k = `${rowKey}|${planId}`
    return k in e.cells ? e.cells[k] : v
  }
  return {
    ...grid,
    plans: [...plans, ...keptPlans],
    ...(useBy ? { beforePlans, beforePremium: (BN === 0 ? grid.beforePremium : 0) + beforePlans.reduce((s, p) => s + (p.premium || 0), 0) } : {}),
    rows: rows.map((r) => {
      const out: GridRow = { ...r, label: e.labels[r.key] ?? r.label, plans: r.plans.map((v, i) => cell(r.key, plans[i].id, v)) }
      if (!useBy) return out
      // 증권별 원본이 없는(예전 자료) 기존 합계는 첫 칸 앞에 '그대로' 얹는다
      const legacy = BN === 0 ? r.before : null
      const by = beforePlans.map((p, i) => cell(r.key, p.id, r.beforeBy?.[i] ?? null))
      out.beforeBy = by
      out.plans = [...out.plans, ...keptIdx.map((i) => by[i])]
      out.before = sumValues(legacy != null ? [legacy, ...by] : by)
      return out
    })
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
  addSimpleSheet(wb, g, meta)
  addCompanySheet(wb, g, meta, '보장분석표', g.plans, (row, i) => row.plans[i] ?? null)
  // 기존 보험도 회사별로 정리한 표 (기존 증권이 있을 때)
  if (g.beforePlans?.length) addCompanySheet(wb, g, meta, '기존 보험 정리', g.beforePlans, (row, i) => row.beforeBy?.[i] ?? null)
  return wb
}

/** 대표 양식 한 장 — cols 가 오른쪽 증권 칸(이후 증권 또는 기존 증권). */
function addCompanySheet(
  wb: import('exceljs').Workbook,
  g: CoverageGrid,
  meta: { customerName: string; staffName?: string; date?: string; includeExtra?: boolean },
  name: string,
  cols: GridPlan[],
  val: (row: GridRow, i: number) => GridValue
): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', xSplit: 4, ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } })
  const P = cols.length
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
  cols.forEach((p, i) => {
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
      cols.forEach((_, i) => {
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
      cols.forEach((_, i) => {
        set(r, PC(i), numOrText(val(row, i)), { align: 'right' })
        set(r, PC(i) + 1, numOrText(other ? val(other, i) : null), { align: 'right' })
      })
    } else {
      beforeCell(row.before, 1, 2)
      const av = afterValue(row)
      set(r, 5, row.label === '실비' && !isSet(av) && isSet(row.before) ? '기존 유지' : numOrText(av) || '0', { bg: GREEN, bold: true, align: 'right' }, 6)
      cols.forEach((_, i) => set(r, PC(i), numOrText(val(row, i)), { align: 'right' }, PC(i) + 1))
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
  cols.forEach((p, i) => set(r, PC(i), p.premium ? p.premium.toLocaleString('ko-KR') : '', { bg: GRAY, bold: true, align: 'right' }, PC(i) + 1))
  ws.getRow(r).height = 22

  // 칸 너비 — 담보는 가장 긴 이름에 맞춤, 기존·이후는 같은 너비
  const w = (s: string): number => [...s].reduce((n, ch) => n + (/[ㄱ-힣]/.test(ch) ? 2 : 1), 0)
  ws.getColumn(1).width = 7.5
  ws.getColumn(2).width = 7.5
  ws.getColumn(3).width = Math.max(8, ...rows.map((x) => w(rowGroup(x)))) + 2
  ws.getColumn(4).width = Math.max(10, ...rows.map((x) => w(x.label))) + 2
  ws.getColumn(5).width = 7.5
  ws.getColumn(6).width = 7.5
  cols.forEach((p, i) => {
    const half = Math.max(7, Math.ceil((Math.max(w(p.label), w(`${p.kind} ${p.product}`)) + 2) / 2))
    ws.getColumn(PC(i)).width = half
    ws.getColumn(PC(i) + 1).width = half
  })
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

// ── 한눈에 보기 (고객용 쉬운 표) ───────────────────────────────────────────────
/** 보장 분야 표시 — 그림·이름·색 (대표 확정 시안 ④) */
export const SIMPLE_GROUPS: Record<string, { icon: string; name: string; color: string; bg: string; daily?: boolean }> = {
  사망: { icon: '🕊️', name: '사망', color: '#475569', bg: '#f8fafc' },
  후유장해: { icon: '🦽', name: '후유장해', color: '#6d28d9', bg: '#faf5ff' },
  '암 진단비': { icon: '🎗️', name: '암', color: '#be123c', bg: '#fff5f6' },
  '뇌 진단비': { icon: '🧠', name: '뇌', color: '#0369a1', bg: '#f5faff' },
  심장: { icon: '❤️', name: '심장', color: '#b91c1c', bg: '#fff7f7' },
  입원비: { icon: '🏥', name: '입원 (1일)', color: '#0f766e', bg: '#f4fdfb', daily: true },
  수술비: { icon: '🩺', name: '수술 (1~5종)', color: '#b45309', bg: '#fffaf0' },
  화재사: { icon: '🩺', name: '수술', color: '#b45309', bg: '#fffaf0' },
  '암 수술비': { icon: '🎗️', name: '암 수술', color: '#9f1239', bg: '#fff5f6' },
  '암 입원비': { icon: '🎗️', name: '암 입원 (1일)', color: '#9f1239', bg: '#fff5f6', daily: true },
  상해: { icon: '🩹', name: '골절·화상', color: '#c2410c', bg: '#fff7ed' },
  실손의료: { icon: '💊', name: '실손', color: '#2563eb', bg: '#f5f8ff' },
  일배책: { icon: '🤝', name: '일상배상', color: '#0d9488', bg: '#f0fdfa' },
  운전자: { icon: '🚗', name: '운전자', color: '#1d4ed8', bg: '#f5f8ff' },
  질병수술: { icon: '🩺', name: 'N대수술', color: '#b45309', bg: '#fffaf0' },
  치아: { icon: '🦷', name: '치아', color: '#0891b2', bg: '#f0fbff' },
  '적금+연': { icon: '💰', name: '적립·연금', color: '#a16207', bg: '#fffbeb' },
  납입면제: { icon: '📄', name: '납입면제', color: '#64748b', bg: '#f8fafc' },
  기타: { icon: '📋', name: '기타', color: '#64748b', bg: '#f8fafc' }
}
const SIMPLE_LABEL: Record<string, string> = {
  '일반/재해': '일반/재해 사망',
  질병사망: '질병 사망',
  일반암: '일반암 진단',
  유사암: '유사암 진단',
  항암방사선치료: '항암방사선 치료',
  항암약물치료: '항암약물 치료',
  표적항암치료: '표적항암 치료',
  뇌출혈진단비: '뇌출혈 진단',
  '허혈성 진단': '허혈성심장 진단',
  급성심근경색: '급성심근경색 진단',
  '간병인 사용일당': '간병인 사용일당',
  '상해 입원비': '상해 입원',
  '질병 입원비': '질병 입원'
}
const simpleLabel = (l: string): string => {
  const m = l.match(/^(상해|질병)3%후유장해$/)
  if (m) return `${m[1]} 후유장해 (3%~)`
  return SIMPLE_LABEL[l] || l
}

/** 한 쪽(이전 보험 / 이후 보험)을 증권별로 펼친 깔끔한 표의 한 줄 */
export interface SideRow {
  key: string
  group: string
  label: string
  /** 증권별 값 — SideTable.plans 와 같은 순서 */
  values: GridValue[]
  total: GridValue
}
export interface SideTable {
  plans: GridPlan[]
  rows: SideRow[]
  premium: number
}

/** 이전 보험(before) 또는 이후 보험(after)을 증권별로 정리한 표. 그 쪽에 값이 없는 줄은 뺀다. */
export function buildSideTable(g: CoverageGrid, side: 'before' | 'after'): SideTable {
  const plans = side === 'before' ? (g.beforePlans ?? []) : g.plans
  const rows: SideRow[] = []
  for (const r of g.rows) {
    if (r.extra) continue
    const values = side === 'before' ? (r.beforeBy ?? []) : r.plans
    const total = side === 'before' ? r.before : afterValue(r)
    if (!has(total) && !values.some(has)) continue
    const label = simpleLabel(r.label) + (r.pairId ? (r.side ? ' (상해)' : ' (질병)') : '')
    rows.push({ key: r.key, group: rowGroup(r), label, values: plans.map((_, i) => values[i] ?? null), total })
  }
  return { plans, rows, premium: side === 'before' ? g.beforePremium : gridPremiumAfter(g) }
}

export interface SimpleRow {
  key: string
  group: string
  label: string
  before: GridValue
  after: GridValue
  change: Change
  /** 수술비 1~5종 — 한 줄에 질병 | 상해 나란히 ([질병, 상해]) */
  pair?: { before: [GridValue, GridValue]; after: [GridValue, GridValue]; change: [Change, Change] }
}

/** 한눈에 보기 줄 — 양쪽 다 비어 있는 줄은 뺀다. 수술비 1~5종은 한 줄에 질병 | 상해 가로로. */
export function buildSimpleRows(g: CoverageGrid): SimpleRow[] {
  const out: SimpleRow[] = []
  for (const r of g.rows) {
    if (r.extra) continue
    if (r.pairId) {
      if (r.side === 1) continue
      const o = g.rows.find((x) => x.pairId === r.pairId && x.side === 1)
      const b: [GridValue, GridValue] = [r.before, o?.before ?? null]
      const a: [GridValue, GridValue] = [afterValue(r), o ? afterValue(o) : null]
      if (![...b, ...a].some(isSet)) continue
      const none: Change = { kind: 'none', text: '', tag: '' }
      out.push({ key: r.key, group: rowGroup(r), label: r.label, before: b[0], after: a[0], change: changeOf(r), pair: { before: b, after: a, change: [changeOf(r), o ? changeOf(o) : none] } })
      continue
    }
    const after = afterValue(r)
    if (!isSet(r.before) && !isSet(after)) continue
    out.push({ key: r.key, group: rowGroup(r), label: simpleLabel(r.label), before: r.before, after, change: changeOf(r) })
  }
  return out
}

/** 쉬운 금액 — 5,000 → '5,000만원', 21000 → '2억 1,000만원'. 글자 값은 그대로. */
export function fmtWonWords(v: GridValue): string {
  if (v == null || v === '') return ''
  if (typeof v === 'string') return v
  if (v <= 0) return ''
  const eok = Math.floor(v / 10000)
  const rest = Math.round(v % 10000)
  if (!eok) return `${rest.toLocaleString('ko-KR')}만원`
  return rest ? `${eok}억 ${rest.toLocaleString('ko-KR')}만원` : `${eok}억원`
}

export const CHANGE_LABEL: Record<ChangeKind, { text: string; color: string; bg: string }> = {
  up: { text: '▲ 늘어남', color: '#047857', bg: '#d1fae5' },
  new: { text: '✨ 신규', color: '#047857', bg: '#d1fae5' },
  // 변화 칸에는 좋아진 것(늘어남·신규)만 적는다 — 줄었거나 같은 줄은 빈칸
  down: { text: '', color: '#64748b', bg: '#f1f5f9' },
  gone: { text: '', color: '#64748b', bg: '#f1f5f9' },
  same: { text: '', color: '#64748b', bg: '#f1f5f9' },
  keep: { text: '', color: '#64748b', bg: '#f1f5f9' },
  none: { text: '', color: '#64748b', bg: '#f1f5f9' }
}

export function simpleCounts(rows: SimpleRow[]): { up: number; new: number; down: number; gone: number } {
  const c = { up: 0, new: 0, down: 0, gone: 0 }
  const add = (k: ChangeKind): void => {
    if (k in c) c[k as keyof typeof c]++
  }
  for (const r of rows) {
    if (r.pair) r.pair.change.forEach((x) => add(x.kind))
    else add(r.change.kind)
  }
  return c
}

/** 엑셀 첫 시트 '한눈에 보기' — 화면의 쉬운 표와 같은 모양. */
function addSimpleSheet(wb: import('exceljs').Workbook, g: CoverageGrid, meta: { customerName: string; date?: string }): void {
  const ws = wb.addWorksheet('한눈에 보기', { views: [{ state: 'frozen', ySplit: 5 }], pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } })
  const rows = buildSimpleRows(g)
  const after = gridPremiumAfter(g)
  const diff = after - g.beforePremium
  const cnt = simpleCounts(rows)
  const thin = { style: 'thin' as const, color: { argb: ARGB('#cbd5e1') } }
  const border = { top: thin, left: thin, bottom: thin, right: thin }
  const fill = (hex: string): import('exceljs').Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: ARGB(hex) } })
  const put = (r: number, c: number, v: string, o: { bg?: string; color?: string; bold?: boolean; size?: number; align?: 'left' | 'right' | 'center' } = {}, c2?: number): void => {
    if (c2 && c2 > c) ws.mergeCells(r, c, r, c2)
    const cell = ws.getCell(r, c)
    cell.value = v
    if (o.bg) cell.fill = fill(o.bg)
    cell.font = { name: '맑은 고딕', size: o.size ?? 11, bold: o.bold, color: { argb: ARGB(o.color ?? '#0e1e3a') } }
    cell.alignment = { horizontal: o.align ?? 'left', vertical: 'middle', wrapText: true, indent: o.align === 'center' ? 0 : 1 }
    for (let k = c; k <= (c2 ?? c); k++) ws.getCell(r, k).border = border
  }
  put(1, 1, meta.customerName?.trim() ? `${meta.customerName.trim()} 고객님 보장분석` : '고객님 보장분석', { bold: true, size: 15 }, 5)
  ws.getRow(1).height = 28
  put(2, 1, `현재 월 보험료\n${g.beforePremium.toLocaleString('ko-KR')}원`, { bold: true, color: '#475569', size: 12 }, 2)
  put(2, 3, `변경 후 월 보험료\n${after.toLocaleString('ko-KR')}원`, { bold: true, color: '#065f46', bg: '#ecfdf5', size: 12 })
  put(2, 4, diff <= 0 ? `매달 절약\n${Math.abs(diff).toLocaleString('ko-KR')}원` : `매달 증가\n${diff.toLocaleString('ko-KR')}원`, { bold: true, color: '#ffffff', bg: diff <= 0 ? '#059669' : '#be123c', size: 12 })
  put(2, 5, `▲ 늘어남 ${cnt.up} · ✨ 신규 ${cnt.new}`, { bold: true, size: 10.5 })
  ws.getRow(2).height = 52
  ws.getRow(3).height = 8
  const H = (c: number, v: string, bg: string, c2?: number): void => put(4, c, v, { bg, color: '#ffffff', bold: true, align: 'center' }, c2)
  H(1, '보장', '#0e1e3a')
  H(2, '담보', '#0e1e3a')
  H(3, '현재', '#475569')
  H(4, '변경 후', '#047857')
  H(5, '변화', '#0e1e3a')
  ws.getRow(4).height = 22
  let r = 5
  const starts: [string, number][] = []
  for (const x of rows) {
    const gm = SIMPLE_GROUPS[x.group] ?? SIMPLE_GROUPS['기타']
    if (!starts.length || starts[starts.length - 1][0] !== x.group) starts.push([x.group, r])
    const ch = CHANGE_LABEL[x.change.kind]
    put(r, 1, `${gm.icon} ${gm.name}`, { bold: true, color: gm.color, bg: gm.bg, align: 'center' })
    put(r, 2, x.label, { bold: true, bg: gm.bg })
    if (x.pair) {
      const two = (v: [GridValue, GridValue]): string => `질병 ${isSet(v[0]) ? fmtWonWords(v[0]) : '없음'}  |  상해 ${isSet(v[1]) ? fmtWonWords(v[1]) : '없음'}`
      put(r, 3, two(x.pair.before), { bold: true, align: 'right', color: '#475569', bg: gm.bg, size: 10 })
      put(r, 4, two(x.pair.after), { bold: true, align: 'right', color: '#065f46', bg: '#f0fdf4', size: 10.5 })
      put(r, 5, x.pair.change.map((c, i) => (CHANGE_LABEL[c.kind].text ? `${i ? '상해' : '질병'} ${CHANGE_LABEL[c.kind].text.split(' ')[0]}` : '')).filter(Boolean).join('  '), { bold: true, align: 'center', size: 10 })
    } else {
      put(r, 3, isSet(x.before) ? fmtWonWords(x.before) : '없음', { bold: true, align: 'right', color: isSet(x.before) ? '#475569' : '#94a3b8', bg: gm.bg })
      put(r, 4, isSet(x.after) ? fmtWonWords(x.after) : x.change.kind === 'keep' ? '기존 유지' : '없음', { bold: true, align: 'right', color: isSet(x.after) || x.change.kind === 'keep' ? '#065f46' : '#be123c', bg: '#f0fdf4', size: 12 })
      put(r, 5, ch.text, { bold: true, color: ch.color, bg: ch.bg, align: 'center' })
    }
    ws.getRow(r).height = 21
    r++
  }
  starts.forEach(([, st], i) => {
    const end = (starts[i + 1]?.[1] ?? r) - 1
    if (end > st) ws.mergeCells(st, 1, end, 1)
  })
  put(r, 1, '월 보험료', { bold: true, color: '#ffffff', bg: '#0e1e3a', align: 'center' }, 2)
  put(r, 3, `${g.beforePremium.toLocaleString('ko-KR')}원`, { bold: true, color: '#ffffff', bg: '#0e1e3a', align: 'right' })
  put(r, 4, `${after.toLocaleString('ko-KR')}원`, { bold: true, color: '#6ee7b7', bg: '#0e1e3a', align: 'right' })
  put(r, 5, diff ? `${diff < 0 ? '−' : '+'}${Math.abs(diff).toLocaleString('ko-KR')}원` : '—', { bold: true, color: '#ffffff', bg: diff < 0 ? '#059669' : '#0e1e3a', align: 'center' })
  ws.getRow(r).height = 24
  ws.getColumn(1).width = 16
  ws.getColumn(2).width = 26
  ws.getColumn(3).width = 26
  ws.getColumn(4).width = 28
  ws.getColumn(5).width = 24
}
