/**
 * SJ CLAIM FINDER — 어댑터: 기존 SJ-OS 데이터를 규칙 엔진 입력(정규화 포맷)으로 변환.
 *
 * 설계:
 *  - 엔진(claimRules)은 순수하게 유지하고, 여기서 "기존 저장 구조 → 엔진 입력"만 변환한다.
 *  - 무거운 모듈(pdfjs/supabase 등)을 import 하지 않도록 **구조적(duck-typed) 입력**만 받는다
 *    → UI가 실제 객체를 넘기면 구조가 호환되고, 어댑터는 단독으로 테스트 가능.
 *  - 실제 HIRA/KB 필드를 "추측"하지 않는다: 코드에서 실제로 쓰이는(재확인된) 필드명만 매핑하고,
 *    없으면 null/미확인으로 둔다. 잘못된 JSON/PDF 입력은 건너뛰고 warnings 로 남긴다.
 */

import type { Contract, Coverage, CoverageCategory, SourceRef, TreatmentEvent } from './claimRules'
import { looksSurgery } from '../health-record/summarize'

/** 안전한 숫자화(원 단위). 콤마/문자 제거. 실패 시 undefined. */
const toNum = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^\d.-]/g, ''))
    if (Number.isFinite(n) && v.replace(/[^\d]/g, '') !== '') return n
  }
  return undefined
}
const toYmd = (v: unknown): string | undefined => {
  const d = String(v ?? '').replace(/[^\d]/g, '')
  return d.length === 8 ? d : undefined
}
const str = (v: unknown): string | undefined => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s ? s : undefined
}

// ─────────────────────────────────────────────────────────────────────────────
// 1) 건강기록(CODEF 진료/투약 JSON) → TreatmentEvent[]
//    코드에서 실제 렌더링되는 섹션/필드명만 사용(도메인 맵 기준). 없으면 미확인(null).
// ─────────────────────────────────────────────────────────────────────────────

const TREAT_LIST_KEYS = [
  'resBasicTreatList',
  'resDetailTreatList',
  'resPrescribeDrugList',
  'resList',
  'resTreatmentList',
  'resPrescribeList',
  'resOperationList'
]

/** 응답(data)에서 레코드 배열들을 모은다(여러 섹션). 배열 자체면 그대로. */
function collectRecordArrays(result: unknown): { key: string; rows: Record<string, unknown>[] }[] {
  if (Array.isArray(result)) return [{ key: 'data', rows: result as Record<string, unknown>[] }]
  if (result && typeof result === 'object') {
    const out: { key: string; rows: Record<string, unknown>[] }[] = []
    const obj = result as Record<string, unknown>
    for (const k of TREAT_LIST_KEYS) {
      if (Array.isArray(obj[k])) out.push({ key: k, rows: obj[k] as Record<string, unknown>[] })
    }
    if (out.length === 0) {
      // 알려진 키가 없으면 첫 배열 속성을 시도(방어적).
      for (const [k, v] of Object.entries(obj)) if (Array.isArray(v)) out.push({ key: k, rows: v as Record<string, unknown>[] })
    }
    return out
  }
  return []
}

const firstOf = (r: Record<string, unknown>, keys: string[]): unknown => {
  for (const k of keys) if (r[k] != null && r[k] !== '') return r[k]
  return undefined
}

/** 처치·수술명 필드(CODEF/공단 조회 결과). */
const PROCEDURE_NAME_KEYS = ['resOperationName', 'resSurgeryName', 'resTreatMeaning']
/** 세부 진료·치료(하이픈 mapHyphenResult 는 처치명을 resCodeName 으로 준다). */
const DETAIL_PROCEDURE_KEYS = ['resCodeName']

