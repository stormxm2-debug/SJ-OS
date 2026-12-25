import {
  DESIGN_PLANS,
  normalizeDesignPlans,
  type DesignPlanCode
} from '../../../src/shared/insurance/designPlans'
import type {
  SimplifiedCode,
  UwClassWorkerPayload,
  UwRecommendedPlan
} from '../../../src/shared/insurance/healthClassClassifier'
import { SIMPLIFIED_CODES, type UnderwritingType } from './inputSchema'

/**
 * 설계 플랜 + 건강체/간편 등급 → 오마이매니저/bojang114 한장 보험료 비교 조회 프로필 매핑.
 *
 * ★ `mode` 는 한장 비교 SPA 의 `path` 파라미터 값이다(lifefire = 생명+손해 통합, fire = 손해보험).
 *   실제 화면에서 `lifefire` / `fire` 외 다른 값(예: life)이 쓰이는지는 아직 미검증 —
 *   화면 기록 후 이 표만 고치면 된다.
 * ★ `searchKeyword` 는 조회 화면 검색어의 **초기 매핑값**이다. 실제 상품명 검색 규칙을
 *   `npm run record` 로 확인한 뒤 조정한다(TODO).
 */

export type BojangMode = 'lifefire' | 'fire'

export const BOJANG_MODE_LABEL: Record<BojangMode, string> = {
  lifefire: '생명+손해 통합 비교(lifefire)',
  fire: '손해보험 비교(fire)'
}

export interface BojangPlanMapping {
  planCode: DesignPlanCode
  planLabel: string
  planFullLabel: string
  mode: BojangMode
  /** 간편심사가 아닐 때(표준체) 검색어 기본값 */
  baseKeyword: string
  note: string
}

/** 6개 플랜 → 한장 비교 모드·검색 키워드 매핑 표. */
export const BOJANG_PLAN_MAP: Record<DesignPlanCode, BojangPlanMapping> = {
  driver: {
    planCode: 'driver',
    planLabel: '운전자',
    planFullLabel: '운전자보험',
    mode: 'fire',
    baseKeyword: '운전자보험',
    note: '운전자보험은 손해보험사 상품 중심 — 손해보험(fire) 비교 경로'
  },
  comprehensive: {
    planCode: 'comprehensive',
    planLabel: '종합',
    planFullLabel: '종합건강보험',
    mode: 'lifefire',
    baseKeyword: '종합건강보험',
    note: '생명·손해 통합 비교 경로'
  },
  surgery: {
    planCode: 'surgery',
    planLabel: '수술비',
    planFullLabel: '수술비보험',
    mode: 'lifefire',
    baseKeyword: '수술비보험',
    note: '생명·손해 통합 비교 경로'
  },
  cancer: {
    planCode: 'cancer',
    planLabel: '암',
    planFullLabel: '암보험',
    mode: 'lifefire',
    baseKeyword: '암보험',
    note: '생명·손해 통합 비교 경로'
  },
  nursing: {
    planCode: 'nursing',
    planLabel: '간병',
    planFullLabel: '간병보험',
    mode: 'lifefire',
    baseKeyword: '간병보험',
    note: '생명·손해 통합 비교 경로'
  },
  dental: {
    planCode: 'dental',
    planLabel: '치아',
    planFullLabel: '치아보험',
    mode: 'lifefire',
    baseKeyword: '치아보험',
    note: '생명·손해 통합 비교 경로'
  }
}

export interface PlanLookupProfile {
  planCode: DesignPlanCode
  planLabel: string
  planFullLabel: string
  /** 한장 비교 SPA path 파라미터 (lifefire | fire) */
  mode: BojangMode
  /** 조회 화면 검색어 초기 매핑값 */
  searchKeyword: string
  underwritingType: UnderwritingType
  gradeLabel: string
  simplifiedCode: SimplifiedCode | null
  /** 간편심사 코드의 고지 기간(년) — 3.10.5→10, 3.5.5→5 … 표준체는 null */
  lookbackYears: number | null
  /** 자동 조회를 진행할지 — 사전심사·확인 필요(referral)/판정 보류(unknown)는 false */
  lookupRecommended: boolean
  notes: string[]
}

export interface BuildProfilesInput {
  underwritingType: UnderwritingType
  gradeLabel?: string
  recommendedPlan: UwRecommendedPlan
  simplifiedCode: SimplifiedCode | null
  requestedPlans: readonly string[]
}

