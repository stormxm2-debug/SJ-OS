/**
 * 실손형 보장 지급내역(내보험다보여/Credit4U · 하이픈 in0017000052) ↔ 심평원 진료기록 날짜 대조 — 순수 함수.
 *
 * ★ 실손형 보장 지급내역만 대조한다. 수술비·진단비·일당 등 정액형은 이 응답에 없으므로
 *   '정액 별도 확인'으로 따로 표시한다(정액형이 지급되지 않았다는 뜻이 아니다).
 * ★ 날짜 창: 진료일(careDate)이 사고발생일(orgnAccdOccrDtm) 또는 지급일(pmntDt)과
 *   같은 날 = exact('실손 지급 확인'), ±1~3일 = near('근처 날짜 매칭 — 확인 필요'), 그 밖 = none('지급기록 없음 · 청구 확인 필요').
 *   근처 날짜 매칭은 지급 확정이 아니다 — 반드시 확인이 필요하다.
 * ★ 추정하지 않는다: 날짜·금액이 깨진 값은 버리고 null / '금액 확인 필요' / '진료일 확인 필요'로 명시한다.
 * ★ 고객 아이디·비밀번호는 이 모듈에 들어오지 않는다(지급내역만 받는다).
 */

export const CREDIT4U_NEAR_WINDOW_DAYS = 3

/** 화면 상단·안내용 — 실손형만 대조됨을 명시. */
export const CREDIT4U_ONLY_NOTICE = '실손형 보장 지급내역만 대조되며, 수술비·진단비·일당 등 정액형은 별도 확인이 필요합니다.'
/** 지급 확정 아님 안내 — 실손 지급 대조 결과 화면에 반드시 함께 보여 준다(2026-12-26 5팀 판정 2순위). */
export const CREDIT4U_PAYOUT_DISCLAIMER = '지급 여부는 보험사 심사 기준이며 매칭 결과는 지급 확정이 아닙니다.'
/** 대조·조회 실패 시 1줄 대체 행동 — 보험사 앱 직접 확인 전환 + 담당자 인계. 긴 수동 안내문 대신 이것만 보여 준다. */
export const CREDIT4U_MANUAL_FALLBACK = '보험사 앱에서 직접 지급내역을 확인하고, 확인 결과를 담당자에게 인계하세요.'

/**
 * 오류 배너 문구 안전 정리 — 아이디·비밀번호 같은 계정 정보가 섞여 오면 '***' 로 가리고,
 * 너무 길면 200자로 줄여 배너에 그대로 쏟지 않는다(민감 계정 정보 노출·장문 안내 방지).
 */
export function safeCredit4uErrorMessage(message: string, secrets?: (string | null | undefined)[]): string {
  let out = String(message ?? '')
  for (const s of secrets ?? []) {
    const v = String(s ?? '')
    if (v.length >= 2) out = out.split(v).join('***')
  }
  out = out.replace(/\s+/g, ' ').trim()
  return out.length > 200 ? `${out.slice(0, 200)}…` : out
}
/** 정액형(수술비·진단비·일당)은 이 대조에 포함되지 않는다. */
export const CREDIT4U_FIXED_BENEFIT_LABEL = '정액 별도 확인'
export const CREDIT4U_FIXED_BENEFIT_NOTE = '수술·입원 기록 — 수술비·진단비·입원일당 등 정액형은 별도 확인이 필요합니다.'

export const CREDIT4U_LABEL_PAID = '실손 지급 확인'
export const CREDIT4U_LABEL_NEAR = '근처 날짜 매칭 — 확인 필요'
export const CREDIT4U_LABEL_UNMATCHED = '지급기록 없음 · 청구 확인 필요'
export const CREDIT4U_LABEL_NOT_CHECKED = '미대조'
export const CREDIT4U_LABEL_UNDATED = '진료일 확인 필요 · 대조 불가'

export interface Credit4uPayoutDetail {
  rows: string
  pmntDt: string
  pmntClass: string
  pmntResnNm: string
  pmntJgmnRstNm: string
  pmntAmt: string
}

export interface Credit4uPayoutRecord {
  rows: string
  coNm: string
  goodsNm: string
  polNo: string
  orgnAccdOccrDtm: string
  pmntAmt: string
  dtlPmntList: Credit4uPayoutDetail[]
}

export type Credit4uPayoutStatus = 'paid' | 'unmatched' | 'not_checked'
export type Credit4uMatchKind = 'exact' | 'near' | 'none' | 'not_checked'

