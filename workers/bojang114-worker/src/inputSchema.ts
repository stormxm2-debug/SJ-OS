import { normalizeDesignPlans, type DesignPlanCode } from '../../../src/shared/insurance/designPlans'
import {
  UW_CLASS_CAUTION,
  type SimplifiedCode,
  type UwClassWorkerPayload,
  type UwGrade,
  type UwRecommendedPlan
} from '../../../src/shared/insurance/healthClassClassifier'

/**
 * 워커 입력 JSON 검증·파싱 — AI 설계매니저 PR 1(`sj-os.underwriting-class.v1`) 페이로드 기반.
 *
 * 최소 추가 필드(선택): `customer: { birthDate: 'YYYY-MM-DD' | 'YYYYMMDD', gender: 'male' | 'female' }`
 *  - 생년월일 8자리 + 성별만 받는다. **주민등록번호 뒷자리는 받지 않는다(13자리 숫자가 있으면 거부).**
 *  - customer 는 DRY_RUN 미리보기에서는 없어도 되지만, 실제 조회(--live)에서는 필수다.
 */

export const UW_CLASS_SCHEMA = 'sj-os.underwriting-class.v1'
export const WORKER_INPUT_SCHEMA = 'sj-os.bojang114-worker-input.v1'

export const UNDERWRITING_TYPES = ['standard', 'simplified', 'referral', 'unknown'] as const
export const UW_GRADES = ['standard', 'mild', 'simplified', 'referral', 'insufficient'] as const
export const RECOMMENDED_PLANS = ['standard', '3.10.5', '3.5.5', '3.3.5', '3.2.5', '3.1.5', '3.0.5', 'referral', 'unknown'] as const
export const SIMPLIFIED_CODES: readonly SimplifiedCode[] = ['3.10.5', '3.5.5', '3.3.5', '3.2.5', '3.1.5', '3.0.5']

export type UnderwritingType = (typeof UNDERWRITING_TYPES)[number]

export interface NormalizedUwClass {
  schema: typeof UW_CLASS_SCHEMA
  generatedAt: string
  underwritingType: UnderwritingType
  grade: UwGrade
  gradeLabel: string
  recommendedPlan: UwRecommendedPlan
  simplifiedCode: SimplifiedCode | null
  lookback: { recentMonths: 3; historyYears: number | null; majorYears: 5 } | null
  requestedPlans: DesignPlanCode[]
  flags: Record<string, unknown>
  reasons: string[]
  caution: string
  source: Record<string, unknown> | null
}

export interface WorkerCustomer {
  /** YYYY-MM-DD 로 정규화. 없으면 null */
  birthDate: string | null
  gender: 'male' | 'female' | null
}

export interface WorkerInput {
  uwClass: NormalizedUwClass
  customer: WorkerCustomer
}

export interface ParseWorkerInputOptions {
  /** true 면 생년월일·성별이 없을 때 오류로 처리(실제 조회). 기본 false(미리보기). */
  requireCustomer?: boolean
  /** 기준일(테스트용) — 나이 검증에 사용 */
  today?: Date
}

export class InputValidationError extends Error {
  readonly errors: string[]
  constructor(errors: string[]) {
    super(`워커 입력 JSON 검증 실패:\n - ${errors.join('\n - ')}`)
    this.name = 'InputValidationError'
    this.errors = errors
  }
}

const RRN_RE = /(?<!\d)\d{6}[- ]?\d{7}(?!\d)/
const FORBIDDEN_KEY_RE =
  /^(rrn|resident(number|id|no|registration)?|residentNumberBack|rrnBack|ssn|주민(등록)?번호)$/i

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function collectRrnHits(value: unknown, path: string, out: string[]): void {
  if (typeof value === 'string') {
    if (RRN_RE.test(value)) out.push(`${path}: 주민등록번호로 보이는 13자리 숫자가 있습니다 — 뒷자리를 지우고 보내세요.`)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectRrnHits(v, `${path}[${i}]`, out))
    return
  }
  if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEY_RE.test(k) && v !== null && v !== undefined && String(v).trim() !== '') {
        out.push(`${path}.${k}: 주민등록번호 관련 필드는 받지 않습니다 — 생년월일(birthDate)·성별(gender)만 보내세요.`)
      }
      collectRrnHits(v, path ? `${path}.${k}` : k, out)
    }
  }
}