/** 건강기록 결과 → 진료 이벤트. fileHash(업로드 원본) 또는 요청 id를 provenance 로. */
export function treatmentsFromHealthRecordResult(
  result: unknown,
  opts?: { fileHash?: string; requestId?: string }
): { events: TreatmentEvent[]; warnings: string[] } {
  const warnings: string[] = []
  const sections = collectRecordArrays(result)
  if (sections.length === 0) {
    if (result != null) warnings.push('건강기록 결과에서 진료 레코드 배열을 찾지 못했습니다(형식 미확인).')
    return { events: [], warnings }
  }
  const events: TreatmentEvent[] = []
  let idx = 0
  for (const section of sections) {
    for (let i = 0; i < section.rows.length; i++) {
      const r = section.rows[i]
      if (!r || typeof r !== 'object') {
        warnings.push(`레코드 형식 오류(${section.key}[${i}]) — 건너뜀.`)
        continue
      }
      const date = toYmd(firstOf(r, ['resTreatStartDate', 'resTreatDate', 'resDate', 'commStartDate']))
      if (!date) {
        warnings.push(`진료일 누락/형식오류(${section.key}[${i}]) — 제외.`)
        continue
      }
      idx += 1
      const diagnosis = str(firstOf(r, ['resDiseaseName', 'resSickName', 'resDisease']))
      // 처치·수술명 — 명시 필드 우선. 세부 진료내역(resCodeName)은 하이픈 간편인증 결과의 처치명 자리라
      // '수술로 보이는 이름'만 수술·처치명으로 인정한다(초음파·물리치료·검사 같은 단순 처치는 제외 → 수술 오탐 방지).
      const explicitProcedure = str(firstOf(r, PROCEDURE_NAME_KEYS))
      const detailName = str(firstOf(r, DETAIL_PROCEDURE_KEYS))
      const procedure = explicitProcedure ?? (detailName && looksSurgery(detailName, '') ? detailName : undefined)
      const source: SourceRef = {
        kind: 'health_record_json',
        jsonPath: `${section.key}[${i}]`,
        fileHash: opts?.fileHash,
        note: opts?.requestId ? `requestId=${opts.requestId}` : undefined
      }
      events.push({
        id: `t-${idx}`,
        date,
        institution: str(firstOf(r, ['resHospitalName', 'resPharmacyName', 'resOrgName'])),
        treatType: str(firstOf(r, ['resTreatType', 'resType', 'resTreatForm'])),
        visitDays: toNum(firstOf(r, ['resVisitDays'])),
        // 공단 자료의 입원일수는 참고값으로만 매핑하고, 입원 '확정'은 별도 증빙(inpatientVerified)으로 한다.
        admissionDays: toNum(firstOf(r, ['resAdmissionDays', 'resHospitalizationDays'])) ?? null,
        inpatientVerified: false,
        prescribeDays: toNum(firstOf(r, ['resTotalDosingdays', 'resPrescribeDays', 'resMedicationDays'])),
        prescribeCnt: toNum(firstOf(r, ['resPrescribeCnt'])),
        deductibleAmt: toNum(firstOf(r, ['resDeductibleAmt', 'resSelfPay'])),
        publicCharge: toNum(firstOf(r, ['resPublicCharge'])),
        diagnosisName: diagnosis ?? null,
        procedureName: procedure ?? null,
        surgeryVerified: false, // 이름만으로 수술 인정하지 않음 — 검증은 별도 증빙으로.
        source,
        raw: r
      })
    }
  }
  if (events.length === 0) warnings.push('유효한 진료 이벤트가 없습니다(날짜 기준 전부 제외).')
  return { events, warnings }
}

/**
 * 발굴 후보의 보험사 표기 정리 — 보장분석(수기)은 보유 보험사를 "삼성화재, 현대해상" 처럼 한 문자열로
 * 합쳐 두고, 증권·보장분석에서 보험사를 못 읽으면 '보험사 미지정'/'보유 보험(미지정)' 자리표시를 쓴다.
 * ③ 청구서 보험사 칸에 그대로 넣을 수 있게 쉼표로 나누고 자리표시는 뺀다.
 */
