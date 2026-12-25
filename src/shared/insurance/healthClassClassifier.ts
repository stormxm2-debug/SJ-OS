/**
 * 건강체 vs 간편(3.x.5) 자동 분류기 — AI 설계매니저 PR 1, 2026-12-25 고도화.
 *
 * ★ 결정론 순수 함수만 쓴다(AI 없음). 같은 입력이면 항상 같은 결과.
 * ★ 입력:
 *   - 고지의무 정리 리포트(`buildDisclosureReport` 결과 — 심평원·하이픈 진료내역 분류)
 *   - 체크박스 간편 입력(최근 3개월·1년·3년·5년·중대질환·만성질환·진단 진행)
 *   - 고객 병력 자유 텍스트(만성질환 키워드 보조 판별)
 * ★ 결과: ① 추천 등급 ② 판정 근거 ③ 설계 주의 안내 + PR 2(오마이매니저 자동 조회)
 *   워커에 넘길 정규화 JSON + FC가 고객에게 그대로 읽어 줄 수 있는 쉬운 요약 문구.
 *
 * ── 3.N.5 읽는 법 (2026-12-25 기준 금감원·보험사 안내 기준) ─────────────────
 *   첫째 3 : 최근 3개월 이내 의사 소견(입원·수술·추가검사 필요 소견, 질병 확정진단·의심소견)
 *   가운데 N: 최근 N년 이내 질병·상해로 인한 입원 또는 수술(제왕절개 포함)
 *   마지막 5: 최근 5년 이내 중대질환(암·협심증·심근경색·뇌졸중·심판막·간경화 등) 진단·입원·수술
 *   세 문항에 모두 "아니오"여야 그 유형으로 심사를 통과한다.
 *   → 그래서 통과 가능한 유형 중 **가운데 숫자가 가장 큰 유형**(문턱이 가장 높고 보험료가 가장 낮은 유형)을 권장한다.
 *     · 마지막 입원·수술이 1년 이내  → 3.1.5 이상은 '최근 1년 이내 입원·수술' 문항에 걸림 → 입원·수술 문항이 없는 3.0.5
 *     · 1년 초과 ~ 2년 이내 → 3.1.5 · 2년 초과 ~ 3년 이내 → 3.2.5
 *     · 3년 초과 ~ 5년 이내 → 3.3.5 · 5년 초과 ~ 10년 이내 → 3.5.5 · 10년 초과(또는 없음) → 3.10.5
 *   기간은 청약일의 N개월(년) 전일부터 청약일까지 **양 끝 포함**이다(금감원 표준사업방법서).
 *   그래서 정확히 1년 전 입원은 3.1.5 범위 안 → 3.0.5, 하루 더 지난(1년 전일의 전날) 입원은 3.1.5 범위 밖 → 3.1.5.
 *
 * ★ 결과는 참고용이다. 실제 인수 여부는 보험사별 지침·질병코드·청약 시점에 따라 달라진다.
 */

import { normalizeDesignPlans } from './designPlans'

export const UW_CLASS_CAUTION =
  '실제 인수 여부는 보험사별 지침·질병코드에 따라 달라질 수 있어 최종 청약 전 확인 필요'

export type UwGrade = 'standard' | 'mild' | 'simplified' | 'referral' | 'insufficient'
export type SimplifiedCode = '3.10.5' | '3.5.5' | '3.3.5' | '3.2.5' | '3.1.5' | '3.0.5'
export type UwRecommendedPlan = 'standard' | SimplifiedCode | 'referral' | 'unknown'

export const UW_GRADE_LABEL: Record<UwGrade, string> = {
  standard: '건강체(표준체)',
  mild: '초경증·장기 간편',
  simplified: '간편심사(간편)',
  referral: '사전심사·확인 필요',
  insufficient: '판정 보류'
}

