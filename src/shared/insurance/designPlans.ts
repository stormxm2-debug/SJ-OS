/**
 * AI 설계매니저 — 고객 설계 플랜 체크 (정규화 플랜 코드).
 *
 * 고객등록 폼에서 1탭으로 고르는 설계 플랜을 정규화 코드로 관리한다.
 * PR 2(오마이매니저 / samsung.bojang114.com PC 워커 자동 조회)가 이 값을 읽어
 * 해당 플랜만 자동 설계할 수 있도록 저장·전달 형식을 여기 한 곳에서 고정한다.
 *
 * ★ 순수 함수만 둔다(브라우저·Node 테스트 공용).
 * ★ DB `customers.requested_plans` 컬럼이 아직 없을 때(운영 마이그레이션 미적용)는
 *   `customers.tags`에 `plan:<code>` 태그로 같은 값을 남긴다 — 아래 encode/extract.
 */

export interface DesignPlanDef {
  /** 정규화 플랜 코드 (DB·워커 공용, 영문 소문자 고정) */
  code: DesignPlanCode
  /** 칩에 보여줄 짧은 이름 */
  label: string
  /** 정식 상품명 (요약·워커 전달용) */
  fullLabel: string
  /** 한 줄 설명 */
  hint: string
}

export const DESIGN_PLANS = [
  { code: 'driver', label: '운전자', fullLabel: '운전자보험', hint: '교통사고처리지원금·변호사선임비·벌금' },
  { code: 'comprehensive', label: '종합', fullLabel: '종합건강보험', hint: '사망·암·뇌·심장·수술 등 종합 설계' },
  { code: 'surgery', label: '수술비', fullLabel: '수술비보험', hint: '질병·상해 수술비 특화' },
  { code: 'cancer', label: '암', fullLabel: '암보험', hint: '암 진단비·치료비 중심' },
  { code: 'nursing', label: '간병', fullLabel: '간병보험', hint: '간병인 사용일당·간병인 지원' },
  { code: 'dental', label: '치아', fullLabel: '치아보험', hint: '임플란트·크라운·충전 치료' }
] as const

export type DesignPlanCode = 'driver' | 'comprehensive' | 'surgery' | 'cancer' | 'nursing' | 'dental'

export const DESIGN_PLAN_CODES: DesignPlanCode[] = DESIGN_PLANS.map((p) => p.code)

/** 운영 DB에 `requested_plans` 컬럼이 없을 때 tags에 남기는 예약 접두어. */
export const PLAN_TAG_PREFIX = 'plan:'

const CODE_SET = new Set<string>(DESIGN_PLAN_CODES)

export function isDesignPlanCode(value: unknown): value is DesignPlanCode {
  return typeof value === 'string' && CODE_SET.has(value)
}

/** 코드·한글 라벨·'plan:<code>' 태그 어느 쪽이 들어와도 정규화 코드로 바꾼다. */
function toPlanCode(value: unknown): DesignPlanCode | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (CODE_SET.has(lower)) return lower as DesignPlanCode
  if (lower.startsWith(PLAN_TAG_PREFIX)) {
    const code = lower.slice(PLAN_TAG_PREFIX.length)
    return CODE_SET.has(code) ? (code as DesignPlanCode) : null
  }
  const byLabel = DESIGN_PLANS.find((p) => p.label === raw || p.fullLabel === raw)
  return byLabel ? byLabel.code : null
}

/** 어떤 입력이든 → 중복 없는 정규화 코드 배열(정의 순서 유지). */
export function normalizeDesignPlans(input: unknown): DesignPlanCode[] {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[,\s]+/) : []
  const picked = new Set<DesignPlanCode>()
  for (const item of list) {
    const code = toPlanCode(item)
    if (code) picked.add(code)
  }
  return DESIGN_PLANS.map((p) => p.code).filter((code) => picked.has(code))
}

export function designPlanLabel(code: DesignPlanCode): string {
  return DESIGN_PLANS.find((p) => p.code === code)?.label ?? code
}

export function designPlanFullLabel(code: DesignPlanCode): string {
  return DESIGN_PLANS.find((p) => p.code === code)?.fullLabel ?? code
}

/** 칩 토글 — 이미 있으면 빼고 없으면 더한다(정의 순서 유지). */
export function toggleDesignPlan(current: readonly DesignPlanCode[], code: DesignPlanCode): DesignPlanCode[] {
  const set = new Set<DesignPlanCode>(normalizeDesignPlans(current))
  if (set.has(code)) set.delete(code)
  else set.add(code)
  return DESIGN_PLANS.map((p) => p.code).filter((c) => set.has(c))
}

/** 폴백 저장용 tags: `plan:<code>` 태그 배열. */
export function encodePlanTags(codes: readonly string[]): string[] {
  return normalizeDesignPlans(codes).map((code) => `${PLAN_TAG_PREFIX}${code}`)
}

/** tags에서 `plan:<code>` 태그만 뽑아 정규화 코드로. */
export function extractPlansFromTags(tags: readonly string[]): DesignPlanCode[] {
  const fromTags = (tags ?? []).filter((t) => typeof t === 'string' && t.trim().toLowerCase().startsWith(PLAN_TAG_PREFIX))
  return normalizeDesignPlans(fromTags)
}

/** 기존 tags(플랜 태그 외 값 보존) + 플랜 태그로 합친 새 tags 배열. */
export function withPlanTags(tags: readonly string[], codes: readonly string[]): string[] {
  const others = (tags ?? []).filter((t) => typeof t === 'string' && !t.trim().toLowerCase().startsWith(PLAN_TAG_PREFIX))
  return [...others, ...encodePlanTags(codes)]
}

/** 컬럼 값 우선, 비어 있으면 tags의 예약 태그에서 복원. */
export function resolveStoredPlans(columnValue: unknown, tags: readonly string[] = []): DesignPlanCode[] {
  const fromColumn = normalizeDesignPlans(columnValue)
  return fromColumn.length > 0 ? fromColumn : extractPlansFromTags(tags)
}

/** PR 2 워커에 넘기는 정규화 플랜 목록(코드 + 정식 이름 + 힌트). */
export function designPlanWorkerList(codes: readonly string[]): { code: DesignPlanCode; label: string; fullLabel: string }[] {
  return normalizeDesignPlans(codes).map((code) => {
    const def = DESIGN_PLANS.find((p) => p.code === code)!
    return { code, label: def.label, fullLabel: def.fullLabel }
  })
}

/**
 * PostgREST/Postgres 에러가 "requested_plans 컬럼 없음"인지 판별.
 * 42703 = undefined_column, PGRST204 = schema cache에 없는 컬럼.
 */
export function isMissingRequestedPlansColumnError(error: unknown): boolean {
  if (!error) return false
  const e = error as { code?: string; message?: string; details?: string }
  const message = `${e.message ?? ''} ${e.details ?? ''}`
  if (!/requested_plans/i.test(message)) return false
  return e.code === '42703' || e.code === 'PGRST204' || /column/i.test(message)
}
