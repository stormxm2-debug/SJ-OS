/**
 * 건강체 vs 간편(3.x.5) 자동 분류기 — AI 설계매니저 PR 1.
 *
 * ★ 결정론 순수 함수만 쓴다(AI 없음). 같은 입력이면 항상 같은 결과.
 * ★ 입력:
 *   - 고지의무 정리 리포트(`buildDisclosureReport` 결과 — 심평원 진료내역 분류)
 *   - 체크박스 간편 입력(최근 3개월·1년·3년·5년·중대질환·만성질환·진단 진행)
 *   - 고객 병력 자유 텍스트(만성질환 키워드 보조 판별)
 * ★ 결과: ① 추천 등급 ② 판정 근거 ③ 설계 주의 안내 + PR 2(오마이매니저 자동 조회)
 *   워커에 넘길 정규화 JSON.
 * ★ 결과는 참고용이다. 실제 인수 여부는 보험사별 지침·질병코드·청약 시점에 따라 달라진다.
 */

import { normalizeDesignPlans } from './designPlans'

export const UW_CLASS_CAUTION =
  '실제 인수 여부는 보험사별 지침·질병코드에 따라 달라질 수 있어 최종 청약 전 확인 필요'

export type UwGrade = 'standard' | 'mild' | 'simplified' | 'referral' | 'insufficient'
export type SimplifiedCode = '3.10.5' | '3.5.5' | '3.3.5' | '3.2.5' | '3.1.5'
export type UwRecommendedPlan = 'standard' | SimplifiedCode | 'referral' | 'unknown'

export const UW_GRADE_LABEL: Record<UwGrade, string> = {
  standard: '건강체(표준체)',
  mild: '초경증·장기 간편',
  simplified: '간편심사(간편)',
  referral: '사전심사·확인 필요',
  insufficient: '판정 보류'
}

export const UW_PLAN_LABEL: Record<UwRecommendedPlan, string> = {
  standard: '표준체 (표준심사)',
  '3.10.5': '간편 3.10.5 (3개월 / 10년 / 5년)',
  '3.5.5': '간편 3.5.5 (3개월 / 5년 / 5년)',
  '3.3.5': '간편 3.3.5 (3개월 / 3년 / 5년)',
  '3.2.5': '간편 3.2.5 (3개월 / 2년 / 5년)',
  '3.1.5': '간편 3.1.5 (3개월 / 1년 / 5년)',
  referral: '사전심사 · 확인 필요',
  unknown: '판정 보류 — 입력 필요'
}

/** 고지의무 정리 리포트와 구조가 같으면 그대로 받는다(최소 필드만 요구). */
export interface UwDisclosureHitLike {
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
  { key: 'hospitalization1y', label: '1년 내 입원·수술', hint: '최근 1년 이내 입원·수술' },
  { key: 'hospitalization3y', label: '3년 내 입원·수술·7일치료', hint: '최근 3년 이내 입원·수술·계속 7일 이상 치료·30일 이상 투약' },
  { key: 'history5y', label: '5년 내 입원·수술·7일치료', hint: '최근 5년 이내 입원·수술·계속 7일 이상 치료·30일 이상 투약' },
  { key: 'major5y', label: '5년 내 중대질환', hint: '최근 5년 이내 암·고혈압·당뇨·뇌졸중·심근경색 등' },
  { key: 'chronicDisease', label: '만성질환 관리 중', hint: '고혈압·당뇨 등 장기 복약·관리 중' },
  { key: 'pendingDiagnosis', label: '중대질환 의심·진단 진행 중', hint: '의심 소견·조직검사 등 진단이 확정되지 않은 상태' }
]

const CHECKLIST_KEYS = UW_CHECKLIST_ITEMS.map((i) => i.key)