/** 간편심사 코드에서 고지 기간(년) 추출 — '3.10.5' → 10, '3.5.5' → 5, '3.0.5' → 0(입원·수술 문항 없음), 표준체 → null. */
export function lookbackYearsFromCode(code: SimplifiedCode | null): number | null {
  if (!code) return null
  const n = Number(code.split('.')[1])
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** 플랜 코드 + 등급 → 보험료 비교 조회 프로필 배열(요청 순서·중복 제거는 normalizeDesignPlans 기준). */
export function buildLookupProfiles(input: BuildProfilesInput): PlanLookupProfile[] {
  const codes = normalizeDesignPlans(input.requestedPlans)
  const simplifiedCode =
    input.simplifiedCode && SIMPLIFIED_CODES.includes(input.simplifiedCode) ? input.simplifiedCode : null
  const isSimplified = input.underwritingType === 'simplified' && !!simplifiedCode
  const isStandard = input.underwritingType === 'standard'
  const lookupRecommended = isStandard || isSimplified
  const lookbackYears = lookbackYearsFromCode(simplifiedCode)
  const gradeLabel =
    input.gradeLabel ??
    (isStandard
      ? '건강체(표준체)'
      : isSimplified
        ? `간편심사 ${simplifiedCode}`
        : input.underwritingType === 'referral'
          ? '사전심사·확인 필요'
          : '판정 보류')

  return codes.map((code) => {
    const map = BOJANG_PLAN_MAP[code]
    const notes: string[] = [map.note]
    let searchKeyword = map.baseKeyword
    if (isSimplified && simplifiedCode) {
      searchKeyword = `${map.baseKeyword} 간편`
      notes.push(
        lookbackYears === 0
          ? `간편심사 ${simplifiedCode} (입원·수술 문항 없음) 기준 검색어 — 실제 상품명 규칙은 화면 기록 후 조정`
          : `간편심사 ${simplifiedCode} (고지 ${lookbackYears ?? '?'}년) 기준 검색어 — 실제 상품명 규칙은 화면 기록 후 조정`
      )
    } else if (isStandard) {
      notes.push('표준체(건강체) 기준 검색어 — 실제 상품명 규칙은 화면 기록 후 조정')
    } else if (input.underwritingType === 'referral') {
      notes.push('사전심사·확인 필요(referral) — 자동 보험료 조회를 보류합니다. 사람이 인수 확인 후 진행하세요.')
    } else {
      notes.push('판정 보류(unknown) — 입력이 부족해 자동 조회를 보류합니다.')
    }
    return {
      planCode: code,
      planLabel: map.planLabel,
      planFullLabel: map.planFullLabel,
      mode: map.mode,
      searchKeyword,
      underwritingType: input.underwritingType,
      gradeLabel,
      simplifiedCode: isSimplified ? simplifiedCode : null,
      lookbackYears: isSimplified ? lookbackYears : null,
      lookupRecommended,
      notes
    }
  })
}

/** PR #1 워커 페이로드에서 바로 프로필 만들기. */
export function buildProfilesFromPayload(payload: UwClassWorkerPayload): PlanLookupProfile[] {
  return buildLookupProfiles({
    underwritingType: payload.underwritingType,
    gradeLabel: payload.gradeLabel,
    recommendedPlan: payload.recommendedPlan,
    simplifiedCode: payload.simplifiedCode,
    requestedPlans: payload.requestedPlans
  })
}

/** CLI 로그용 한 줄 요약. */
export function summarizeProfiles(profiles: readonly PlanLookupProfile[]): string[] {
  if (profiles.length === 0) return ['(조회 프로필 없음)']
  return profiles.map((p, i) => {
    const flags = [
      `mode=${p.mode}(${BOJANG_MODE_LABEL[p.mode]})`,
      `검색어="${p.searchKeyword}"`,
      `등급=${p.gradeLabel}`,
      p.simplifiedCode ? `간편=${p.simplifiedCode}·고지${p.lookbackYears}년` : '간편=해당없음',
      p.lookupRecommended ? '자동조회=진행' : '자동조회=보류'
    ]
    return `${i + 1}) ${p.planFullLabel} [${p.planCode}] — ${flags.join(' · ')}`
  })
}

/** 플랜 정의 순서(ALL_PLANS) — 테스트·문서용. */
export const ALL_PLAN_CODES: DesignPlanCode[] = DESIGN_PLANS.map((p) => p.code)