export const UW_PLAN_LABEL: Record<UwRecommendedPlan, string> = {
  standard: '건강체(표준체) · 표준심사',
  '3.10.5': '간편 3.10.5 (3개월 / 10년 / 5년)',
  '3.5.5': '간편 3.5.5 (3개월 / 5년 / 5년)',
  '3.3.5': '간편 3.3.5 (3개월 / 3년 / 5년)',
  '3.2.5': '간편 3.2.5 (3개월 / 2년 / 5년)',
  '3.1.5': '간편 3.1.5 (3개월 / 1년 / 5년)',
  '3.0.5': '간편 3.0.5 (3개월 / 입원·수술 문항 없음 / 5년)',
  referral: '사전심사 · 확인 필요',
  unknown: '판정 보류 — 입력 필요'
}

/** 간편 3.N.5 유형의 가운데 숫자(입원·수술 고지 기간, 년). 0 = 3.0.5(입원·수술 문항 없음). */
export const UW_SIMPLIFIED_LOOKBACK_YEARS: Record<SimplifiedCode, number> = {
  '3.10.5': 10,
  '3.5.5': 5,
  '3.3.5': 3,
  '3.2.5': 2,
  '3.1.5': 1,
  '3.0.5': 0
}

/** 통과 가능한 유형을 고를 때 검토 순서 — 가운데 숫자가 큰 순(문턱 높음 → 보험료 낮음). */
export const UW_SIMPLIFIED_ORDER: readonly SimplifiedCode[] = [
  '3.10.5',
  '3.5.5',
  '3.3.5',
  '3.2.5',
  '3.1.5',
  '3.0.5'
]

/** 고지의무 정리 리포트와 구조가 같으면 그대로 받는다(최소 필드만 요구). */
export interface UwDisclosureHitLike {
  /** 고지의무 정리 report의 hit key — 예: 'q5y-adm:…', 'q5y-op:…', 'q5y-visit:…', 'q5y-med:…' */
  key?: string
  date?: string
  reason?: string
  disease?: string
  status?: string
}
export interface UwDisclosureQuestionLike {
  id?: string
  title?: string
  status?: string
  hits?: UwDisclosureHitLike[]
}
export interface UwDisclosureReportLike {
  questions?: UwDisclosureQuestionLike[]
  undatedCount?: number
  totalRecords?: number
}

/** 체크박스 간편 입력 — 전부 선택(해당하는 것만 true). */
export interface UwChecklist {
  /** 최근 3개월 이내 입원·수술·추가검사 또는 치료·투약 */
  recent3mTreatment?: boolean
  /** 최근 1년 이내 추가검사(재검사) */
  additionalTest1y?: boolean
  /** 최근 1년 이내 입원·수술 */
  hospitalization1y?: boolean
  /** 최근 3년 이내 입원·수술·계속 7일 이상 치료·계속 30일 이상 투약 */
  hospitalization3y?: boolean
  /** 최근 5년 이내 입원·수술·계속 7일 이상 치료·계속 30일 이상 투약 */
  history5y?: boolean
  /** 최근 5년 이내 중대질환(암·고혈압·당뇨·뇌졸중·심근경색 등) */
  major5y?: boolean
  /** 만성질환 관리 중 (고혈압·당뇨 약 복용 등) */
  chronicDisease?: boolean
  /** 중대질환 의심 소견·진단 진행 중(미확정) */
  pendingDiagnosis?: boolean
}

export const UW_CHECKLIST_ITEMS: { key: keyof UwChecklist; label: string; hint: string }[] = [
  { key: 'recent3mTreatment', label: '3개월 내 입원·수술·추가검사·치료', hint: '최근 3개월 이내 입원·수술·추가검사 또는 치료·투약' },
  { key: 'additionalTest1y', label: '1년 내 추가검사(재검사)', hint: '최근 1년 이내 추가검사(재검사)' },
  { key: 'hospitalization1y', label: '1년 내 입원·수술', hint: '최근 1년 이내 입원·수술 — 이 경우 3.1.5 이상은 통과 불가, 3.0.5 대상' },
  { key: 'hospitalization3y', label: '3년 내 입원·수술·7일치료', hint: '최근 3년 이내 입원·수술·계속 7일 이상 치료·30일 이상 투약(1년 내 이력이 아니면 생략)' },
  { key: 'history5y', label: '5년 내 입원·수술·7일치료', hint: '최근 5년 이내 입원·수술·계속 7일 이상 치료·30일 이상 투약(3년 내 이력이 아니면 생략)' },
  { key: 'major5y', label: '5년 내 중대질환', hint: '최근 5년 이내 암·고혈압·당뇨·뇌졸중·심근경색 등' },
  { key: 'chronicDisease', label: '만성질환 관리 중', hint: '고혈압·당뇨 등 장기 복약·관리 중' },
  { key: 'pendingDiagnosis', label: '중대질환 의심·진단 진행 중', hint: '의심 소견·조직검사 등 진단이 확정되지 않은 상태' }
]