// ── 파싱 ─────────────────────────────────────────────────────────────────────

/** 'YYYYMMDD...'(시간 포함 가능) 에서 날짜 8자리만 안전하게 뽑는다. 없거나 이상하면 ''. */
export function parseYmd(v: unknown): string {
  if (v === null || v === undefined) return ''
  const digits = String(v).replace(/\D/g, '')
  if (digits.length < 8) return ''
  const y = Number(digits.slice(0, 4))
  const m = Number(digits.slice(4, 6))
  const d = Number(digits.slice(6, 8))
  if (!Number.isFinite(y) || y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return ''
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return ''
  return digits.slice(0, 8)
}

/** 금액 문자열('120,000원', '₩ 12,000', '1 200 000' 등)을 정수로. 비었거나 숫자가 없으면 null. */
export function parseAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null
  if (v === null || v === undefined) return null
  const raw = String(v).trim()
  if (!raw) return null
  const negative = /^-|\(.*\)$/.test(raw.replace(/\s/g, ''))
  const digits = raw.replace(/\D/g, '')
  if (!digits) return null
  const n = Number(digits)
  if (!Number.isFinite(n)) return null
  return negative ? -n : n
}

function ymdUtcMs(ymd: string): number | null {
  if (!/^\d{8}$/.test(ymd)) return null
  const y = Number(ymd.slice(0, 4))
  const m = Number(ymd.slice(4, 6))
  const d = Number(ymd.slice(6, 8))
  const ms = Date.UTC(y, m - 1, d)
  return Number.isFinite(ms) ? ms : null
}

/** 두 YYYYMMDD 사이의 일수(절댓값). 어느 한쪽이 잘못되면 null. */
export function daysBetweenYmd(a: string, b: string): number | null {
  const x = ymdUtcMs(parseYmd(a))
  const y = ymdUtcMs(parseYmd(b))
  if (x === null || y === null) return null
  return Math.round(Math.abs(x - y) / 86_400_000)
}

export function formatYmd(ymd: string): string {
  const d = parseYmd(ymd)
  return d ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : ''
}