const CHRONIC_RE =
  /고혈압|당뇨|고지혈증|이상지질|갑상선|천식|COPD|만성\s*(?:기관지염|신부전|간질환|위염|두통|관절염|신장병)|관절염|심부전|부정맥|협심증|뇌졸중|투석|B형\s*간염|C형\s*간염|우울증|공황|인슐린|약\s*복용\s*중|투약\s*중|복약\s*중/i

const PENDING_RE = /의심\s*소견|진단\s*(?:전|중|미확정)|검사\s*중|조직\s*검사|미확정/i

export interface UwClassFlags {
  recent3m: boolean
  test1y: boolean
  history5y: boolean
  major5y: boolean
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
  /** 정규화 추천 플랜 코드 — 'standard' | '3.10.5' | ... | 'referral' | 'unknown' */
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

/** YYYYMMDD 또는 YYYY-MM-DD → 기준일로부터 지난 개월 수(없으면 null). */
export function monthsSince(ymd: string | undefined, today: Date): number | null {
  if (!ymd) return null
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(ymd.trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return null
  let months = (today.getFullYear() - y) * 12 + (today.getMonth() - mo)
  if (today.getDate() < d) months -= 1
  return Math.max(0, months)
}

function latestDateOf(hits: UwDisclosureHitLike[]): string | null {
  let latest: string | null = null
  for (const h of hits) {
    const ymd = (h.date ?? '').replace(/[^0-9]/g, '')
    if (ymd.length !== 8) continue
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

function baseResult(
  grade: UwGrade,
  recommendedPlan: UwRecommendedPlan,
  reasons: string[],
  flags: UwClassFlags,
  source: UwClassSource
): UwClassResult {
  const simplifiedCode: SimplifiedCode | null =
    recommendedPlan === '3.10.5' || recommendedPlan === '3.5.5' || recommendedPlan === '3.3.5' || recommendedPlan === '3.2.5' || recommendedPlan === '3.1.5'
      ? recommendedPlan
      : null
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
  const chronicFromText = !!chronicMatch
  const pendingFromText = PENDING_RE.test(text)
  const chronicDisease = checked('chronicDisease') || chronicFromText
  const pendingDiagnosis = checked('pendingDiagnosis') || pendingFromText

  const q1yLatest = latestDateOf(q1y.hits)
  const q5yLatest = latestDateOf(q5y.hits)
  const latest = [q1yLatest, q5yLatest].filter((d): d is string => !!d).sort().pop() ?? null
  const latestMonths = latest ? monthsSince(latest, today) : null

  const flags: UwClassFlags = {
    recent3m: hasAnyHit(q3m) || checked('recent3mTreatment'),
    test1y: hasAnyHit(q1y) || checked('additionalTest1y'),
    history5y: hasAnyHit(q5y) || checked('hospitalization1y') || checked('hospitalization3y') || checked('history5y'),
    major5y: hasAnyHit(q5yMajor) || checked('major5y'),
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
  if (hasNeedHit(q3m)) {
    const detail = firstReason(q3m.hits)
    return baseResult(
      'referral',
      'referral',
      [`최근 3개월 이내 입원·수술·투약 등 고지 대상 이력${detail ? ` — ${detail}` : ''}이 있어 사전심사·확인 필요.`, '최근 3개월 문항을 통과해야 간편심사도 진행할 수 있습니다.'],
      flags,
      source
    )
  }
  if (checked('recent3mTreatment')) {
    return baseResult(
      'referral',
      'referral',
      ['최근 3개월 이내 입원·수술·추가검사 또는 치료·투약 진행 중 — 사전심사·확인 필요.'],
      flags,
      source
    )
  }
  if (hasAnyHit(q3m)) {
    const detail = firstReason(q3m.hits)
    return baseResult(
      'referral',
      'referral',
      [`최근 3개월 이내 진찰·치료(통원) 이력${detail ? ` — ${detail}` : ''}이 있어 청약 전 고지·인수 확인 필요.`, '최근 3개월 문항 해당 여부는 청약서 문항과 대조해 확인하세요.'],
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

  // 2) 최근 3개월 문항 통과 → 1년·3년·5년 경력에 따라 간편 단계 산정
  let code: SimplifiedCode | null = null
  let eventBasis = ''
  if (checked('additionalTest1y') || checked('hospitalization1y') || (latestMonths != null && latestMonths < 12)) {
    code = '3.1.5'
    if (checked('additionalTest1y')) eventBasis = '최근 1년 이내 추가검사(재검사)'
    else if (checked('hospitalization1y')) eventBasis = '최근 1년 이내 입원·수술'
    else eventBasis = `최근 1년 이내 진료 이력(${latest!.slice(0, 4)}.${latest!.slice(4, 6)})`
  } else if (latestMonths != null && latestMonths < 24) {
    code = '3.2.5'
    eventBasis = `최근 1~2년 사이 진료 이력(${latest!.slice(0, 4)}.${latest!.slice(4, 6)})`
  } else if (checked('hospitalization3y') || (latestMonths != null && latestMonths < 36)) {
    code = '3.3.5'
    eventBasis = checked('hospitalization3y') ? '최근 3년 이내 입원·수술·7일 이상 치료' : `최근 2~3년 사이 진료 이력(${latest!.slice(0, 4)}.${latest!.slice(4, 6)})`
  } else if (checked('history5y') || checked('major5y') || hasAnyHit(q5yMajor) || (latestMonths != null && latestMonths < 60)) {
    code = '3.5.5'
    if (hasAnyHit(q5yMajor) || checked('major5y')) {
      const majorDetail = firstReason(q5yMajor.hits)
      eventBasis = majorDetail ? `최근 5년 이내 중대질환 — ${majorDetail}` : '최근 5년 이내 중대질환 이력'
    } else if (checked('history5y')) {
      eventBasis = '최근 5년 이내 입원·수술·7일 이상 치료·30일 이상 투약'
    } else {
      eventBasis = `최근 3~5년 사이 진료 이력(${latest!.slice(0, 4)}.${latest!.slice(4, 6)})`
    }
  }

  // 3) 만성질환 관리 중 → 초경증·장기 간편 3.10.5
  if (chronicDisease) {
    const label = chronicMatch ? `${chronicMatch[0].trim()}` : '만성질환'
    const reasons = [`${label} 관리 중 — 최근 3개월 고지 문항을 통과하므로 초경증·장기 간편 3.10.5를 권장합니다.`]
    if (eventBasis) reasons.push(`추가로 ${eventBasis} 확인됨.`)
    return baseResult('mild', '3.10.5', reasons, flags, source)
  }

  if (code === '3.5.5') {
    return baseResult(
      'mild',
      '3.5.5',
      [`3개월·1년 고지 문항 통과. ${eventBasis} — 초경증·장기 간편 3.5.5를 권장합니다.`],
      flags,
      source
    )
  }
  if (code) {
    return baseResult(
      'simplified',
      code,
      [`최근 3개월 고지 문항 통과. ${eventBasis} — 가장 현실적인 간편심사 ${code}를 권장합니다.`],
      flags,
      source
    )
  }

  // 4) 모든 고지 문항 해당 없음 → 건강체(표준체)
  return baseResult(
    'standard',
    'standard',
    ['최근 3개월·1년·5년 고지 항목에 해당하는 진료·입원·수술·중대질환 이력이 없습니다.'],
    flags,
    source
  )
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
  let historyYears: number | null = null
  if (result.simplifiedCode) historyYears = Number(result.simplifiedCode.split('.')[1]) || null
  return {
    schema: 'sj-os.underwriting-class.v1',
    generatedAt: (opts?.today ?? new Date()).toISOString(),
    underwritingType,
    grade: result.grade,
    gradeLabel: result.gradeLabel,
    recommendedPlan: result.recommendedPlan,
    simplifiedCode: result.simplifiedCode,
    lookback: result.grade === 'insufficient' || result.grade === 'referral' ? null : { recentMonths: 3, historyYears, majorYears: 5 },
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