export function splitInsurerNames(raw: unknown): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of String(raw ?? '').split(/[,\n/]/)) {
    const name = part.trim()
    if (!name || /미지정/.test(name)) continue
    const key = name.replace(/\s+/g, '')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// 2) 담보명 → 카테고리 (청구 규칙용 보수적 분류)
//    ※ coverageMix.MIX_KEYS 가 더 풍부하나 무거운 의존을 피해 청구에 필요한 핵심만 둔다.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 담보명 공통 표기 정규화 — 공백·가운데점(·ㆍ・)·괄호·기호 제거.
 *  - '질병·상해 수술비' ↔ '질병수술비' 처럼 같은 뜻의 변형을 같게 만든다.
 *  - '질병·상해'처럼 두 원인이 함께 적힌 표기는 '질병'으로 정규화한다(질병 단독 조항과 대조 가능).
 */
export function normalizeCoverageName(name: unknown): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/(?:질병|상해)\s*[\-·ㆍ・,/&]\s*(?:및\s*)?(?:질병|상해)/g, '질병')
    .replace(/질병\s*및\s*상해/g, '질병')
    .replace(/[\s·ㆍ・\-_/\\()[\]{}<>「」『』【】,，.~!@#$%^&*+=:;'"`]/g, '')
    .replace(/[^0-9a-z가-힣]/g, '')
}

export function coverageCategoryOf(name: string): CoverageCategory {
  const n = normalizeCoverageName(name)
  if (!n) return 'unknown'
  // 실손(실비·의료비)만 — 단독 '급여'는 제외한다(수술급여금·진단급여금·입원급여금 오분류 방지).
  if (/(실손|실비|의료비|비급여)/.test(n)) return 'actual_loss'
  // 입원일당 계열 — 간병인·간호간병·1인실/입원실료 포함.
  if (/(입원일당|입원비|입원급여금|질병입원|상해입원|입원\d*일|간병인|간호간병|간병|1인실|입원실|병실|상급종합병원)/.test(n)) return 'hospitalization_daily'
  if (/(수술비|수술급여금|수술자금|\d+종수술)/.test(n)) return 'surgery'
  if (/(진단비|진단금|진단급여금|암진단|뇌|심장|심혈관|급성심근|뇌졸중|뇌출혈)/.test(n)) return 'diagnosis'
  return 'other'
}

/**
 * 담보명 기반 기본 중복 합산 방지 그룹.
 *  - 같은 사건(진료 1건)에서 동시에 받을 수 없거나 대체 관계인 담보를 한 그룹으로 묶어
 *    합계가 과대 계상되지 않게 한다(그룹 내 최대 1건만 합산 — claimRules.sumConfirmedAmounts).
 *  - 입원일당·간병인·간호간병·1인실(병원종류별)은 같은 입원 사건이므로 한 그룹.
 *  - 수술비(질병/상해·종별)는 같은 수술 사건이므로 한 그룹.
 *  - CI(암·뇌·심장·선지급 등) 진단비는 한 그룹.
 */
export function defaultDedupeGroupOf(name: string, category?: CoverageCategory): string | null {
  const cat = category ?? coverageCategoryOf(name)
  const n = normalizeCoverageName(name)
  if (cat === 'hospitalization_daily') return 'HOSPITAL_DAILY'
  if (cat === 'surgery') return 'SURGERY'
  if (cat === 'diagnosis') {
    if (/(ci|암|뇌|심장|심혈관|급성심근|뇌졸중|뇌출혈|선지급|중대한질병)/.test(n)) return 'CI'
  }
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// 3) 보장분석(기존 CoverageAnalysis 구조) → Contract[]
//    구조적 입력만 받는다(coverageAnalysis.ts 를 import 하지 않음).
// ─────────────────────────────────────────────────────────────────────────────

interface HeldPolicyLike {
  id?: string
  insurer?: string
  product?: string
  ptype?: string
  monthly?: number
}
interface CoverageRowLike {
  key?: string
  label?: string
  unit?: string // 'amount' | 'daily' | 'yn'
  current?: number
  recommended?: number
}
interface CoverageAnalysisLike {
  id?: string
  policies?: HeldPolicyLike[]
  coverages?: CoverageRowLike[]
}

/**
 * CoverageAnalysis → Contract[]. 보장분석은 "표준 담보 보유금액(current)" 그리드라
 * 계약↔담보가 1:1로 분리돼 있지 않다. 따라서 보유 보험사들을 하나의 '보유계약' 묶음으로,
 * current>0 인 표준 담보를 Coverage 로 올린다(약관 미연결 → 규칙상 NEED_DOCUMENTS).
 * contractDate/약관이 없으므로 대부분 '서류 필요'로 떨어지는 것이 정상(보수적).
 */
export function contractsFromCoverageAnalysis(
  analysis: CoverageAnalysisLike | null | undefined
): { contracts: Contract[]; warnings: string[] } {
  const warnings: string[] = []
  if (!analysis || typeof analysis !== 'object') return { contracts: [], warnings: ['보장분석 데이터가 없습니다.'] }
  const policies = Array.isArray(analysis.policies) ? analysis.policies : []
  const rows = Array.isArray(analysis.coverages) ? analysis.coverages : []
  const insurer = policies.map((p) => str(p?.insurer)).filter(Boolean).join(', ') || '보유 보험(미지정)'
  const source: SourceRef = { kind: 'coverage_pdf', note: `coverage-analysis:${str(analysis.id) ?? '-'}` }

  const coverages: Coverage[] = []
  let i = 0
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const current = toNum(row.current) ?? 0
    if (current <= 0) continue // 보유하지 않은(0) 표준 담보는 제외
    i += 1
    const label = str(row.label) ?? str(row.key) ?? `담보${i}`
    const category = coverageCategoryOf(label)
    coverages.push({
      id: `cov-ca-${i}`,
      contractId: 'contract-ca',
      name: label,
      category,
      subscribedAmount: current, // ※ 가입금액 ≈ (실제 지급액 아님)
      clauseId: null, // 약관 미연결 → 규칙에서 NEED_DOCUMENTS
      clauseVersion: null,
      startDate: null,
      endDate: null,
      waitingDays: null,
      limitAmount: null,
      limitDays: null,
      perDayAmount: null,
      verifiedPayoutAmount: null,
      dedupeGroup: defaultDedupeGroupOf(label, category),
      source
    })
  }
  if (coverages.length === 0) warnings.push('보장분석에 보유(현재 금액>0) 담보가 없습니다.')
  const contracts: Contract[] = coverages.length
    ? [{ id: 'contract-ca', insurer, productName: policies.map((p) => str(p?.product)).filter(Boolean).join(', ') || undefined, contractDate: null, coverages, source }]
    : []
  return { contracts, warnings }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3-2) 보장분석표 저장본(coverage_ba_analyses · SavedBAAnalysis) → Contract[]
//    보장분석표(이전→이후) 화면이 고객에 저장한 "기존 보험"(kind='before') 문서를
//    보험금 발굴의 가입 담보로 변환한다. 제안서(after)는 아직 가입 전이므로 제외.
// ─────────────────────────────────────────────────────────────────────────────

interface BADocItemLike {
  category?: string
  label?: string
  amountText?: string
  amountManwon?: number | null
  premium?: number | null
}
interface BADocLike {
  id?: string
  fileName?: string
  kind?: string
  insurer?: string | null
  product?: string | null
  monthlyPremium?: number | null
  paidUp?: boolean
  contractDate?: string | null
  items?: BADocItemLike[]
}
export interface SavedBAAnalysisLike {
  id?: string
  customerName?: string
  docs?: BADocLike[]
}

/** 보장분석표 카테고리 → 청구 규칙 카테고리 (담보명만으로 분류가 안 될 때 보조). */
const BA_CATEGORY_MAP: Record<string, CoverageCategory> = {
  암진단: 'diagnosis',
  유사암: 'diagnosis',
  항암치료: 'diagnosis',
  뇌혈관진단: 'diagnosis',
  심장진단: 'diagnosis',
  입원비: 'hospitalization_daily',
  수술비: 'surgery',
  암수술입원: 'surgery',
  상해골절: 'surgery',
  실손의료비: 'actual_loss'
}

/**
 * 보장분석표 저장본(SavedBAAnalysis) → Contract[] (기존 보험 문서 = kind 'before'만).
 *  - 문서 1건(증권 1건) = 계약 1건. 담보 금액은 만원 단위(amountManwon) → 원으로 환산.
 *  - 약관·지급액은 연결 전이므로 clauseId·verifiedPayoutAmount 는 null (보수적).
 */
export function contractsFromBAAnalysis(
  analysis: SavedBAAnalysisLike | null | undefined
): { contracts: Contract[]; warnings: string[] } {
  const warnings: string[] = []
  if (!analysis || typeof analysis !== 'object') return { contracts: [], warnings: ['보장분석표 저장본 데이터가 없습니다.'] }
  const docs = Array.isArray(analysis.docs) ? analysis.docs : []
  if (docs.length === 0) return { contracts: [], warnings: ['보장분석표 저장본에 문서가 없습니다.'] }
  // 보험금 발굴의 "보유 담보"는 기존 보험(이전) — 제안서(이후)는 미가입이므로 제외한다.
  const held = docs.filter((d) => d && typeof d === 'object' && d.kind !== 'after')
  if (held.length === 0) {
    warnings.push('보장분석표 저장본에 기존(이전) 보험 문서가 없어 가입 담보로 쓰지 않았습니다(제안서는 미가입).')
    return { contracts: [], warnings }
  }
  const aid = str(analysis.id) ?? 'x'
  const contracts: Contract[] = []
  let ci = 0
  let missingStart = 0
  for (const doc of held) {
    const items = Array.isArray(doc.items) ? doc.items : []
    if (items.length === 0) continue
    ci += 1
    const docId = str(doc.id) ?? String(ci)
    const contractId = `contract-ba-${aid}-${docId}`
    const source: SourceRef = { kind: 'coverage_pdf', note: `ba-analysis:${aid}/${docId}` }
    const start = toYmd(doc.contractDate) ?? null
    const coverages: Coverage[] = []
    let i = 0
    for (const it of items) {
      const name = str(it?.label) ?? str(it?.category)
      if (!name) continue
      i += 1
      let category = coverageCategoryOf(name)
      if (category === 'unknown' || category === 'other') {
        const mapped = BA_CATEGORY_MAP[str(it?.category) ?? '']
        if (mapped) category = mapped
      }
      const manwon = toNum(it?.amountManwon)
      const subscribed = manwon != null && manwon > 0 ? Math.round(manwon * 10000) : null
      coverages.push({
        id: `cov-ba-${aid}-${docId}-${i}`,
        contractId,
        name,
        category,
        subscribedAmount: subscribed, // ※ 가입금액 ≈ (실제 지급액 아님)
        clauseId: null, // 약관 연결 전 → 규칙에서 NEED_DOCUMENTS
        clauseVersion: null,
        startDate: start,
        endDate: null,
        waitingDays: null,
        limitAmount: null,
        limitDays: null,
        perDayAmount: null,
        verifiedPayoutAmount: null,
        dedupeGroup: defaultDedupeGroupOf(name, category),
        source
      })
    }
    if (coverages.length === 0) continue
    if (!start) missingStart += 1
    contracts.push({
      id: contractId,
      insurer: str(doc.insurer) ?? '보험사 미지정',
      productName: str(doc.product),
      contractDate: start,
      coverages,
      source
    })
  }
  if (missingStart > 0) warnings.push(`보장분석표 기존 보험 ${missingStart}건 계약일 미확인 — 보장개시 확인 필요.`)
  if (contracts.length === 0) warnings.push('보장분석표 저장본에 담보가 있는 기존 보험 문서가 없습니다.')
  return { contracts, warnings }
}

/** 증권 보관함(AI 담보 판독 저장분) → 계약. 증권 1건 = 계약 1건. */
export interface VaultPolicyLike {
  id: string
  insurer?: string | null
  product?: string | null
  policyDate?: string | null
  extracted?: {
    insurer?: string | null
    productName?: string | null
    contractDate?: string | null
    coverages?: { name?: string | null; amount?: number | null; endDate?: string | null; renewal?: boolean; perDay?: boolean }[]
  } | null
}

export function contractsFromVaultPolicies(policies: VaultPolicyLike[]): { contracts: Contract[]; warnings: string[] } {
  const warnings: string[] = []
  const contracts: Contract[] = []
  for (const p of policies) {
    const ex = p.extracted
    if (!ex || !Array.isArray(ex.coverages) || ex.coverages.length === 0) continue
    const contractId = `contract-vault-${p.id}`
    const source: SourceRef = { kind: 'coverage_pdf', note: `policy-vault:${p.id}` }
    // 보장개시일: 보관함에 저장된 계약일 우선, 없으면 판독된 계약일. 형식은 규칙 엔진의 YYYYMMDD.
    const start = toYmd(p.policyDate) ?? toYmd(ex.contractDate) ?? null
    const coverages: Coverage[] = []
    let i = 0
    for (const c of ex.coverages) {
      const name = str(c?.name)
      if (!name) continue
      i += 1
      const amount = toNum(c?.amount)
      const category = coverageCategoryOf(name)
      coverages.push({
        id: `cov-vault-${p.id}-${i}`,
        contractId,
        name,
        category,
        subscribedAmount: c?.perDay ? null : (amount ?? null), // ※ 가입금액(지급액 아님)
        perDaySubscribedAmount: c?.perDay ? (amount ?? null) : null, // 일당 가입금액 — 약관이 일당 지급을 확인해야 사용
        clauseId: null, // 약관 연결 전 → attachPolicyTerms 에서 매칭
        clauseVersion: null,
        startDate: start,
        endDate: toYmd(c?.endDate) ?? null,
        waitingDays: null, // 면책기간은 약관/증권 확인 필요(추정하지 않음)
        limitAmount: null,
        limitDays: null,
        perDayAmount: null, // 일당은 약관 검증값만 — 판독 금액은 참고로 이름에만 남는다
        verifiedPayoutAmount: null,
        renewalType: c?.renewal ? '갱신형' : null,
        dedupeGroup: defaultDedupeGroupOf(name, category),
        source
      })
    }
    if (coverages.length === 0) continue
    if (!start) warnings.push(`증권(${str(p.insurer) ?? str(ex.insurer) ?? p.id}) 계약일 미확인 — 보장개시 확인 필요.`)
    contracts.push({
      id: contractId,
      insurer: str(p.insurer) ?? str(ex.insurer) ?? '보험사 미지정',
      productName: str(p.product) ?? str(ex.productName),
      contractDate: start,
      coverages,
      source
    })
  }
  return { contracts, warnings }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4) 약관(PolicyTerm) 연결 — 보험사+담보명 매칭 시 clauseId 부여.
//    payRule 은 자유 텍스트라 "지급액 숫자"로 신뢰 파싱하지 않는다(verifiedPayoutAmount=null 유지).
// ─────────────────────────────────────────────────────────────────────────────

interface TermsClauseLike {
  coverage?: string
  clause?: string
  payRule?: string
  exclusions?: string | null
  // ── 구조화 값 (terms-structure 판독분, 없으면 null — 자유텍스트 payRule 은 숫자로 신뢰하지 않는다)
  kind?: string | null // 진단|수술|입원일당|실손|기타
  waitingDays?: number | null
  reductionDays?: number | null
  reductionPercent?: number | null // 감액 기간 지급률(50 = 50%)
  payoutRatio?: number | null // 가입금액 대비 지급 비율(1 = 100%) — 정액 진단·수술
  limitDays?: number | null // 일당 일수 한도
}
interface PolicyTermLike {
  id?: string
  insurer?: string
  productName?: string
  versionNote?: string
  summary?: { clauses?: TermsClauseLike[]; source?: string }
}

const norm = (s: unknown): string => String(s ?? '').replace(/\s/g, '').toLowerCase()
/** 담보명·약관 조항 비교용 키 — 가운데점·기호·괄호 제거 공통 정규화. */
const coverageKey = (s: unknown): string => normalizeCoverageName(s)
const insurerKey = (s: unknown): string => norm(s).replace(/(손해보험|화재해상|화재|해상|생명보험|생명|보험|주식회사|\(주\))/g, '')
/** 상품명 비교용 키 — 괄호·기호·공백·흔한 꼬리말 제거. */
const productKey = (s: unknown): string =>
  norm(s)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/무배당|\(무\)|갱신형|세만기형|연만기갱신형|해약환급금미지급형|간편심사형|[^0-9a-z가-힣]/g, '')