const CHECKLIST_KEYS = UW_CHECKLIST_ITEMS.map((i) => i.key)

const CHRONIC_RE =
  /고혈압|당뇨|고지혈증|이상지질|갑상선|천식|COPD|만성\s*(?:기관지염|신부전|간질환|위염|두통|관절염|신장병)|관절염|심부전|부정맥|협심증|뇌졸중|투석|B형\s*간염|C형\s*간염|우울증|공황|인슐린|약\s*복용\s*중|투약\s*중|복약\s*중/i

const PENDING_RE = /의심\s*소견|진단\s*(?:전|중|미확정)|검사\s*중|조직\s*검사|미확정/i

/** 간편 3.x.5의 '5년 이내 중대질환' 문항에 보통 들어가지 않는 표준 고지 질병(일부 추가고지형 상품은 별도 문항). */
const STANDARD_ONLY_MAJOR_RE = /고혈압|당뇨/

export interface UwClassFlags {
  /** 최근 3개월 고지 대상(진찰·검사·치료·입원·수술·투약) */
  recent3m: boolean
  /** 최근 1년 추가검사(재검사) */
  test1y: boolean
  /** 최근 5년 입원·수술·7일 이상 치료·30일 이상 투약 */
  history5y: boolean
  /** 최근 5년 중대질환(표준 10대 질병 포함) */
  major5y: boolean
  /** 간편 3.x.5의 5년 중대질환 문항에 해당(암·뇌심장·간경화 등) — 있으면 간편 통과 불가 */
  simplifiedMajor5y: boolean
  chronicDisease: boolean
  pendingDiagnosis: boolean
  undatedCount: number
}

export interface UwClassSource {
  totalRecords: number
  undatedCount: number
  usedDisclosure: boolean
  usedChecklist: boolean
  usedMedicalText: boolean
}

export interface UwClassResult {
  grade: UwGrade
  gradeLabel: string
  /** 정규화 추천 플랜 코드 — 'standard' | '3.10.5' | ... | '3.0.5' | 'referral' | 'unknown' */
  recommendedPlan: UwRecommendedPlan
  /** 화면 표시용 추천 등급명 */
  recommendedLabel: string
  /** 간편심사 코드(표준체·사전심사·판정보류는 null) */
  simplifiedCode: SimplifiedCode | null
  /** 판정 근거 1~2줄 */
  reasons: string[]
  /** 설계 주의 안내(항상 포함) */
  caution: string
  flags: UwClassFlags
  source: UwClassSource
}

export interface UwClassifierInput {
  disclosure?: UwDisclosureReportLike | null
  checklist?: UwChecklist | null
  medicalHistoryText?: string
  /** 테스트용 기준일 주입 */
  today?: Date
}

export interface UwClassWorkerPayload {
  schema: 'sj-os.underwriting-class.v1'
  generatedAt: string
  underwritingType: 'standard' | 'simplified' | 'referral' | 'unknown'
  grade: UwGrade
  gradeLabel: string
  recommendedPlan: UwRecommendedPlan
  simplifiedCode: SimplifiedCode | null
  lookback: { recentMonths: 3; historyYears: number | null; majorYears: 5 } | null
  requestedPlans: string[]
  flags: UwClassFlags
  reasons: string[]
  caution: string
  source: UwClassSource
}