/** 성별 정규화 — 'M'/'male'/'남'/'1'/'3' → male, 'F'/'female'/'여'/'2'/'4' → female */
export function normalizeGender(raw: unknown): 'male' | 'female' | null {
  const s = String(raw ?? '').trim().toLowerCase()
  if (!s) return null
  if (['m', 'male', '남', '남성', '1', '3'].includes(s)) return 'male'
  if (['f', 'female', '여', '여성', '2', '4'].includes(s)) return 'female'
  return null
}

/** 생년월일 정규화 — YYYYMMDD 또는 YYYY-MM-DD 를 YYYY-MM-DD 로. 형식·날짜가 틀리면 null. */
export function normalizeBirthDate(raw: unknown): string | null {
  const s = String(raw ?? '').trim()
  if (!s) return null
  const m = /^(\d{4})[-.]?(\d{2})[-.]?(\d{2})$/.exec(s)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return `${m[1]}-${m[2]}-${m[3]}`
}

function ageYears(birthDate: string, today: Date): number {
  const [y, m, d] = birthDate.split('-').map(Number)
  let age = today.getFullYear() - y
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age -= 1
  return age
}

/**
 * 입력 JSON 검증·정규화. 문제가 있으면 InputValidationError 를 던진다.
 *
 * 허용 형태:
 *  ① PR #1 페이로드 그대로 + 선택 `customer` 키
 *     `{ "schema": "sj-os.underwriting-class.v1", ..., "requestedPlans": ["driver"], "customer": { "birthDate": "1990-04-19", "gender": "M" } }`
 *  ② 래퍼 형태
 *     `{ "uwClass": { ...v1... }, "customer": { ... } }`  (`underwritingClass` / `underwriting` 키도 허용)
 */
