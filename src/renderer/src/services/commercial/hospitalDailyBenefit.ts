/**
 * 입원비(입원일당) 병원별 계산 — "어떤 병원에 입원하면 하루 얼마 받는지".
 *
 * 입원일당 담보는 한꺼번에 더하면 의미가 없다(상급종합병원 1인실 일당과 요양병원 간병인
 * 일당은 동시에 받을 수 없음). 담보명에서 적용 병원·원인(질병/상해)·종류(기본/1인실/
 * 2~3인실/간병인/간호간병통합)·기간(181일 이후)을 읽어 병원 종류별로 나눠 합산한다.
 *
 * 순수 함수(네트워크·DOM 없음) — test/hospitalDailyBenefit.test.mjs 로 검증.
 */

export const HOSPITAL_TYPES = ['일반 병·의원', '종합병원', '상급종합병원', '요양병원', '한방병원'] as const
export type HospitalType = (typeof HOSPITAL_TYPES)[number]
export type DailyCause = '질병' | '상해'
export type DailyKind = 'base' | 'room1' | 'room23' | 'caregiver' | 'integrated' | 'icu'

export interface DailyItemInput {
  label: string
  amountManwon: number | null
  amountText?: string
}

export interface ParsedDaily {
  label: string
  /** 하루 금액(만원). */
  amount: number
  causes: DailyCause[]
  kind: DailyKind
  hospitals: HospitalType[]
  /** 181일 이후에만 지급되는 담보. */
  late: boolean
  /** 1일부터 181일 이후까지 이어서 지급되는 담보(예: 1일이상365일한도) — 두 구간 모두에 넣는다. */
  beyond180: boolean
}

type Internal = HospitalType | '정신병원'
const ALL: Internal[] = [...HOSPITAL_TYPES, '정신병원']

const norm = (s: string): string => s.replace(/\s+/g, '')

/** 간호·간병통합서비스(통합간호간병) 이름 — '간호간병'·'간호·간병'·'통합간호' 표기를 모두 인식 (coverageCanon 과 같은 기준). */
const NURSING_RE = /간호[\s·.ㆍ\-,]*간병|통합간호|통합서비스/

/** 일당(하루 단위) 담보인지 — 입원 위로금 같은 일시금은 제외. */
export function isDailyItem(it: DailyItemInput): boolean {
  if (it.amountManwon == null || it.amountManwon <= 0) return false
  const l = norm(it.label)
  // 자동차·교통사고로 입원했을 때만 나오는 일당은 일반 상해 입원 금액에 넣으면 부풀려진다 → 표에서 제외
  if (/자동차사고|교통사고|교통상해|자동차부상/.test(l)) return false
  // 간병인 담보는 '간병인사용 ○○입원일당'만 하루 금액으로 본다.
  // '간병인비용지원'(일시금 100만원 등)·'간병인지원'은 일당이 아니므로 표에 넣지 않는다.
  // (간호·간병통합서비스는 별도 종류라 여기서 거르지 않는다)
  const careLabel = /간병/.test(l) && !NURSING_RE.test(l)
  if (careLabel) return /간병인사용/.test(l) && (/일당|입원비/.test(l) || /\/일|1일당|일당/.test(it.amountText ?? ''))
  if (/일당/.test(l) || /\/일|1일당|일당/.test(it.amountText ?? '')) return true
  // 생명보험사 표기("입원특약"·"입원급여금"·"간병인사용입원" 등)는 '일당' 글자가 없다.
  // 일시금(위로금·진단·수술 등)이 아니고 하루 금액으로 볼 만한 크기(100만원 이하)면 일당으로 본다.
  if (/입원|간호/.test(l) && !/위로금|진단|수술|일시금|치료비|지원금/.test(l) && it.amountManwon <= 100) return true
  return false
}

/** 입원비 카테고리인데 하루 금액으로 해석하지 못한 담보(표에 못 넣은 것). */
export function unparsedDailyItems(items: DailyItemInput[]): DailyItemInput[] {
  return items.filter((it) => !isDailyItem(it))
}