interface ParsedQuestion {
  status: string
  hits: UwDisclosureHitLike[]
}

function parseQuestions(disclosure?: UwDisclosureReportLike | null): {
  q3m: ParsedQuestion
  q1y: ParsedQuestion
  q5y: ParsedQuestion
  q5yMajor: ParsedQuestion
} {
  const empty = (): ParsedQuestion => ({ status: 'none', hits: [] })
  const out = { q3m: empty(), q1y: empty(), q5y: empty(), q5yMajor: empty() }
  const qs = disclosure?.questions ?? []
  for (const q of qs) {
    if (!q || typeof q.id !== 'string') continue
    const target = (out as Record<string, ParsedQuestion>)[q.id]
    if (!target) continue
    target.status = typeof q.status === 'string' ? q.status : 'none'
    target.hits = Array.isArray(q.hits) ? q.hits : []
  }
  return out
}

/* ─────────────── 날짜 도우미 ─────────────── */

/** YYYYMMDD·YYYY-MM-DD → YYYYMMDD(실제 달력 날짜일 때만). 아니면 null. */
export function ymd8Of(ymd: string | undefined | null): string | null {
  if (!ymd) return null
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(ymd).trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return `${m[1]}${m[2]}${m[3]}`
}

/** 로컬 달력 기준 오늘 YYYYMMDD. */
export function localYmdOf(today: Date): string {
  return `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`
}

/**
 * today 기준 N개월 전 날짜(YYYYMMDD) — `careWorkspace.calendarMonthsAgo` 와 같은 규칙
 * (말일 보정, 청약일 기준 양 끝 포함).
 */
