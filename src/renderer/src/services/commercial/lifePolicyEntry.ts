/**
 * 생명보험 가입내역 직접 등록 — 순수 계산.
 * 생명보험사는 증권 PDF를 내려받을 수 없어, KB 보장분석표(가입시기)나 손으로 넣은
 * 보험사·상품·가입일만으로 면책 알람을 건다. 증권이 없으니 면책기간은 '표준 기준'이고,
 * 직원이 줄마다 확인하고 고른 것만 등록한다.
 */

export interface AlarmItem {
  coverage: string
  waitingDays: number
  waitingRule: string
}

export interface LifeRow {
  id: string
  /** 등록할지 (KB 표에는 손해보험도 섞여 있어 기본은 생명보험만 켠다) */
  on: boolean
  insurer: string
  productName: string
  /** 가입일 YYYY-MM-DD (비어 있으면 등록 불가) */
  startDate: string
  /** 원본에 '연·월'만 있어 날짜를 말일로 채웠다 — 직원이 확인해야 한다 */
  dayGuessed?: boolean
  items: AlarmItem[]
}

/** 고를 수 있는 표준 알람 — 증권 없이 거는 것이라 보수적으로 흔한 것만 둔다 */
export const ALARM_PRESETS: AlarmItem[] = [
  { coverage: '암 진단 면책', waitingDays: 90, waitingRule: '가입 후 90일 지나야 암 진단 보장 (표준 기준)' },
  { coverage: '감액종료(100% 지급) 1년', waitingDays: 365, waitingRule: '가입 1년 미만 50% 지급 → 이후 100% (표준 기준)' },
  { coverage: '감액종료(100% 지급) 2년', waitingDays: 730, waitingRule: '가입 2년 미만 감액 지급 → 이후 100% (표준 기준)' }
]

const LIFE_RE = /생명|라이프|life|교보|한화생|삼성생|신한라|흥국생|동양생|미래에셋생|메트라이프|푸본|처브라이프|AIA|ABL|DGB생|KDB생|IBK연금|하나생|농협생|NH농협생|KB라이프|BNP|우체국/i
const NONLIFE_RE = /화재|손해|손보|해상|다이렉트|캐롯|하나손|MG손|AXA|AIG|에이스|라이나손/i

/** 생명보험사인지 (이름으로 판단. 손해보험 표시가 있으면 아님) */
export function isLifeInsurer(insurer: string): boolean {
  const s = insurer.replace(/\s/g, '')
  if (!s) return false
  if (NONLIFE_RE.test(s) && !/생명|라이프/i.test(s)) return false
  return LIFE_RE.test(s)
}

/** 상품 이름으로 처음 켜 둘 알람 — 암·건강·진단 계열만 '암 진단 면책 90일'을 켠다. 나머지는 직원이 고른다. */
export function defaultItemsFor(productName: string): AlarmItem[] {
  return /암|건강|진단|CI|GI|종합|질병|치료/i.test(productName) ? [ALARM_PRESETS[0]] : []
}

/** 'YYYY-MM-DD' 로 정리. 연·월만 있으면 그 달 말일로 채우고 guessed=true (알람이 이르게 울리지 않게). */
export function normalizeStart(v: unknown): { date: string; guessed: boolean } {
  const s = String(v ?? '').trim()
  const full = s.match(/(\d{4})[.\-/년\s]*(\d{1,2})[.\-/월\s]*(\d{1,2})/)
  if (full) {
    const d = new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]))
    if (!Number.isNaN(d.getTime()) && d.getMonth() === Number(full[2]) - 1) return { date: fmt(d), guessed: false }
  }
  const ym = s.match(/(\d{4})[.\-/년\s]*(\d{1,2})/)
  if (ym && Number(ym[2]) >= 1 && Number(ym[2]) <= 12) return { date: fmt(new Date(Number(ym[1]), Number(ym[2]), 0)), guessed: true }
  return { date: '', guessed: false }
}

const fmt = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** 가입일 + 일수 → 종료일 */
export function endDate(startDate: string, days: number): string {
  const d = new Date(`${startDate}T00:00:00`)
  d.setDate(d.getDate() + days)
  return fmt(d)
}

export interface RegisterCall {
  insurer: string
  startDate: string
  productName: string | null
  items: AlarmItem[]
}

/**
 * 등록할 묶음을 만든다.
 * - 이미 종료일이 지난 알람은 뺀다(울릴 일이 없다) → skipped 로 센다.
 * - 서버는 '같은 고객·보험사·가입일'을 한 묶음으로 바꿔 넣으므로, 같은 보험사·같은 날 계약이
 *   여러 건이면 한 번에 보내고 담보 이름 앞에 상품명을 붙여 서로 지워지지 않게 한다.
 */
export function buildRegisterCalls(rows: LifeRow[], today: string): { calls: RegisterCall[]; skipped: number; problems: string[] } {
  const problems: string[] = []
  let skipped = 0
  const groups = new Map<string, { insurer: string; startDate: string; rows: { product: string; items: AlarmItem[] }[] }>()
  for (const r of rows) {
    if (!r.on) continue
    const insurer = r.insurer.trim()
    const label = [insurer || '보험사 미입력', r.productName.trim()].filter(Boolean).join(' ')
    if (!insurer) {
      problems.push(`${label}: 보험사를 넣어 주세요.`)
      continue
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.startDate)) {
      problems.push(`${label}: 가입일을 넣어 주세요.`)
      continue
    }
    if (r.items.length === 0) {
      problems.push(`${label}: 알람을 하나 이상 골라 주세요. (알람이 필요 없으면 이 줄의 체크를 끄세요)`)
      continue
    }
    const live = r.items.filter((it) => endDate(r.startDate, it.waitingDays) > today)
    skipped += r.items.length - live.length
    if (live.length === 0) continue
    const key = `${insurer}|${r.startDate}`
    const g = groups.get(key) ?? { insurer, startDate: r.startDate, rows: [] }
    g.rows.push({ product: r.productName.trim(), items: live })
    groups.set(key, g)
  }
  const calls: RegisterCall[] = [...groups.values()].map((g) => {
    if (g.rows.length === 1) return { insurer: g.insurer, startDate: g.startDate, productName: g.rows[0].product || null, items: g.rows[0].items }
    return {
      insurer: g.insurer,
      startDate: g.startDate,
      productName: g.rows.map((x) => x.product).filter(Boolean).join(' / ').slice(0, 120) || null,
      items: g.rows.flatMap((x) => x.items.map((it) => ({ ...it, coverage: x.product ? `${x.product} · ${it.coverage}` : it.coverage })))
    }
  })
  return { calls, skipped, problems }
}
