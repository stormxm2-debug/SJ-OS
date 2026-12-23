import { normalizeCoverageName } from '../claim-finder/adapters'
import { normalizeInsurerName } from '@shared/insurance/insurerName'
import type { ClaimExpertResult } from './claimExpertService'

/**
 * 청구비서 "정밀 분석" 결과(ClaimExpertResult.companies[].items[])를 담보 유형(7버킷)으로 묶어
 * "어느 보험사에 어떤 담보를 청구하면 되는지"를 한눈에 보여 주는 추천 카드용 순수 함수.
 *
 * - 담보명 분류는 기존 `normalizeCoverageName`(adapters) 을 그대로 재사용한다.
 * - 보험사명은 `normalizeInsurerName` 키로 합친다(삼성화재해상보험(주) ↔ 삼성화재).
 * - 금액이 0 이하이거나 숫자가 아니면 '확인 필요'로 표시하고 합계에서 뺀다.
 * - 서버·DOM 의존 없음(테스트 가능).
 */

export type CoverageBucket = '실비(실손)' | '수술비' | '입원일당' | '간병인' | '통원' | '진단비' | '기타'

/** 화면에 보여 주는 순서(추천 카드 섹션 순서). */
export const COVERAGE_BUCKET_ORDER: CoverageBucket[] = [
  '실비(실손)',
  '수술비',
  '입원일당',
  '간병인',
  '통원',
  '진단비',
  '기타'
]

/**
 * 담보명 → 7버킷 분류. 우선순위:
 *  간병인(간호간병·1인실·상급종합병원 포함) → 입원일당 → 수술비 → 진단비 → 실비(실손, 통원의료비 포함) → 통원 → 기타
 */
const BUCKET_RULES: { bucket: CoverageBucket; re: RegExp }[] = [
  { bucket: '간병인', re: /(간병인|간호간병|간병|1인실|입원실|병실|상급종합병원)/ },
  { bucket: '입원일당', re: /(입원일당|입원비|입원급여금|질병입원|상해입원|입원\d*일)/ },
  { bucket: '수술비', re: /(수술비|수술급여금|수술자금|수술|\d+종수술)/ },
  { bucket: '진단비', re: /(진단비|진단금|진단급여금|진단|암진단|유사암|뇌|심장|심혈관|급성심근|뇌졸중|뇌출혈)/ },
  { bucket: '실비(실손)', re: /(실손|실비|의료비|비급여)/ },
  { bucket: '통원', re: /(통원|외래)/ }
]

export function coverageBucketOf(name: unknown): CoverageBucket {
  const n = normalizeCoverageName(name)
  if (!n) return '기타'
  for (const rule of BUCKET_RULES) {
    if (rule.re.test(n)) return rule.bucket
  }
  return '기타'
}

export interface ClaimRecommendationItem {
  coverage: string
  /** 원 단위 금액(숫자가 아니면 0). */
  amount: number
  /** 금액이 0 이하 → '확인 필요' 표시, 합계 제외. */
  needsCheck: boolean
  calc?: string
  basisSource?: string
}

export interface InsurerRecommendation {
  /** 대표 표시 이름(처음 나온 원문 보험사명에서 법인 표기만 정리). */
  name: string
  /** normalizeInsurerName 비교 키(병합 기준). */
  key: string
  items: ClaimRecommendationItem[]
  /** 금액이 양수인 항목의 합계. */
  subtotal: number
  /** '확인 필요'(금액 0 이하) 항목이 하나라도 있는지. */
  needsCheck: boolean
}

export interface BucketRecommendation {
  bucket: CoverageBucket
  label: CoverageBucket
  insurers: InsurerRecommendation[]
  /** 이 버킷의 금액 합계(확인 필요 제외). */
  total: number
  itemCount: number
  /** 확인 필요 항목 수. */
  needsCheckCount: number
}

function toWon(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^\d.-]/g, ''))
    return Number.isFinite(n) ? Math.round(n) : 0
  }
  return 0
}

function insurerKeyOf(name: string): string {
  return normalizeInsurerName(name) || name.replace(/\s+/g, '')
}

/** 보험사 추천·청구 완료 체크의 정규화 키(삼성화재해상보험(주) ↔ 삼성화재). */
export function insurerRecommendationKey(name: string): string {
  return insurerKeyOf(String(name ?? ''))
}