export function parseWorkerInput(raw: unknown, opts: ParseWorkerInputOptions = {}): WorkerInput {
  const errors: string[] = []

  if (!isObject(raw)) {
    throw new InputValidationError(['입력이 JSON 객체가 아닙니다.'])
  }

  collectRrnHits(raw, '', errors)

  let uwRaw: Record<string, unknown> | null = null
  let customerRaw: unknown = null
  if (raw.schema === UW_CLASS_SCHEMA) {
    uwRaw = raw
    customerRaw = raw.customer ?? raw.client ?? null
  } else if (isObject(raw.uwClass)) {
    uwRaw = raw.uwClass
    customerRaw = raw.customer ?? raw.client ?? null
  } else if (isObject(raw.underwritingClass)) {
    uwRaw = raw.underwritingClass
    customerRaw = raw.customer ?? raw.client ?? null
  } else if (isObject(raw.underwriting)) {
    uwRaw = raw.underwriting
    customerRaw = raw.customer ?? raw.client ?? null
  } else {
    errors.push(`schema 가 '${UW_CLASS_SCHEMA}' 인 페이로드(또는 uwClass 래퍼)가 아닙니다.`)
  }

  if (!uwRaw) throw new InputValidationError(errors)

  if (uwRaw.schema !== UW_CLASS_SCHEMA) {
    errors.push(`schema 는 '${UW_CLASS_SCHEMA}' 여야 합니다 (현재: ${String(uwRaw.schema ?? '없음')}).`)
  }

  const generatedAt = typeof uwRaw.generatedAt === 'string' ? uwRaw.generatedAt : ''
  if (!generatedAt || Number.isNaN(Date.parse(generatedAt))) {
    errors.push('generatedAt 이 ISO 날짜 문자열이 아닙니다.')
  }

  const underwritingType = String(uwRaw.underwritingType ?? '') as UnderwritingType
  if (!UNDERWRITING_TYPES.includes(underwritingType)) {
    errors.push(`underwritingType 이 ${UNDERWRITING_TYPES.join('/')} 중 하나여야 합니다 (현재: ${String(uwRaw.underwritingType ?? '없음')}).`)
  }

  const grade = String(uwRaw.grade ?? '') as UwGrade
  if (!UW_GRADES.includes(grade)) {
    errors.push(`grade 가 ${UW_GRADES.join('/')} 중 하나여야 합니다 (현재: ${String(uwRaw.grade ?? '없음')}).`)
  }

  const recommendedPlan = String(uwRaw.recommendedPlan ?? '') as UwRecommendedPlan
  if (!RECOMMENDED_PLANS.includes(recommendedPlan)) {
    errors.push(
      `recommendedPlan 이 ${RECOMMENDED_PLANS.join('/')} 중 하나여야 합니다 (현재: ${String(uwRaw.recommendedPlan ?? '없음')}).`
    )
  }

  let simplifiedCode: SimplifiedCode | null = null
  if (uwRaw.simplifiedCode !== null && uwRaw.simplifiedCode !== undefined && uwRaw.simplifiedCode !== '') {
    const sc = String(uwRaw.simplifiedCode) as SimplifiedCode
    if (!SIMPLIFIED_CODES.includes(sc)) {
      errors.push(`simplifiedCode 가 ${SIMPLIFIED_CODES.join('/')} 중 하나이거나 null 이어야 합니다 (현재: ${String(uwRaw.simplifiedCode)}).`)
    } else {
      simplifiedCode = sc
    }
  }

  if (simplifiedCode && recommendedPlan !== simplifiedCode) {
    errors.push(`simplifiedCode(${simplifiedCode})와 recommendedPlan(${recommendedPlan})이 서로 다릅니다.`)
  }
  if (!simplifiedCode && (SIMPLIFIED_CODES as readonly string[]).includes(recommendedPlan)) {
    errors.push(`recommendedPlan 이 간편심사(${recommendedPlan})인데 simplifiedCode 가 비어 있습니다.`)
  }
  if (underwritingType === 'standard' && recommendedPlan !== 'standard') {
    errors.push(`underwritingType=standard 인데 recommendedPlan 이 ${recommendedPlan} 입니다.`)
  }
  if (underwritingType === 'simplified' && !(SIMPLIFIED_CODES as readonly string[]).includes(recommendedPlan)) {
    errors.push(`underwritingType=simplified 인데 recommendedPlan 이 간편심사 코드가 아닙니다 (${recommendedPlan}).`)
  }
  if (underwritingType === 'referral' && recommendedPlan !== 'referral') {
    errors.push(`underwritingType=referral 인데 recommendedPlan 이 ${recommendedPlan} 입니다.`)
  }
  if (underwritingType === 'unknown' && recommendedPlan !== 'unknown') {
    errors.push(`underwritingType=unknown 인데 recommendedPlan 이 ${recommendedPlan} 입니다.`)
  }

  // requestedPlans
  let requestedPlans: DesignPlanCode[] = []
  if (!Array.isArray(uwRaw.requestedPlans)) {
    errors.push('requestedPlans 는 플랜 코드 배열이어야 합니다 (예: ["driver","cancer"]).')
  } else {
    const invalid = uwRaw.requestedPlans.filter((p) => normalizeDesignPlans([p]).length === 0)
    if (invalid.length > 0) {
      errors.push(`requestedPlans 에 알 수 없는 플랜 코드가 있습니다: ${invalid.map((v) => JSON.stringify(v)).join(', ')}`)
    }
    requestedPlans = normalizeDesignPlans(uwRaw.requestedPlans)
    if (requestedPlans.length === 0) {
      errors.push('requestedPlans 가 비어 있습니다 — driver/comprehensive/surgery/cancer/nursing/dental 중 1개 이상 필요합니다.')
    }
  }

  let lookback: NormalizedUwClass['lookback'] = null
  if (uwRaw.lookback !== null && uwRaw.lookback !== undefined) {
    if (!isObject(uwRaw.lookback)) {
      errors.push('lookback 은 객체이거나 null 이어야 합니다.')
    } else {
      const hy = uwRaw.lookback.historyYears
      lookback = {
        recentMonths: 3,
        historyYears: typeof hy === 'number' && Number.isFinite(hy) ? hy : null,
        majorYears: 5
      }
    }
  }

  const flags = isObject(uwRaw.flags) ? uwRaw.flags : {}
  const reasons = Array.isArray(uwRaw.reasons) ? uwRaw.reasons.filter((r): r is string => typeof r === 'string') : []
  const caution = typeof uwRaw.caution === 'string' && uwRaw.caution.trim() ? uwRaw.caution.trim() : UW_CLASS_CAUTION
  const source = isObject(uwRaw.source) ? uwRaw.source : null
  const gradeLabel = typeof uwRaw.gradeLabel === 'string' && uwRaw.gradeLabel.trim() ? uwRaw.gradeLabel.trim() : grade

  // customer — 생년월일 8자리 + 성별만 (주민번호 뒷자리 없음)
  const customer: WorkerCustomer = { birthDate: null, gender: null }
  if (customerRaw !== null && customerRaw !== undefined) {
    if (!isObject(customerRaw)) {
      errors.push('customer 는 { birthDate, gender } 객체여야 합니다.')
    } else {
      const bdRaw = customerRaw.birthDate
      if (bdRaw !== null && bdRaw !== undefined && String(bdRaw).trim() !== '') {
        const bd = normalizeBirthDate(bdRaw)
        if (!bd) {
          errors.push('customer.birthDate 는 YYYY-MM-DD 또는 YYYYMMDD 8자리여야 합니다 (예: 1990-04-19).')
        } else {
          customer.birthDate = bd
        }
      }
      const gRaw = customerRaw.gender
      if (gRaw !== null && gRaw !== undefined && String(gRaw).trim() !== '') {
        const g = normalizeGender(gRaw)
        if (!g) {
          errors.push("customer.gender 는 'male'/'female' (또는 M/F, 남/여) 여야 합니다.")
        } else {
          customer.gender = g
        }
      }
    }
  }

  if (customer.birthDate) {
    const age = ageYears(customer.birthDate, opts.today ?? new Date())
    if (age < 0 || age > 120) errors.push(`customer.birthDate 의 나이가 ${age}세로 비정상입니다.`)
  }

  if (opts.requireCustomer === true) {
    if (!customer.birthDate) errors.push('customer.birthDate 가 필요합니다 (YYYY-MM-DD, 8자리).')
    if (!customer.gender) errors.push("customer.gender 가 필요합니다 ('male' 또는 'female').")
  }

  if (errors.length > 0) throw new InputValidationError(errors)

  return {
    uwClass: {
      schema: UW_CLASS_SCHEMA,
      generatedAt,
      underwritingType,
      grade,
      gradeLabel,
      recommendedPlan,
      simplifiedCode,
      lookback,
      requestedPlans,
      flags,
      reasons,
      caution,
      source
    },
    customer
  }
}

/** 워커 입력 미리보기용 요약 (PII 최소 — 생년월일은 마스킹해서 표시). */
export function summarizeWorkerInput(input: WorkerInput): Record<string, unknown> {
  return {
    schema: input.uwClass.schema,
    underwritingType: input.uwClass.underwritingType,
    grade: input.uwClass.grade,
    gradeLabel: input.uwClass.gradeLabel,
    recommendedPlan: input.uwClass.recommendedPlan,
    simplifiedCode: input.uwClass.simplifiedCode,
    requestedPlans: input.uwClass.requestedPlans,
    customer: input.customer.birthDate
      ? { birthDateYear: input.customer.birthDate.slice(0, 4), gender: input.customer.gender }
      : null
  }
}

export type { UwClassWorkerPayload }