/** 담보명 하나를 병원·원인·종류로 해석. 일당이 아니면 null. */
export function parseDailyItem(it: DailyItemInput): ParsedDaily | null {
  if (!isDailyItem(it)) return null
  let l = norm(it.label)

  // 기간 — "181일이상" 은 장기 입원 이후 구간
  const late = /18[01]일(이상|이후|초과|부터)/.test(l)
  const limit = l.match(/(\d{3,4})일한도/)
  const beyond180 = !late && !!limit && Number(limit[1]) > 180

  // 제외 병원: "(요양/정신/한방병원제외" · "요양병원제외" · "요양,정신및한방병원제외"
  const excluded = new Set<Internal>()
  l = l.replace(/((?:요양|정신|한방|병원|및|[\/,·])+)제외/g, (_m, seg: string) => {
    if (/요양/.test(seg)) excluded.add('요양병원')
    if (/한방/.test(seg)) excluded.add('한방병원')
    if (/정신/.test(seg)) excluded.add('정신병원')
    return ''
  })

  // 적용 병원 (제외 구문을 지운 뒤 남은 병원 표기)
  let hospitals: Internal[]
  if (/상급종합/.test(l)) hospitals = ['상급종합병원']
  else if (/종합병원/.test(l)) hospitals = ['종합병원', '상급종합병원'] // 상급종합병원도 종합병원에 포함
  else if (/요양병원/.test(l)) hospitals = ['요양병원']
  else if (/한방병원|한방/.test(l)) hospitals = ['한방병원']
  else if (/정신병원/.test(l)) hospitals = ['정신병원']
  else hospitals = ALL
  hospitals = hospitals.filter((h) => !excluded.has(h))

  // 원인
  const hasInjury = /상해/.test(l)
  const hasDisease = /질병/.test(l)
  const causes: DailyCause[] = hasInjury && !hasDisease ? ['상해'] : hasDisease && !hasInjury ? ['질병'] : ['질병', '상해']

  // 종류
  let kind: DailyKind
  if (NURSING_RE.test(l)) kind = 'integrated'
  else if (/간병인/.test(l)) kind = 'caregiver'
  else if (/중환자실/.test(l)) kind = 'icu'
  else if (/1인실/.test(l)) kind = 'room1'
  else if (/2[,\-~·]?3인실|2인실|3인실/.test(l)) kind = 'room23'
  else if (/상급병실/.test(l)) kind = 'room1'
  else kind = 'base'

  return {
    label: it.label,
    amount: it.amountManwon as number,
    causes,
    kind,
    hospitals: hospitals.filter((h): h is HospitalType => h !== '정신병원'),
    late,
    beyond180
  }
}

export interface DailyCell {
  /** 기본 입원일당 (병실·간병과 무관하게 받는 금액). */
  base: number
  room1: number
  room23: number
  caregiver: number
  integrated: number
  icu: number
  /** 181일 이후 구간 합계(간병인/통합 중 큰 쪽 기준). */
  /** 181일 이후 구간의 간병인사용 일당 / 간호간병통합 일당 (각각). */
  lateCaregiver: number
  lateIntegrated: number
  late: number
  /** 기본 + (1인실·2~3인실 중 큰 쪽) + (간병인·간호간병통합 중 큰 쪽). */
  max: number
  items: ParsedDaily[]
}

export type DailyTable = Record<DailyCause, Record<HospitalType, DailyCell>>

const emptyCell = (): DailyCell => ({ base: 0, room1: 0, room23: 0, caregiver: 0, integrated: 0, icu: 0, late: 0, lateCaregiver: 0, lateIntegrated: 0, max: 0, items: [] })

/** 입원일당 담보 목록 → 원인(질병/상해) × 병원 종류별 하루 금액표. */
export function buildDailyTable(items: DailyItemInput[]): DailyTable {
  const table = { 질병: {}, 상해: {} } as DailyTable
  for (const cause of ['질병', '상해'] as DailyCause[]) for (const h of HOSPITAL_TYPES) table[cause][h] = emptyCell()

  const lateSplit = { 질병: {}, 상해: {} } as Record<DailyCause, Record<string, { caregiver: number; integrated: number; other: number }>>

  for (const raw of items) {
    const p = parseDailyItem(raw)
    if (!p) continue
    for (const cause of p.causes) {
      for (const h of p.hospitals) {
        const cell = table[cause][h]
        cell.items.push(p)
        if (p.late) {
          const ls = (lateSplit[cause][h] ??= { caregiver: 0, integrated: 0, other: 0 })
          if (p.kind === 'caregiver') ls.caregiver += p.amount
          else if (p.kind === 'integrated') ls.integrated += p.amount
          else ls.other += p.amount
          continue
        }
        cell[p.kind] += p.amount
        // 365일 한도처럼 181일 이후까지 이어지는 담보는 '181일 이후' 구간에도 넣는다
        if (p.beyond180) {
          const ls = (lateSplit[cause][h] ??= { caregiver: 0, integrated: 0, other: 0 })
          if (p.kind === 'caregiver') ls.caregiver += p.amount
          else if (p.kind === 'integrated') ls.integrated += p.amount
          else if (p.kind === 'base') ls.other += p.amount
        }
      }
    }
  }
  for (const cause of ['질병', '상해'] as DailyCause[]) {
    for (const h of HOSPITAL_TYPES) {
      const cell = table[cause][h]
      const ls = lateSplit[cause][h]
      cell.late = ls ? ls.other + Math.max(ls.caregiver, ls.integrated) : 0
      cell.lateCaregiver = ls?.caregiver ?? 0
      cell.lateIntegrated = ls?.integrated ?? 0
      cell.max = cell.base + Math.max(cell.room1, cell.room23) + Math.max(cell.caregiver, cell.integrated)
    }
  }
  return table
}