/** 화면 표시용 보험사 이름 — 법인 표기((주)·㈜·주식회사)만 정리한다(병합 키는 normalizeInsurerName 그대로). */
export function cleanInsurerDisplayName(name: string): string {
  const raw = String(name ?? '').trim()
  const cleaned = raw
    .replace(/\(주\)|㈜|주식회사|유한회사|유한책임회사/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || raw
}

export interface RecommendationCompanyInput {
  name: string
  items?: { coverage: string; amount?: number | string; calc?: string; basisSource?: string }[]
}

/**
 * 분석 결과 → 버킷별 추천(버킷 → 보험사 → 담보 항목).
 * 항목이 하나도 없으면 빈 배열.
 */
export function buildClaimRecommendations(
  result: ClaimExpertResult | null | undefined
): BucketRecommendation[] {
  return buildClaimRecommendationsFromCompanies(result?.companies as RecommendationCompanyInput[] | undefined)
}

/**
 * 회사별·담보별 예상 금액 목록만으로 추천을 만든다 — ③ 청구서 Step 4 가 공용 저장소의
 * `analysisCompanies` 로 같은 추천 카드를 다시 그릴 때 쓴다.
 */
export function buildClaimRecommendationsFromCompanies(
  companies: RecommendationCompanyInput[] | null | undefined
): BucketRecommendation[] {
  if (!Array.isArray(companies)) return []
  const byBucket = new Map<CoverageBucket, Map<string, InsurerRecommendation>>()

  for (const company of companies) {
    const rawName = String(company?.name ?? '').trim()
    if (!rawName) continue
    const key = insurerKeyOf(rawName)
    for (const item of company.items ?? []) {
      const coverage = String(item?.coverage ?? '').trim()
      if (!coverage) continue
      const bucket = coverageBucketOf(coverage)
      const amount = toWon(item?.amount)
      const needsCheck = amount <= 0
      let insurers = byBucket.get(bucket)
      if (!insurers) {
        insurers = new Map()
        byBucket.set(bucket, insurers)
      }
      let insurer = insurers.get(key)
      if (!insurer) {
        insurer = { name: cleanInsurerDisplayName(rawName), key, items: [], subtotal: 0, needsCheck: false }
        insurers.set(key, insurer)
      }
      insurer.items.push({
        coverage,
        amount,
        needsCheck,
        calc: item?.calc,
        basisSource: item?.basisSource
      })
      if (needsCheck) insurer.needsCheck = true
      else insurer.subtotal += amount
    }
  }

  const out: BucketRecommendation[] = []
  for (const bucket of COVERAGE_BUCKET_ORDER) {
    const insurers = byBucket.get(bucket)
    if (!insurers || insurers.size === 0) continue
    // 금액이 큰 보험사를 먼저 보여 준다(같으면 먼저 나온 순서 유지 — 안정 정렬).
    const list = [...insurers.values()].sort((a, b) => b.subtotal - a.subtotal)
    let total = 0
    let itemCount = 0
    let needsCheckCount = 0
    for (const ins of list) {
      total += ins.subtotal
      itemCount += ins.items.length
      needsCheckCount += ins.items.filter((i) => i.needsCheck).length
    }
    out.push({ bucket, label: bucket, insurers: list, total, itemCount, needsCheckCount })
  }
  return out
}

/** 추천에 등장한 보험사 표시 이름 — 정규화 키로 중복 제거, 처음 나온 순서 유지. */
export function recommendedInsurerNames(recs: BucketRecommendation[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const rec of recs ?? []) {
    for (const ins of rec.insurers ?? []) {
      const key = ins.key || insurerKeyOf(ins.name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(ins.name)
    }
  }
  return out
}

/** 추천 보험사 표시명 → 같은 회사로 보이는 후보 보험사명들(정규화 키 일치). */
export function matchingInsurerNames(insurerName: string, candidates: string[]): string[] {
  const key = insurerKeyOf(insurerName)
  if (!key) return []
  return (candidates ?? []).filter((c) => c === insurerName || insurerKeyOf(c) === key)
}

/** 원 단위 금액 표시 — 123,000원 */
export function formatWonAmount(amount: number): string {
  const n = Number.isFinite(amount) ? Math.round(amount) : 0
  return `${n.toLocaleString('ko-KR')}원`
}