/** 약관 상품과 계약 상품이 같은 상품인지 (한쪽이 다른 쪽을 포함, 최소 6글자). */
export function sameProduct(termProduct: unknown, contractProduct: unknown): boolean {
  const a = productKey(termProduct)
  const b = productKey(contractProduct)
  if (a.length < 6 || b.length < 6) return false
  return a.includes(b) || b.includes(a)
}
const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * 약관 목록으로 계약의 담보에 조항 참조를 연결.
 *  - 같은 보험사 약관만 (보험사 미지정 계약은 보험사 무관 매칭 — 기존 동작 유지)
 *  - 웹 수집 요약(source=web)은 약관 원문이 아니므로 연결하지 않는다(참고용)
 *  - 구조화 값이 있으면 면책기간·감액·일수한도를 담보에 넣고, 정액 지급비율 × 가입금액으로
 *    지급액을 정한다. 자유텍스트 payRule 은 숫자로 쓰지 않는다.
 */
export function attachPolicyTerms(
  contracts: Contract[],
  terms: PolicyTermLike[] | null | undefined
): { contracts: Contract[]; matched: number; warnings: string[] } {
  const warnings: string[] = []
  const all = Array.isArray(terms) ? terms : []
  const list = all.filter((t) => t?.summary?.source !== 'web')
  if (all.length > list.length) warnings.push(`웹 수집 약관 요약 ${all.length - list.length}건은 원문이 아니어서 연결하지 않았습니다(참고용).`)
  if (list.length === 0) return { contracts, matched: 0, warnings: [...warnings, '연결할 약관이 없습니다(약관 미등록).'] }
  let matched = 0
  const out = contracts.map((c) => {
    const ck = insurerKey(c.insurer)
    const unknownInsurer = !ck || /미지정/.test(c.insurer)
    const sameInsurer = list.filter((t) => unknownInsurer || (insurerKey(t.insurer) && (insurerKey(t.insurer).includes(ck) || ck.includes(insurerKey(t.insurer)))))
    // 상품명을 아는 계약은 '같은 상품' 약관만 — 같은 보험사라도 상품·판매시기마다 면책·감액이 다르다.
    const candidates = c.productName ? sameInsurer.filter((t) => sameProduct(t.productName, c.productName)) : sameInsurer
    if (c.productName && sameInsurer.length > 0 && candidates.length === 0) {
      warnings.push(`${c.insurer} 「${c.productName}」 상품 약관이 보관함에 없습니다(같은 보험사 다른 상품 약관은 적용하지 않음).`)
    }
    return {
      ...c,
      coverages: c.coverages.map((cov) => {
        const covN = coverageKey(cov.name)
        for (const term of candidates) {
          const clauses = Array.isArray(term?.summary?.clauses) ? (term!.summary!.clauses as TermsClauseLike[]) : []
          const hit = clauses.find((cl) => {
            const cn = coverageKey(cl?.coverage)
            return cn && covN && (covN.includes(cn) || cn.includes(covN))
          })
          if (!hit) continue
          matched += 1
          const next: Coverage = {
            ...cov,
            clauseId: str(term.id) ?? 'term',
            clauseVersion: str(term.versionNote) ?? null,
            source: { ...cov.source, note: `${cov.source.note ?? ''} +terms:${str(term.id) ?? ''}` }
          }
          const wait = finiteOrNull(hit.waitingDays)
          if (wait != null && wait >= 0) next.waitingDays = wait
          const rd = finiteOrNull(hit.reductionDays)
          const rp = finiteOrNull(hit.reductionPercent)
          if (rd != null && rd > 0 && rp != null && rp > 0 && rp < 100) next.reductionRules = [{ withinDays: rd, ratio: rp / 100, note: '약관 감액' }]
          const ld = finiteOrNull(hit.limitDays)
          if (ld != null && ld > 0) next.limitDays = ld
          const ratio = finiteOrNull(hit.payoutRatio)
          const amt = finiteOrNull(cov.subscribedAmount)
          if (ratio != null && ratio > 0 && ratio <= 1 && amt != null && (cov.category === 'diagnosis' || cov.category === 'surgery')) {
            next.verifiedPayoutAmount = Math.round(amt * ratio)
          }
          const perDay = finiteOrNull(cov.perDaySubscribedAmount)
          if (cov.category === 'hospitalization_daily' && perDay != null && /일당/.test(String(hit.kind ?? '') + String(hit.payRule ?? ''))) {
            next.perDayAmount = perDay
          }
          return next
        }
        return cov
      })
    }
  })
  if (matched === 0) warnings.push('담보명과 일치하는 같은 보험사 약관 조항을 찾지 못했습니다.')
  return { contracts: out, matched, warnings }
}