const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`

// ── 대조 ─────────────────────────────────────────────────────────────────────

export interface Credit4uMatchVisitInput {
  key: string
  /** 진료일 YYYYMMDD (심평원 careDate) */
  date: string
  /** 수술·입원 등 정액형(수술비·진단비·일당)이 걸릴 수 있는 기록인지 */
  fixedBenefit?: boolean
}

export interface Credit4uMatchCardInput {
  id: string
  visits: Credit4uMatchVisitInput[]
}

export interface MatchedPayoutDetail {
  recordIndex: number
  insurerName: string
  productName: string
  policyNo: string
  /** 지급일 YYYYMMDD — 없으면 '' */
  paidDate: string
  /** 표시용 날짜(지급일, 없으면 사고발생일) */
  displayDate: string
  pmntClass: string
  reasonName: string
  judgmentResult: string
  amount: number | null
  amountRaw: string
  distanceDays: number
  matchedOn: 'accident' | 'payment'
}

export interface Credit4uVisitMatch {
  key: string
  date: string
  status: Credit4uPayoutStatus
  match: Credit4uMatchKind
  /** 대표 매칭 금액(같은 날 여러 건이면 합계). 금액을 못 읽었으면 null */
  amount: number | null
  paidDates: string[]
  count: number
  distanceDays: number | null
  judgment: string
  /** 상세 라벨 — '실손 지급 확인 · 120,000원 · 2026.11.12 지급 · 심사결과 정상' 등 */
  label: string
  details: MatchedPayoutDetail[]
}

export interface Credit4uCardMatch {
  cardId: string
  status: Credit4uPayoutStatus
  match: Credit4uMatchKind
  label: string
  paidAmount: number | null
  paidVisitCount: number
  nearVisitCount: number
  unmatchedVisitCount: number
  notCheckedVisitCount: number
  /** 수술·입원 기록이 있어 정액형(수술비·진단비·일당)을 따로 확인해야 하는 카드인지 */
  fixedBenefit: boolean
  fixedBenefitLabel: string
}

export interface Credit4uMatchSummary {
  totalVisits: number
  paidVisits: number
  nearVisits: number
  unmatchedVisits: number
  notCheckedVisits: number
  paidAmount: number | null
  entryCount: number
  detailCount: number
}

export interface Credit4uMatchResult {
  /** 대조를 한 적이 있는지(지급내역을 받았는지) */
  checked: boolean
  visits: Record<string, Credit4uVisitMatch>
  cards: Record<string, Credit4uCardMatch>
  summary: Credit4uMatchSummary
}

interface Candidate {
  recordIndex: number
  insurerName: string
  productName: string
  policyNo: string
  occurredDate: string
  pmntDt: string
  pmntClass: string
  prnName: string
  judgment: string
  amount: number | null
  amountRaw: string
  anchors: { date: string; on: 'accident' | 'payment' }[]
}

const asStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v).trim())

function toCandidates(records: Credit4uPayoutRecord[]): Candidate[] {
  const out: Candidate[] = []
  if (!Array.isArray(records)) return out
  records.forEach((rec, recordIndex) => {
    if (!rec || typeof rec !== 'object') return
    const occurred = parseYmd(rec.orgnAccdOccrDtm)
    const detailsRaw = Array.isArray(rec.dtlPmntList) ? rec.dtlPmntList : []
    if (detailsRaw.length === 0) {
      const anchors: Candidate['anchors'] = occurred ? [{ date: occurred, on: 'accident' }] : []
      out.push({
        recordIndex,
        insurerName: asStr(rec.coNm),
        productName: asStr(rec.goodsNm),
        policyNo: asStr(rec.polNo),
        occurredDate: occurred,
        pmntDt: '',
        pmntClass: '',
        prnName: '',
        judgment: '',
        amount: parseAmount(rec.pmntAmt),
        amountRaw: asStr(rec.pmntAmt),
        anchors
      })
      return
    }
    detailsRaw.forEach((d) => {
      if (!d || typeof d !== 'object') return
      const paid = parseYmd(d.pmntDt)
      const amountRaw = asStr(d.pmntAmt)
      const anchors: Candidate['anchors'] = []
      if (occurred) anchors.push({ date: occurred, on: 'accident' })
      if (paid) anchors.push({ date: paid, on: 'payment' })
      out.push({
        recordIndex,
        insurerName: asStr(rec.coNm),
        productName: asStr(rec.goodsNm),
        policyNo: asStr(rec.polNo),
        occurredDate: occurred,
        pmntDt: paid,
        pmntClass: asStr(d.pmntClass),
        prnName: asStr(d.pmntResnNm),
        judgment: asStr(d.pmntJgmnRstNm),
        amount: parseAmount(amountRaw || rec.pmntAmt),
        amountRaw: amountRaw || asStr(rec.pmntAmt),
        anchors
      })
    })
  })
  return out
}

/** 진료일 하나와 지급 후보 사이의 가장 가까운 날짜 차이(사고일·지급일 중 가까운 쪽). */
function nearestAnchor(c: Candidate, careDate: string): { distance: number; on: 'accident' | 'payment' } | null {
  let best: { distance: number; on: 'accident' | 'payment' } | null = null
  for (const a of c.anchors) {
    const d = daysBetweenYmd(careDate, a.date)
    if (d === null) continue
    if (!best || d < best.distance) best = { distance: d, on: a.on }
  }
  return best
}

function sumKnown(details: MatchedPayoutDetail[]): number | null {
  const vals = details.map((d) => d.amount).filter((v): v is number => typeof v === 'number')
  if (vals.length === 0) return null
  return vals.reduce((a, b) => a + b, 0)
}

function describeDetails(details: MatchedPayoutDetail[]): string {
  const amount = sumKnown(details)
  const parts: string[] = [amount !== null ? won(amount) : '금액 확인 필요']
  const dates = [...new Set(details.map((d) => d.displayDate).filter(Boolean))]
  if (dates.length) {
    const shown = dates.slice(0, 2).map(formatYmd).join(', ')
    const more = dates.length > 2 ? ` 외 ${dates.length - 2}일` : ''
    parts.push(`${shown}${more} ${details.every((d) => d.paidDate) ? '지급' : '사고일 기준'}`)
  }
  const judgments = [...new Set(details.map((d) => d.judgmentResult).filter(Boolean))]
  if (judgments.length) parts.push(`심사결과 ${judgments.slice(0, 2).join(' / ')}`)
  if (details.length > 1) parts.push(`${details.length}건`)
  return parts.join(' · ')
}

function emptyVisit(key: string, date: string, checked: boolean): Credit4uVisitMatch {
  if (!parseYmd(date)) {
    return {
      key,
      date,
      status: checked ? 'unmatched' : 'not_checked',
      match: 'none',
      amount: null,
      paidDates: [],
      count: 0,
      distanceDays: null,
      judgment: '',
      label: checked ? CREDIT4U_LABEL_UNDATED : CREDIT4U_LABEL_NOT_CHECKED,
      details: []
    }
  }
  return {
    key,
    date,
    status: 'not_checked',
    match: 'not_checked',
    amount: null,
    paidDates: [],
    count: 0,
    distanceDays: null,
    judgment: '',
    label: CREDIT4U_LABEL_NOT_CHECKED,
    details: []
  }
}

/**
 * 카드 목록의 방문(진료일)을 지급내역과 대조한다.
 * records === null 이면 '미대조', [] 이면 대조 완료(모든 방문 지급기록 없음).
 */
export function buildCredit4uPayoutMatch(
  cards: Credit4uMatchCardInput[],
  records: Credit4uPayoutRecord[] | null | undefined
): Credit4uMatchResult {
  const checked = Array.isArray(records)
  const candidates = checked ? toCandidates(records as Credit4uPayoutRecord[]) : []
  const visits: Record<string, Credit4uVisitMatch> = {}
  const cardMatches: Record<string, Credit4uCardMatch> = {}
  let total = 0
  let paidVisits = 0
  let nearVisits = 0
  let unmatchedVisits = 0
  let notCheckedVisits = 0
  const paidAmounts: number[] = []
  let anyPaidAmountUnknown = false

  for (const card of cards) {
    let cardPaidVisits = 0
    let cardNearVisits = 0
    let cardUnmatched = 0
    let cardNotChecked = 0
    const cardExactAmounts: number[] = []
    const cardNearAmounts: number[] = []
    let cardFixed = false

    for (const v of card.visits) {
      total += 1
      if (v.fixedBenefit) cardFixed = true
      let vm = emptyVisit(v.key, v.date, checked)
      if (!checked) {
        cardNotChecked += 1
        notCheckedVisits += 1
        visits[v.key] = vm
        continue
      }
      const careDate = parseYmd(v.date)
      if (!careDate) {
        cardUnmatched += 1
        unmatchedVisits += 1
        visits[v.key] = vm
        continue
      }
      const exact: MatchedPayoutDetail[] = []
      const near: MatchedPayoutDetail[] = []
      for (const c of candidates) {
        const hit = nearestAnchor(c, careDate)
        if (!hit || hit.distance > CREDIT4U_NEAR_WINDOW_DAYS) continue
        const detail: MatchedPayoutDetail = {
          recordIndex: c.recordIndex,
          insurerName: c.insurerName,
          productName: c.productName,
          policyNo: c.policyNo,
          paidDate: c.pmntDt,
          displayDate: c.pmntDt || c.occurredDate,
          pmntClass: c.pmntClass,
          reasonName: c.prnName,
          judgmentResult: c.judgment,
          amount: c.amount,
          amountRaw: c.amountRaw,
          distanceDays: hit.distance,
          matchedOn: hit.on
        }
        if (hit.distance === 0) exact.push(detail)
        else near.push(detail)
      }
      exact.sort((a, b) => a.recordIndex - b.recordIndex)
      near.sort((a, b) => a.distanceDays - b.distanceDays || a.recordIndex - b.recordIndex)

      if (exact.length > 0) {
        const amount = sumKnown(exact)
        vm = {
          key: v.key,
          date: careDate,
          status: 'paid',
          match: 'exact',
          amount,
          paidDates: [...new Set(exact.map((d) => d.paidDate).filter(Boolean))],
          count: exact.length,
          distanceDays: 0,
          judgment: [...new Set(exact.map((d) => d.judgmentResult).filter(Boolean))].join(' / '),
          label: `${CREDIT4U_LABEL_PAID} · ${describeDetails(exact)}`,
          details: exact
        }
        paidVisits += 1
        cardPaidVisits += 1
        if (amount !== null) {
          paidAmounts.push(amount)
          cardExactAmounts.push(amount)
        } else anyPaidAmountUnknown = true
      } else if (near.length > 0) {
        const amount = sumKnown(near)
        const minDist = near[0].distanceDays
        vm = {
          key: v.key,
          date: careDate,
          status: 'paid',
          match: 'near',
          amount,
          paidDates: [...new Set(near.map((d) => d.paidDate).filter(Boolean))],
          count: near.length,
          distanceDays: minDist,
          judgment: [...new Set(near.map((d) => d.judgmentResult).filter(Boolean))].join(' / '),
          label: `${CREDIT4U_LABEL_NEAR} · ${describeDetails(near)} · ${minDist}일 차이`,
          details: near
        }
        nearVisits += 1
        cardNearVisits += 1
        if (amount !== null) {
          paidAmounts.push(amount)
          cardNearAmounts.push(amount)
        }
      } else {
        vm = {
          key: v.key,
          date: careDate,
          status: 'unmatched',
          match: 'none',
          amount: null,
          paidDates: [],
          count: 0,
          distanceDays: null,
          judgment: '',
          label: CREDIT4U_LABEL_UNMATCHED,
          details: []
        }
        unmatchedVisits += 1
        cardUnmatched += 1
      }
      visits[v.key] = vm
    }

    let cm: Credit4uCardMatch
    if (!checked) {
      cm = {
        cardId: card.id,
        status: 'not_checked',
        match: 'not_checked',
        label: CREDIT4U_LABEL_NOT_CHECKED,
        paidAmount: null,
        paidVisitCount: 0,
        nearVisitCount: 0,
        unmatchedVisitCount: 0,
        notCheckedVisitCount: card.visits.length,
        fixedBenefit: cardFixed,
        fixedBenefitLabel: CREDIT4U_FIXED_BENEFIT_LABEL
      }
    } else if (cardPaidVisits > 0) {
      const amounts = [...cardExactAmounts, ...cardNearAmounts]
      const amount = amounts.length ? amounts.reduce((a, b) => a + b, 0) : null
      cm = {
        cardId: card.id,
        status: 'paid',
        match: 'exact',
        label: `${CREDIT4U_LABEL_PAID}${amount !== null ? ` · ${won(amount)}` : ''}`,
        paidAmount: amount,
        paidVisitCount: cardPaidVisits,
        nearVisitCount: cardNearVisits,
        unmatchedVisitCount: cardUnmatched,
        notCheckedVisitCount: 0,
        fixedBenefit: cardFixed,
        fixedBenefitLabel: CREDIT4U_FIXED_BENEFIT_LABEL
      }
    } else if (cardNearVisits > 0) {
      const amount = cardNearAmounts.length ? cardNearAmounts.reduce((a, b) => a + b, 0) : null
      cm = {
        cardId: card.id,
        status: 'paid',
        match: 'near',
        label: `${CREDIT4U_LABEL_NEAR}${amount !== null ? ` · ${won(amount)}` : ''}`,
        paidAmount: amount,
        paidVisitCount: 0,
        nearVisitCount: cardNearVisits,
        unmatchedVisitCount: cardUnmatched,
        notCheckedVisitCount: 0,
        fixedBenefit: cardFixed,
        fixedBenefitLabel: CREDIT4U_FIXED_BENEFIT_LABEL
      }
    } else {
      cm = {
        cardId: card.id,
        status: 'unmatched',
        match: 'none',
        label: CREDIT4U_LABEL_UNMATCHED,
        paidAmount: null,
        paidVisitCount: 0,
        nearVisitCount: 0,
        unmatchedVisitCount: cardUnmatched,
        notCheckedVisitCount: 0,
        fixedBenefit: cardFixed,
        fixedBenefitLabel: CREDIT4U_FIXED_BENEFIT_LABEL
      }
    }
    cardMatches[card.id] = cm
  }

  const paidAmount = paidAmounts.length === 0 ? null : paidAmounts.reduce((a, b) => a + b, 0)
  return {
    checked,
    visits,
    cards: cardMatches,
    summary: {
      totalVisits: total,
      paidVisits,
      nearVisits,
      unmatchedVisits,
      notCheckedVisits,
      paidAmount,
      entryCount: checked ? (records as Credit4uPayoutRecord[]).length : 0,
      detailCount: checked ? candidates.length : 0
    }
  }
}

/** 카드 대조 요약 한 줄(히어로 상태 표시용). */
export function describeCredit4uSummary(result: Credit4uMatchResult): string {
  if (!result.checked) return CREDIT4U_LABEL_NOT_CHECKED
  const s = result.summary
  const paid = s.paidVisits
  const parts = [`지급 확인 ${paid}건`]
  if (s.nearVisits > 0) parts.push(`근처 날짜 매칭 ${s.nearVisits}건`)
  parts.push(`지급기록 없음 ${s.unmatchedVisits}건`)
  return parts.join(' · ')
}