/** 표에 보여줄 값이 하나라도 있는지. */
export function hasDailyData(t: DailyTable): boolean {
  return (['질병', '상해'] as DailyCause[]).some((c) => HOSPITAL_TYPES.some((h) => t[c][h].items.length > 0))
}

/** 여러 회사안을 함께 가입했을 때의 합계표 (칸별 금액을 더한다). */
export function sumDailyTables(tables: DailyTable[]): DailyTable {
  const out = { 질병: {}, 상해: {} } as DailyTable
  for (const cause of ['질병', '상해'] as DailyCause[]) {
    for (const h of HOSPITAL_TYPES) {
      const cell = emptyCell()
      for (const t of tables) {
        const c = t[cause][h]
        cell.base += c.base
        cell.room1 += c.room1
        cell.room23 += c.room23
        cell.caregiver += c.caregiver
        cell.integrated += c.integrated
        cell.icu += c.icu
        cell.late += c.late
        cell.lateCaregiver += c.lateCaregiver
        cell.lateIntegrated += c.lateIntegrated
        cell.items.push(...c.items)
      }
      cell.max = cell.base + Math.max(cell.room1, cell.room23) + Math.max(cell.caregiver, cell.integrated)
      out[cause][h] = cell
    }
  }
  return out
}

// ── 간병인만 따로 보는 표 ───────────────────────────────────────────────────
export interface CareRow {
  key: string
  label: string
  /** 묶음: 'caregiver'(간병인 사용 일당) | 'integrated'(간호·간병통합서비스 일당) */
  cause: string
  order: number
  /** 열(이전·회사별)별 하루 금액(만원). 없으면 0. */
  values: number[]
}

const SHORT_HOSPITAL: Record<HospitalType, string> = { '일반 병·의원': '일반', 종합병원: '종합', 상급종합병원: '상급종합', 요양병원: '요양', 한방병원: '한방' }

/**
 * 간병인사용 일당·간호간병통합 일당만 뽑아 병원별 줄로 만든다.
 * 181일 이후에만 나오는 담보는 무시한다(대표 요청) — includeLate 를 켜면 기간별 줄도 만든다.
 * 금액이 모든 열에서 똑같은 병원들은 한 줄로 합쳐 보여 준다(예: '일반·종합·상급종합').
 */
export function buildCareRows(tables: DailyTable[], cause: DailyCause, includeLate = false): CareRow[] {
  const rows: CareRow[] = []
  const kinds: { key: 'caregiver' | 'integrated'; early: (c: DailyCell) => number; late: (c: DailyCell) => number; order: number }[] = [
    { key: 'caregiver', early: (c) => c.caregiver, late: (c) => c.lateCaregiver, order: 100 },
    { key: 'integrated', early: (c) => c.integrated, late: (c) => c.lateIntegrated, order: 200 }
  ]
  for (const k of kinds) {
    // 병원별 [1~180일 값들, 181일 이후 값들]
    const per = HOSPITAL_TYPES.map((h) => ({ h, early: tables.map((t) => k.early(t[cause][h])), late: tables.map((t) => (includeLate ? k.late(t[cause][h]) : 0)) }))
    const anyLate = per.some((x) => x.late.some((n) => n > 0))
    // 값이 완전히 같은 병원끼리 묶는다 (처음 나온 순서 유지)
    const groups: { hs: HospitalType[]; early: number[]; late: number[] }[] = []
    for (const x of per) {
      const g = groups.find((y) => JSON.stringify([y.early, y.late]) === JSON.stringify([x.early, x.late]))
      if (g) g.hs.push(x.h)
      else groups.push({ hs: [x.h], early: x.early, late: x.late })
    }
    groups.forEach((g, gi) => {
      const name = g.hs.length === HOSPITAL_TYPES.length ? '모든 병원' : g.hs.length === 1 ? g.hs[0] : g.hs.map((h) => SHORT_HOSPITAL[h]).join('·') + ' 병원'
      if (g.early.some((n) => n > 0)) rows.push({ key: `${k.key}|${g.hs.join(',')}|early`, label: anyLate ? `${name} · 1~180일` : name, cause: k.key, order: k.order + gi * 2, values: g.early })
      if (g.late.some((n) => n > 0)) rows.push({ key: `${k.key}|${g.hs.join(',')}|late`, label: `${name} · 181일 이후`, cause: k.key, order: k.order + gi * 2 + 1, values: g.late })
    })
  }
  return rows.sort((a, b) => a.order - b.order)
}