export function calendarMonthsAgoYmd(months: number, today: Date): string {
  const target = new Date(Date.UTC(today.getFullYear(), today.getMonth() - months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  return `${target.getUTCFullYear()}${String(target.getUTCMonth() + 1).padStart(2, '0')}${String(
    Math.min(today.getDate(), last)
  ).padStart(2, '0')}`
}

/**
 * ymd 가 today 기준 `months`개월 전일 ~ 오늘(양 끝 포함) 안에 있는지.
 * 고지의무 정리(`disclosureCheck`)의 '최근 N개월 이내' 기준과 정확히 같은 경계를 쓴다.
 */
export function isWithinMonths(ymd: string | undefined | null, months: number, today: Date): boolean {
  const d = ymd8Of(ymd)
  if (!d) return false
  return d >= calendarMonthsAgoYmd(months, today) && d <= localYmdOf(today)
}

/** YYYYMMDD 또는 YYYY-MM-DD → 기준일로부터 지난 개월 수(없으면 null). 참고·표시용. */
export function monthsSince(ymd: string | undefined, today: Date): number | null {
  const d = ymd8Of(ymd)
  if (!d) return null
  const y = Number(d.slice(0, 4))
  const mo = Number(d.slice(4, 6)) - 1
  const day = Number(d.slice(6))
  let months = (today.getFullYear() - y) * 12 + (today.getMonth() - mo)
  if (today.getDate() < day) months -= 1
  return Math.max(0, months)
}

const dotDate = (ymd: string): string => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : ymd)

function latestDateOf(hits: UwDisclosureHitLike[]): string | null {
  let latest: string | null = null
  for (const h of hits) {
    const ymd = ymd8Of(h.date)
    if (!ymd) continue
    if (!latest || ymd > latest) latest = ymd
  }
  return latest
}

function firstReason(hits: UwDisclosureHitLike[]): string {
  for (const h of hits) {
    const reason = (h.reason ?? '').trim()
    const disease = (h.disease ?? '').trim()
    if (reason && disease) return `${disease}(${reason})`
    if (reason) return reason
    if (disease) return disease
  }
  return ''
}

const hasAnyHit = (q: ParsedQuestion): boolean => q.hits.length > 0 || q.status === 'need' || q.status === 'check'

const hasNeedHit = (q: ParsedQuestion): boolean =>
  q.hits.some((h) => h.status === 'need') || (q.hits.length === 0 && q.status === 'need')

/**
 * q5y hit 이 '입원·수술'인지 — 7일 이상 치료·30일 이상 투약(q5y-visit / q5y-med)은
 * 간편 3.x.5의 '입원·수술' 문항과 무관하므로 구분한다.
 * key 가 없으면(테스트·구버전 호환) reason 문구로 판단하고, 애매하면 보수적으로 입원·수술로 본다.
 */
function isInpatientOrSurgeryHit(h: UwDisclosureHitLike): boolean {
  const key = h.key ?? ''
  if (key.startsWith('q5y-adm') || key.startsWith('q5y-op')) return true
  if (key.startsWith('q5y-visit') || key.startsWith('q5y-med')) return false
  const reason = h.reason ?? ''
  if (/입원|수술/.test(reason)) return true
  if (/치료|투약/.test(reason)) return false
  return true
}

/** q5yMajor hit 이 간편 3.x.5의 5년 중대질환 문항에도 포함되는 질병인지(고혈압·당뇨는 보통 표준 고지에만). */
function isSimplifiedMajorHit(h: UwDisclosureHitLike): boolean {
  const text = `${h.reason ?? ''} ${h.disease ?? ''}`
  return !STANDARD_ONLY_MAJOR_RE.test(text)
}

/** recently(최근) 입원·수술 기준일로 '통과 가능한 가장 긴' 간편 유형의 가운데 숫자(년). */
function allowedLookbackYearsForHip(latestHip: string | null, today: Date): number {
  if (!latestHip) return 10
  for (const code of UW_SIMPLIFIED_ORDER) {
    const years = UW_SIMPLIFIED_LOOKBACK_YEARS[code]
    if (years === 0) return 0
    if (!isWithinMonths(latestHip, years * 12, today)) return years
  }
  return 0
}

const codeForYears = (years: number): SimplifiedCode => {
  const found = UW_SIMPLIFIED_ORDER.find((c) => UW_SIMPLIFIED_LOOKBACK_YEARS[c] === years)
  return found ?? '3.0.5'
}

function baseResult(
  grade: UwGrade,
  recommendedPlan: UwRecommendedPlan,
  reasons: string[],
  flags: UwClassFlags,
  source: UwClassSource
): UwClassResult {
  const simplifiedCode: SimplifiedCode | null =
    recommendedPlan === 'standard' || recommendedPlan === 'referral' || recommendedPlan === 'unknown'
      ? null
      : recommendedPlan
  return {
    grade,
    gradeLabel: UW_GRADE_LABEL[grade],
    recommendedPlan,
    recommendedLabel: UW_PLAN_LABEL[recommendedPlan],
    simplifiedCode,
    reasons: reasons.filter(Boolean).slice(0, 2),
    caution: UW_CLASS_CAUTION,
    flags,
    source
  }
}

/** 건강체 vs 간편(3.x.5) 판정. */
export function classifyUnderwriting(input: UwClassifierInput): UwClassResult {
  const today = input.today ?? new Date()
  const disclosure = input.disclosure ?? null
  const checklist = input.checklist ?? {}
  const text = (input.medicalHistoryText ?? '').trim()

  const { q3m, q1y, q5y, q5yMajor } = parseQuestions(disclosure)
  const undatedCount = Math.max(0, Number(disclosure?.undatedCount ?? 0) || 0)
  const totalRecords = Math.max(0, Number(disclosure?.totalRecords ?? 0) || 0)

  const hasDisclosure = !!disclosure && (totalRecords > 0 || (disclosure.questions?.length ?? 0) > 0 || undatedCount > 0)
  const usedChecklist = CHECKLIST_KEYS.some((k) => checklist[k] === true)
  const checked = (k: keyof UwChecklist): boolean => checklist[k] === true

  const chronicMatch = text.match(CHRONIC_RE)
  const pendingFromText = PENDING_RE.test(text)
  const chronicDisease = checked('chronicDisease') || !!chronicMatch
  const pendingDiagnosis = checked('pendingDiagnosis') || pendingFromText

  const majorHits = q5yMajor.hits
  const simplifiedMajorHits = majorHits.filter(isSimplifiedMajorHit)
  // 체크박스 '5년 내 중대질환'은 질병 종류를 알 수 없어 보수적으로 간편 5년 문항 해당으로 본다.
  const simplifiedMajorBlocked = simplifiedMajorHits.length > 0 || checked('major5y')
  const chronicMajorHits = majorHits.filter((h) => !isSimplifiedMajorHit(h))

  const flags: UwClassFlags = {
    recent3m: hasAnyHit(q3m) || checked('recent3mTreatment'),
    test1y: hasAnyHit(q1y) || checked('additionalTest1y'),
    history5y:
      hasAnyHit(q5y) || checked('hospitalization1y') || checked('hospitalization3y') || checked('history5y'),
    major5y: hasAnyHit(q5yMajor) || checked('major5y'),
    simplifiedMajor5y: simplifiedMajorBlocked,
    chronicDisease,
    pendingDiagnosis,
    undatedCount
  }

  const source: UwClassSource = {
    totalRecords,
    undatedCount,
    usedDisclosure: hasDisclosure,
    usedChecklist,
    usedMedicalText: text.length > 0
  }

  // 0) 판정할 입력 자체가 없는 경우
  if (!hasDisclosure && !usedChecklist && !text) {
    return baseResult('insufficient', 'unknown', ['심평원 진료내역을 불러오거나 간편 체크를 선택하면 자동 분류됩니다.'], flags, source)
  }

  // 1) 사전심사·확인 필요 (자동 단정이 위험한 경우)
  if (pendingDiagnosis) {
    return baseResult(
      'referral',
      'referral',
      ['중대질환 의심 소견·진단 진행 중(미확정) — 자동 단정 대신 사전심사로 확인하세요.', '확정 진단·질병코드 확인 후 다시 판정하는 것이 안전합니다.'],
      flags,
      source
    )
  }
  if (hasNeedHit(q3m) || checked('recent3mTreatment')) {
    const detail = firstReason(q3m.hits)
    return baseResult(
      'referral',
      'referral',
      [`최근 3개월 이내 입원·수술·투약 등 고지 대상 이력${detail ? ` — ${detail}` : ''}이 있어 사전심사·확인 필요.`, '최근 3개월 문항을 통과해야 간편심사도 진행할 수 있습니다.'],
      flags,
      source
    )
  }
  if (hasAnyHit(q3m)) {
    const detail = firstReason(q3m.hits)
    return baseResult(
      'referral',
      'referral',
      [`최근 3개월 이내 진찰·치료(통원) 이력${detail ? ` — ${detail}` : ''}이 있어 청약 전 고지·인수 확인 필요.`, '최근 3개월 문항은 모든 간편 유형이 공통으로 물어 통과해야 합니다.'],
      flags,
      source
    )
  }
  if (undatedCount > 0) {
    return baseResult(
      'referral',
      'referral',
      [`날짜를 확인할 수 없는 진료기록 ${undatedCount}건 — 최근 3개월·1년·5년 판정에서 빠졌으니 직접 확인 필요.`],
      flags,
      source
    )
  }
  if (simplifiedMajorBlocked) {
    const detail = firstReason(simplifiedMajorHits)
    return baseResult(
      'referral',
      'referral',
      [
        checked('major5y') && simplifiedMajorHits.length === 0
          ? '5년 내 중대질환 체크 — 고혈압·당뇨만이면 간편 3.x.5가 가능하고, 암·뇌졸중·심근경색 등이면 간편 5년 중대질환 문항에 걸립니다.'
          : `최근 5년 이내 중대질환${detail ? ` — ${detail}` : ''}이 있어 간편 3.x.5의 5년 중대질환 문항을 통과하기 어렵습니다.`,
        '사전심사 또는 중대질환 문항이 없는 상품(3.N.0 등)을 확인하세요.'
      ],
      flags,
      source
    )
  }

  // 2) 표준심사(건강체) 문항에 걸리는 항목이 있는지
  const standardBlockers: string[] = []
  if (hasAnyHit(q1y) || checked('additionalTest1y')) {
    const detail = firstReason(q1y.hits)
    standardBlockers.push(`최근 1년 이내 추가검사(재검사)${detail ? `(${detail})` : ''}`)
  }
  if (hasAnyHit(q5y) || checked('hospitalization1y') || checked('hospitalization3y') || checked('history5y')) {
    const detail = firstReason(q5y.hits)
    standardBlockers.push(`최근 5년 이내 입원·수술·장기 치료${detail ? `(${detail})` : ''}`)
  }
  if (chronicMajorHits.length > 0) {
    const detail = firstReason(chronicMajorHits)
    standardBlockers.push(`최근 5년 이내 중대질병${detail ? `(${detail})` : ''}`)
  }
  if (chronicDisease) {
    standardBlockers.push(`${chronicMatch ? chronicMatch[0].trim() : '만성질환'} 관리 중`)
  }

  // 진료내역 0건이거나, 자유 텍스트만 있고 자동으로 알아본 항목이 없으면 판정하지 않는다.
  const hasStructuredInput = totalRecords > 0 || undatedCount > 0 || usedChecklist
  if (!hasStructuredInput && !chronicDisease && !pendingDiagnosis) {
    return baseResult(
      'insufficient',
      'unknown',
      [
        totalRecords === 0 && hasDisclosure
          ? '심평원 진료내역이 0건이라 건강체로 단정할 수 없습니다 — 조회 기간·결과를 확인하세요.'
          : '병력 메모에서 자동으로 판정할 항목을 찾지 못했습니다 — 간편 체크 또는 심평원 진료내역으로 확인하세요.'
      ],
      flags,
      source
    )
  }

  if (standardBlockers.length === 0) {
    return baseResult(
      'standard',
      'standard',
      ['최근 3개월·1년·5년 표준 고지 항목에 해당하는 진료·입원·수술·중대질환 이력이 없습니다.'],
      flags,
      source
    )
  }

  // 3) 표준심사는 어렵고, 3개월·5년 중대질환 문항은 통과 → '통과 가능한 가장 긴' 간편 유형 찾기
  const hipHits = q5y.hits.filter(isInpatientOrSurgeryHit)
  const latestHip = latestDateOf(hipHits)
  const dateAllowedYears = allowedLookbackYearsForHip(latestHip, today)

  // 체크박스는 시점이 뭉뚱그려져 있어 보수적으로(가장 최근으로) 계산한다.
  let checklistAllowedYears = 10
  if (checked('hospitalization1y')) checklistAllowedYears = 0
  else if (checked('hospitalization3y')) checklistAllowedYears = 1
  else if (checked('history5y')) checklistAllowedYears = 3

  const allowedYears = Math.min(dateAllowedYears, checklistAllowedYears)
  const code = codeForYears(allowedYears)
  const grade: UwGrade = code === '3.10.5' || code === '3.5.5' ? 'mild' : 'simplified'

  const basisParts: string[] = []
  if (checked('hospitalization1y')) basisParts.push('최근 1년 이내 입원·수술 체크')
  else if (checked('hospitalization3y')) basisParts.push('최근 3년 이내 입원·수술·7일 이상 치료 체크')
  else if (checked('history5y')) basisParts.push('최근 5년 이내 입원·수술·7일 이상 치료 체크')
  if (latestHip) basisParts.push(`${dotDate(latestHip)} 입원·수술 기록`)
  const basis = basisParts.length > 0 ? ` (${basisParts.join(' · ')})` : ''
  const blockerSummary = standardBlockers.slice(0, 2).join(' · ')

  let tierReason: string
  if (allowedYears === 0) {
    tierReason = `최근 1년 이내 입원·수술 이력${basis}이 있어 3.1.5 이상은 '최근 1년 이내 입원·수술' 문항에 걸립니다 — 입원·수술 문항이 없는 3.0.5를 권장합니다.`
  } else if (allowedYears >= 10) {
    tierReason = `최근 10년 이내 입원·수술 기록이 없습니다${basis}. 통과 가능한 가장 긴 간편 유형은 3.10.5입니다.`
  } else {
    tierReason = `입원·수술 이력${basis}은 최근 ${allowedYears}년 밖이어서, 통과 가능한 가장 긴 간편 유형은 ${code}입니다.`
  }

  let extraNote = ''
  if (allowedYears >= 10) {
    extraNote = ' 3.10.5는 최근 10년 입원·수술을 묻습니다 — 심평원 진료내역은 최근 5년만 확인되니 5~10년 전 이력은 직접 확인하세요.'
  } else if (allowedYears === 1 && checklistAllowedYears === 1 && dateAllowedYears > 1) {
    extraNote = ' 체크한 시점이 1년을 넘는다면 3.2.5 등 더 긴 유형도 가능합니다.'
  } else if (allowedYears === 3 && checklistAllowedYears === 3 && dateAllowedYears > 3) {
    extraNote = ' 체크한 시점이 3년을 넘는다면 3.5.5도 가능합니다.'
  }

  const reasons =
    allowedYears >= 10
      ? [`${tierReason}${extraNote}`, `표준심사 문항 해당: ${blockerSummary}`]
      : [`표준심사 문항 해당: ${blockerSummary}`, `${tierReason}${extraNote}`]

  return baseResult(grade, code, reasons, flags, source)
}

/** PR 2(오마이매니저/bojang114 자동 조회)에 넘길 정규화 JSON 페이로드. */
export function toUwClassWorkerPayload(
  result: UwClassResult,
  opts?: { requestedPlans?: readonly string[]; today?: Date }
): UwClassWorkerPayload {
  const underwritingType: UwClassWorkerPayload['underwritingType'] =
    result.grade === 'standard'
      ? 'standard'
      : result.grade === 'mild' || result.grade === 'simplified'
        ? 'simplified'
        : result.grade === 'referral'
          ? 'referral'
          : 'unknown'
  const historyYears = result.simplifiedCode ? UW_SIMPLIFIED_LOOKBACK_YEARS[result.simplifiedCode] : null
  return {
    schema: 'sj-os.underwriting-class.v1',
    generatedAt: (opts?.today ?? new Date()).toISOString(),
    underwritingType,
    grade: result.grade,
    gradeLabel: result.gradeLabel,
    recommendedPlan: result.recommendedPlan,
    simplifiedCode: result.simplifiedCode,
    lookback:
      result.grade === 'insufficient' || result.grade === 'referral'
        ? null
        : { recentMonths: 3, historyYears, majorYears: 5 },
    requestedPlans: normalizeDesignPlans(opts?.requestedPlans ?? []),
    flags: result.flags,
    reasons: result.reasons,
    caution: result.caution,
    source: result.source
  }
}

export function toUwClassWorkerJson(result: UwClassResult, opts?: { requestedPlans?: readonly string[]; today?: Date }): string {
  return JSON.stringify(toUwClassWorkerPayload(result, opts), null, 2)
}

/**
 * FC가 고객에게 그대로 읽어 주거나 카톡으로 보낼 수 있는 쉬운 요약 문구(복사 버튼용).
 * 어려운 용어 없이 '추천 등급 + 이유 + 주의' 3줄 구조로 만든다.
 */
export function buildUwClassSummaryText(result: UwClassResult, opts?: { customerName?: string }): string {
  const name = (opts?.customerName ?? '').trim()
  const lines: string[] = []
  lines.push(`[건강체·간편 자동 분류] ${name ? `${name} 고객님` : '고객님'}`)
  lines.push(`▶ 추천: ${result.recommendedLabel}`)
  if (result.grade === 'insufficient') {
    lines.push('· 심평원 진료내역을 불러오거나 간편 체크를 선택하면 자동으로 분류됩니다.')
  } else {
    for (const r of result.reasons) lines.push(`· ${r}`)
  }
  lines.push(`※ ${result.caution}.`)
  return lines.join('\n')
}
