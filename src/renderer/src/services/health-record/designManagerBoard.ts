/**
 * AI 설계매니저 1단계 — 한 화면 상담판 데이터(순수 함수, 단독 테스트).
 *
 * ★ 결정론 규칙만 쓴다(AI 없음). 같은 진료내역이면 항상 같은 결과.
 * ★ 원본(심평원·하이픈·PDF 판독 정규화 필드)에 없는 부상병·수술코드·검사수치는 추정하지 않고
 *   '자료 없음'으로 명시한다. 병명·약명·병원명은 화면 표시용으로만 쓰고, 복사용 카톡 3줄 요약과
 *   2단계 인계 확인값에는 담지 않는다.
 * ★ 차단 규칙: '고지에 영향 주는' 미확인 확인 항목(affectsDisclosure)만 카톡 요약·확인값 복사를
 *   잠근다. 체크하면 즉시 열린다. 참고 항목(차단 아님)은 잠그지 않는다.
 * ★ '검토 후보' 표시는 가입 가능 확정이 아니다 — 최종 인수는 보험사 심사 결과를 따른다.
 */
import { classifyUnderwriting, type UwChecklist, type UwClassResult } from '@shared/insurance/healthClassClassifier'
import {
  DISCLOSURE_STATUS_LABEL,
  buildDisclosureReport,
  type DisclosureHit,
  type DisclosureQuestion,
  type DisclosureReport
} from './disclosureCheck'
import { looksSurgery, normalizeDisease } from './summarize'
import { validCareDate, periodStart, localYmd, type CareRecord } from './careWorkspace'
import type { Credit4uMatchResult, Credit4uPayoutStatus } from './credit4uPayoutMatcher'

export type BoardCheckState = Record<string, boolean>

export interface BoardQuestionSummary {
  id: DisclosureQuestion['id']
  title: string
  detail: string
  status: DisclosureQuestion['status']
  statusLabel: string
  needCount: number
  checkCount: number
  hits: { key: string; status: DisclosureHit['status']; date: string; hospital: string; disease: string; reason: string }[]
}

export interface BoardVisitCost {
  /** 본인부담금(resDeductibleAmt / resSelfPay) */
  deductible: number
  /** 총진료비(resTotalAmount) — 원본에 없으면 null */
  total: number | null
  /** 공단부담금(resPublicCharge) — 원본에 없으면 null */
  publicCharge: number | null
  /** 비용 항목이 원본에 하나라도 있었는지 */
  hasAny: boolean
}

export interface BoardVisit {
  key: string
  date: string
  dateLabel: string
  hospital: string
  /** 진료과 — 원본에 없으면 빈 문자열(화면에서 '—') */
  department: string
  kind: CareRecord['kind']
  admissionDays: number | null
  /** 원본 처치·수술 명칭 전체(원본 명칭 그대로) */
  procedures: string[]
  /** 원본 처치·수술명 중 수술로 보이는 명칭(추정 아님 — 원본 명칭 그대로) */
  surgeryNames: string[]
  /** 진료형태에 '수술' 표기는 있으나 수술명이 없는 경우 안내 */
  surgeryNote: string | null
  medications: { name: string; days: number }[]
  cost: BoardVisitCost
  /** 이 방문 기록이 걸린 고지 문항 제목(예: '최근 3개월 이내') */
  disclosureTags: string[]
}

export interface BoardDiseaseCard {
  id: string
  disease: string
  /** 상병코드 — 빈 문자열이면 '자료 없음' */
  code: string
  side: string
  firstDate: string
  lastDate: string
  visitCount: number
  visits: BoardVisit[]
  treatmentSummary: string
  surgeryNames: string[]
  medications: { name: string; days: number }[]
  costTotals: BoardVisitCost
  /** 원본에 없어 추정하지 않은 항목 이름 — 화면에서 '자료 없음'으로 표시 */
  missingFields: string[]
  /** 이 질환 기록이 걸린 고지 문항 제목(예: '최근 3개월 이내') */
  disclosureTags: string[]
}

/**
 * 인라인 확인 항목 — 고정 팝업 대신 해당 질문에 맞춰 화면에 표시한다.
 * affectsDisclosure=true 인 항목만 미확인 시 카톡 요약·확인값 복사를 잠근다.
 */
export interface BoardConfirmItem {
  id: string
  label: string
  reason: string
  affectsDisclosure: boolean
}

export interface BoardFallbackGuide {
  id: 'pdf' | 'qa'
  title: string
  description: string
}

export interface BoardReviewCandidate {
  badge: '검토 후보' | '확인 필요' | '검토 전'
  grade: UwClassResult['grade']
  gradeLabel: string
  plan: UwClassResult['recommendedPlan']
  planLabel: string
  reasons: string[]
  caution: string
}

export interface DesignManagerBoardData {
  summary: {
    totalRecords: number
    undatedCount: number
    /** 고지 후보(고지 필요 상태 hit) 건수 */
    disclosureNeedCount: number
    /** 확인 필요 상태 hit 건수 */
    disclosureCheckCount: number
    questions: BoardQuestionSummary[]
    reviewCandidate: BoardReviewCandidate
  }
  cards: BoardDiseaseCard[]
  confirmItems: BoardConfirmItem[]
  fallback: BoardFallbackGuide[]
  disclaimer: string
}

export interface BoardSendGate {
  blocked: boolean
  pendingIds: string[]
  pendingCount: number
  totalBlocking: number
  confirmedCount: number
}

export const BOARD_DISCLAIMER =
  '이 화면은 상담 준비용 참고 자료입니다. 확정 아님 — 최종 인수 여부는 보험사 심사 결과를 따르며, 이 카톡 요약·확인값은 청약서 고지의무를 대신하지 않습니다.'

export const BOARD_KAKAO_CAVEAT = '※ 이 요약은 상담 준비용이며 청약서 고지의무를 대신하지 않습니다.'

const fmtDate = (ymd: string): string =>
  validCareDate(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : '날짜 확인 필요'

const costOfRecord = (r: CareRecord): BoardVisitCost => {
  const total = typeof r.totalAmount === 'number' ? r.totalAmount : null
  const publicCharge = typeof r.publicCharge === 'number' ? r.publicCharge : null
  const deductible = Number.isFinite(r.selfPay) ? r.selfPay : 0
  return { deductible, total, publicCharge, hasAny: deductible > 0 || total !== null || publicCharge !== null }
}

const sumNullable = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => typeof v === 'number')
  return known.length ? known.reduce((a, b) => a + b, 0) : null
}

const additiveUnique = (lists: { name: string; days: number }[][]): { name: string; days: number }[] => {
  const map = new Map<string, number>()
  for (const list of lists) for (const m of list) map.set(m.name, (map.get(m.name) ?? 0) + (Number.isFinite(m.days) ? m.days : 0))
  return [...map.entries()].map(([name, days]) => ({ name, days }))
}

const CARD_MISSING_ALWAYS = ['부상병', '수술코드', '검사수치'] as const

function surgeryNamesOf(r: CareRecord): string[] {
  const fromProcedures = r.procedures.filter((p) => looksSurgery(p, ''))
  return [...new Set(fromProcedures)]
}

function buildCards(records: CareRecord[], report: DisclosureReport): BoardDiseaseCard[] {
  // 기록 key → 걸린 고지 문항 제목. hit.key = `${tag}:${record.key}` (tag 에는 ':' 없음).
  const tagsByRecord = new Map<string, string[]>()
  for (const q of report.questions) {
    for (const h of q.hits) {
      const idx = h.key.indexOf(':')
      const recordKey = idx >= 0 ? h.key.slice(idx + 1) : h.key
      const prev = tagsByRecord.get(recordKey) ?? []
      if (!prev.includes(q.title)) prev.push(q.title)
      tagsByRecord.set(recordKey, prev)
    }
  }

  const groups = new Map<string, CareRecord[]>()
  for (const r of records) {
    const name = normalizeDisease(r.disease || '').trim() || '상병 정보 없음'
    groups.set(name, [...(groups.get(name) ?? []), r])
  }

  const cards: BoardDiseaseCard[] = []
  let cardNo = 0
  for (const [disease, list] of groups) {
    const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key))
    const visits: BoardVisit[] = sorted.map((r) => {
      const surgeryNames = surgeryNamesOf(r)
      return {
        key: r.key,
        date: r.date,
        dateLabel: fmtDate(r.date),
        hospital: r.hospital || '기관 확인 필요',
        department: (r.department ?? '').trim(),
        kind: r.kind,
        admissionDays: r.admissionDays,
        procedures: [...new Set(r.procedures.filter(Boolean))],
        surgeryNames,
        surgeryNote: r.surgery && surgeryNames.length === 0 ? '진료형태에 수술 표기 · 수술명 자료 없음' : null,
        medications: r.medications.map((m) => ({ name: m.name, days: Number.isFinite(m.days) ? m.days : 0 })),
        cost: costOfRecord(r),
        disclosureTags: tagsByRecord.get(r.key) ?? []
      }
    })
    const dated = sorted.map((r) => r.date).filter(validCareDate).sort()
    const firstDate = dated[0] ?? ''
    const lastDate = dated[dated.length - 1] ?? ''
    const inpatientCount = sorted.filter((r) => r.kind === '입원').length
    const outpatientCount = sorted.filter((r) => r.kind === '통원').length
    const unknownCount = sorted.filter((r) => r.kind === '확인 필요').length
    const admissionDays = sorted.filter((r) => r.kind === '입원').reduce((s, r) => s + (r.admissionDays ?? 0), 0)
    const treatmentParts: string[] = []
    if (inpatientCount) treatmentParts.push(`입원 ${inpatientCount}회${admissionDays > 0 ? `(총 ${admissionDays}일)` : ''}`)
    if (outpatientCount) treatmentParts.push(`통원 ${outpatientCount}회`)
    if (unknownCount) treatmentParts.push(`유형 확인 필요 ${unknownCount}회`)
    const surgeryNames = [...new Set(visits.flatMap((v) => v.surgeryNames))]
    const medications = additiveUnique(visits.map((v) => v.medications))
    const codes = [...new Set(sorted.map((r) => r.code).filter(Boolean))]
    const sides = [...new Set(sorted.map((r) => r.side).filter((s) => s && s !== '미확인'))]
    const costTotals: BoardVisitCost = {
      deductible: visits.reduce((s, v) => s + v.cost.deductible, 0),
      total: sumNullable(visits.map((v) => v.cost.total)),
      publicCharge: sumNullable(visits.map((v) => v.cost.publicCharge)),
      hasAny: visits.some((v) => v.cost.hasAny)
    }
    const missingFields: string[] = []
    if (codes.length === 0) missingFields.push('상병코드')
    missingFields.push(...CARD_MISSING_ALWAYS)
    const disclosureTags = [...new Set(sorted.flatMap((r) => tagsByRecord.get(r.key) ?? []))]
    cards.push({
      id: `dm-card-${cardNo++}`,
      disease,
      code: codes.join(' / '),
      side: sides.join(' / ') || '미확인',
      firstDate,
      lastDate,
      visitCount: sorted.length,
      visits,
      treatmentSummary: treatmentParts.join(' · ') || '치료 구분 자료 없음',
      surgeryNames,
      medications,
      costTotals,
      missingFields,
      disclosureTags
    })
  }
  return cards.sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || '') || a.disease.localeCompare(b.disease))
}

function buildConfirmItems(records: CareRecord[], report: DisclosureReport): BoardConfirmItem[] {
  const items: BoardConfirmItem[] = [
    {
      id: 'noncovered',
      label: '최근 5년 이내 비급여 진료(도수치료·MRI·주사 등)를 받은 적이 있나요?',
      reason: '심평원 진료내역에는 비급여 항목이 없습니다 — 있으면 고지·인수에 영향을 줍니다.',
      affectsDisclosure: true
    },
    {
      id: 'checkup',
      label: '최근 1년 이내 건강검진·추가검사에서 소견을 들은 적이 있나요?',
      reason: '건강검진·재검사는 심평원 진료내역에 잡히지 않을 수 있습니다.',
      affectsDisclosure: true
    },
    {
      id: 'recent-opinion',
      label: '최근 3개월 이내 의사에게 들은 소견·복용 중인 약 중 원본에 없는 것이 있나요?',
      reason: '심평원 기록에 없는 처방·의심 소견은 3개월 고지 문항에 해당할 수 있습니다.',
      affectsDisclosure: true
    }
  ]
  const undated = report.undatedCount
  if (undated > 0) {
    items.push({
      id: 'undated',
      label: `날짜를 확인할 수 없는 기록 ${undated}건의 진료일을 확인했나요?`,
      reason: '날짜 미확인 기록은 3개월·1년·5년 판정에서 빠졌습니다.',
      affectsDisclosure: true
    })
  }
  const unknownAdmissionDays = records.filter((r) => r.kind === '입원' && r.admissionDays == null).length
  if (unknownAdmissionDays > 0) {
    items.push({
      id: 'admission-days',
      label: `입원일수가 없는 입원 ${unknownAdmissionDays}건의 일수를 확인했나요?`,
      reason: '입원일수는 5년 이내 입원 고지와 간편 유형 판정에 쓰입니다.',
      affectsDisclosure: true
    })
  }
  const unknownKind = records.filter((r) => r.kind === '확인 필요').length
  if (unknownKind > 0) {
    items.push({
      id: 'unknown-kind',
      label: `진료 유형(입원·통원)이 확인되지 않은 기록 ${unknownKind}건을 확인했나요?`,
      reason: '입원 여부가 확인되지 않으면 5년 이내 입원 고지 판정에서 빠질 수 있습니다.',
      affectsDisclosure: true
    })
  }
  items.push(
    {
      id: 'cost-check',
      label: '비용은 참고용입니다 — 청구 전 원본 고지서와 대조하세요.',
      reason: '본인부담금·총액·공단부담금은 원본 진료내역 기준 합계입니다.',
      affectsDisclosure: false
    },
    {
      id: 'missing-source',
      label: '빠진 진료가 있으면 0원 심평원 PDF 업로드나 문답으로 보완하세요.',
      reason: '조회 범위 밖 진료(비급여·타기관 등)는 이 화면에 없습니다.',
      affectsDisclosure: false
    }
  )
  return items
}

const questionSummaries = (report: DisclosureReport): BoardQuestionSummary[] =>
  report.questions.map((q) => {
    const needCount = q.hits.filter((h) => h.status === 'need').length
    const checkCount = q.hits.filter((h) => h.status === 'check').length
    return {
      id: q.id,
      title: q.title,
      detail: q.detail,
      status: q.status,
      statusLabel: DISCLOSURE_STATUS_LABEL[q.status],
      needCount,
      checkCount,
      hits: q.hits.map((h) => ({ key: h.key, status: h.status, date: h.date, hospital: h.hospital, disease: h.disease, reason: h.reason }))
    }
  })

const FALLBACK_GUIDES: BoardFallbackGuide[] = [
  {
    id: 'pdf',
    title: '0원 심평원 PDF 업로드',
    description: '조회가 안 되거나 빠진 기록이 있으면 고객이 심평원에서 받은 PDF·캡처를 올려 같은 상담판으로 이어갑니다.'
  },
  {
    id: 'qa',
    title: '문답으로 상담 이어가기',
    description: '자료가 없어도 아래 확인 질문에 예/아니오로 답하면 상담을 그대로 진행할 수 있습니다.'
  }
]

export interface DesignManagerBoardOptions {
  /** 이미 만든 고지의무 리포트 — 없으면 records 로 계산 */
  disclosure?: DisclosureReport
  /** 테스트용 기준일 주입 */
  today?: Date
  /** 간편 체크 입력(선택) — 건강체·간편 검토 후보에 반영 */
  checklist?: UwChecklist
}

export function buildDesignManagerBoard(records: CareRecord[], opts?: DesignManagerBoardOptions): DesignManagerBoardData {
  const today = opts?.today ?? new Date()
  const report = opts?.disclosure ?? buildDisclosureReport(records, today)
  const questions = questionSummaries(report)
  const disclosureNeedCount = questions.reduce((s, q) => s + q.needCount, 0)
  const disclosureCheckCount = questions.reduce((s, q) => s + q.checkCount, 0)

  const result = classifyUnderwriting({ disclosure: report, checklist: opts?.checklist, today })
  const badge: BoardReviewCandidate['badge'] =
    result.grade === 'insufficient' ? '검토 전' : result.grade === 'referral' ? '확인 필요' : '검토 후보'
  const reviewCandidate: BoardReviewCandidate = {
    badge,
    grade: result.grade,
    gradeLabel: result.gradeLabel,
    plan: result.recommendedPlan,
    planLabel: result.recommendedLabel,
    reasons: [...result.reasons],
    caution: result.caution
  }

  return {
    summary: {
      totalRecords: records.length,
      undatedCount: report.undatedCount,
      disclosureNeedCount,
      disclosureCheckCount,
      questions,
      reviewCandidate
    },
    cards: buildCards(records, report),
    confirmItems: buildConfirmItems(records, report),
    fallback: FALLBACK_GUIDES,
    disclaimer: BOARD_DISCLAIMER
  }
}

/** 고지에 영향 주는 미확인 항목만 차단한다. 체크 즉시 pending 이 줄고 0이면 열린다. */
export function buildSendGate(items: BoardConfirmItem[], checks: BoardCheckState): BoardSendGate {
  const blocking = items.filter((i) => i.affectsDisclosure)
  const pendingIds = blocking.filter((i) => checks[i.id] !== true).map((i) => i.id)
  const confirmedCount = blocking.length - pendingIds.length
  return {
    blocked: pendingIds.length > 0,
    pendingIds,
    pendingCount: pendingIds.length,
    totalBlocking: blocking.length,
    confirmedCount
  }
}

/**
 * 카톡 3줄 요약 — 병명·약명·병원명·민감 진료내용은 담지 않는다.
 * 건수와 다음 절차, 청약서 고지 대체 불가 문구만 담는다.
 */
export function buildKakaoSummary(
  board: DesignManagerBoardData,
  gate: BoardSendGate
): { lines: [string, string, string]; text: string } {
  const need = board.summary.disclosureNeedCount
  const pending = gate.pendingCount
  const l1 = `[상담 준비] 고지 후보 ${need}건 · 확인 필요 ${pending}건`
  const l2 =
    pending > 0
      ? `다음 절차: 확인 필요 ${pending}건을 먼저 확인한 뒤 건강체·간편(3.x.5) 검토 후보로 설계를 진행합니다.`
      : '다음 절차: 추가 확인을 마쳤으니 건강체·간편(3.x.5) 검토 후보로 설계를 진행합니다.'
  const l3 = BOARD_KAKAO_CAVEAT
  const lines: [string, string, string] = [l1, l2, l3]
  return { lines, text: lines.join('\n') }
}

export interface BoardHandoffPayload {
  schema: 'sj-os.design-manager.stage1-handoff.v1'
  customerName?: string
  reviewCandidate: {
    status: BoardReviewCandidate['badge']
    grade: BoardReviewCandidate['grade']
    gradeLabel: string
    recommendedPlan: BoardReviewCandidate['plan']
    planLabel: string
  }
  disclosureCounts: { need: number; check: number; undated: number }
  checks: { confirmed: string[]; pending: string[] }
  sendable: boolean
  note: string
}

/**
 * 2단계(오마이매니저/외부 설계 인계) 연결 준비 — 민감 상세(병명·약명·병원명) 제외 최소 요약.
 */
export function buildHandoffPayload(
  board: DesignManagerBoardData,
  gate: BoardSendGate,
  opts?: { customerName?: string }
): BoardHandoffPayload {
  const name = (opts?.customerName ?? '').trim()
  const confirmed = board.confirmItems.filter((i) => i.affectsDisclosure && !gate.pendingIds.includes(i.id)).map((i) => i.id)
  const rc = board.summary.reviewCandidate
  return {
    schema: 'sj-os.design-manager.stage1-handoff.v1',
    ...(name ? { customerName: name } : {}),
    reviewCandidate: {
      status: rc.badge,
      grade: rc.grade,
      gradeLabel: rc.gradeLabel,
      recommendedPlan: rc.plan,
      planLabel: rc.planLabel
    },
    disclosureCounts: {
      need: board.summary.disclosureNeedCount,
      check: board.summary.disclosureCheckCount,
      undated: board.summary.undatedCount
    },
    checks: { confirmed, pending: [...gate.pendingIds] },
    sendable: !gate.blocked,
    note: '검토 후보이며 최종 인수 여부는 보험사 심사 결과를 따릅니다. 병명·약명·병원명 등 민감 상세는 포함하지 않았습니다.'
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// C안(하이브리드) 화면용 순수 도우미 — 기간·조건 필터, 표 행, 정렬, CSV, 히어로 통계.
// ★ 원본 값이 없는 항목은 만들어내지 않는다(표에서는 '—', 카드에서는 '자료 없음').
// ★ 화면 필터는 표시만 바꾼다 — 고지 판정·게이트·카톡 요약·인계 값은 전체 기록 기준 그대로.
// ─────────────────────────────────────────────────────────────────────────────

export type BoardPeriodFilter = 'all' | '3m' | '1y' | '5y'

export const BOARD_PERIOD_OPTIONS: { value: BoardPeriodFilter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: '3m', label: '3개월' },
  { value: '1y', label: '1년' },
  { value: '5y', label: '5년' }
]

export interface BoardFilterState {
  period: BoardPeriodFilter
  /** 입원 또는 수술(수술 표기 포함) 방문만 */
  admissionSurgery: boolean
  /** 고지 문항에 걸린 방문만 */
  disclosureOnly: boolean
}

export const DEFAULT_BOARD_FILTER: BoardFilterState = { period: 'all', admissionSurgery: false, disclosureOnly: false }

export function isBoardFilterActive(f: BoardFilterState): boolean {
  return f.period !== 'all' || f.admissionSurgery || f.disclosureOnly
}

const treatmentSummaryOf = (visits: BoardVisit[]): string => {
  const inpatient = visits.filter((v) => v.kind === '입원')
  const outpatient = visits.filter((v) => v.kind === '통원').length
  const unknown = visits.filter((v) => v.kind === '확인 필요').length
  const days = inpatient.reduce((s, v) => s + (v.admissionDays ?? 0), 0)
  const parts: string[] = []
  if (inpatient.length) parts.push(`입원 ${inpatient.length}회${days > 0 ? `(총 ${days}일)` : ''}`)
  if (outpatient) parts.push(`통원 ${outpatient}회`)
  if (unknown) parts.push(`유형 확인 필요 ${unknown}회`)
  return parts.join(' · ') || '치료 구분 자료 없음'
}

function aggregateVisits(
  visits: BoardVisit[]
): Pick<BoardDiseaseCard, 'firstDate' | 'lastDate' | 'visitCount' | 'treatmentSummary' | 'surgeryNames' | 'medications' | 'costTotals' | 'disclosureTags'> {
  const dated = visits
    .map((v) => v.date)
    .filter(validCareDate)
    .sort()
  return {
    firstDate: dated[0] ?? '',
    lastDate: dated[dated.length - 1] ?? '',
    visitCount: visits.length,
    treatmentSummary: treatmentSummaryOf(visits),
    surgeryNames: [...new Set(visits.flatMap((v) => v.surgeryNames))],
    medications: additiveUnique(visits.map((v) => v.medications)),
    costTotals: {
      deductible: visits.reduce((s, v) => s + v.cost.deductible, 0),
      total: sumNullable(visits.map((v) => v.cost.total)),
      publicCharge: sumNullable(visits.map((v) => v.cost.publicCharge)),
      hasAny: visits.some((v) => v.cost.hasAny)
    },
    disclosureTags: [...new Set(visits.flatMap((v) => v.disclosureTags))]
  }
}

/**
 * 기간·조건 필터를 카드 목록에 적용한다(표시 전용).
 * - 기간(3m/1y/5y): 기준일에서 그 기간 안의 방문만 남기고, 날짜 미확인 방문은 제외한다.
 * - 입원·수술: 입원 방문 또는 수술명·수술 표기가 있는 방문만.
 * - 고지 후보: 고지 문항에 걸린 방문만.
 */
export function filterDiseaseCards(cards: BoardDiseaseCard[], filter: BoardFilterState, today: Date = new Date()): BoardDiseaseCard[] {
  if (!isBoardFilterActive(filter)) return cards
  const start = filter.period === 'all' ? '' : periodStart(filter.period, today)
  const end = localYmd(today)
  const out: BoardDiseaseCard[] = []
  for (const card of cards) {
    const visits = card.visits.filter((v) => {
      if (filter.period !== 'all') {
        if (!validCareDate(v.date) || v.date < start || v.date > end) return false
      }
      if (filter.admissionSurgery && !(v.kind === '입원' || v.surgeryNames.length > 0 || !!v.surgeryNote)) return false
      if (filter.disclosureOnly && v.disclosureTags.length === 0) return false
      return true
    })
    if (!visits.length) continue
    out.push({ ...card, ...aggregateVisits(visits), visits })
  }
  return out.sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || '') || a.disease.localeCompare(b.disease))
}

export interface BoardHeroStats {
  totalVisits: number
  diseaseCount: number
  hospitalCount: number
  departmentCount: number
  inpatientCount: number
  /** 통원 방문 수 (2026-12-28 1→2→3 첫 화면 칩) */
  outpatientCount: number
  inpatientDays: number
  surgeryCount: number
  medicationCount: number
  disclosureDiseaseCount: number
  totalDeductible: number
  latestDate: string
  topDisease: { disease: string; code: string; visitCount: number } | null
}

export function buildBoardHeroStats(cards: BoardDiseaseCard[]): BoardHeroStats {
  const visits = cards.flatMap((c) => c.visits)
  const hospitals = new Set(visits.map((v) => v.hospital).filter((h) => h && h !== '기관 확인 필요'))
  const depts = new Set(visits.map((v) => v.department).filter(Boolean))
  const inpatient = visits.filter((v) => v.kind === '입원')
  const surgeryCount = visits.filter((v) => v.surgeryNames.length > 0 || !!v.surgeryNote).length
  const meds = new Set(cards.flatMap((c) => c.medications.map((m) => m.name)))
  const dated = visits
    .map((v) => v.date)
    .filter(validCareDate)
    .sort()
  const top = [...cards].sort((a, b) => b.visitCount - a.visitCount || a.disease.localeCompare(b.disease))[0]
  return {
    totalVisits: visits.length,
    diseaseCount: cards.length,
    hospitalCount: hospitals.size,
    departmentCount: depts.size,
    inpatientCount: inpatient.length,
    outpatientCount: visits.filter((v) => v.kind === '통원').length,
    inpatientDays: inpatient.reduce((s, v) => s + (v.admissionDays ?? 0), 0),
    surgeryCount,
    medicationCount: meds.size,
    disclosureDiseaseCount: cards.filter((c) => c.disclosureTags.length > 0).length,
    totalDeductible: visits.reduce((s, v) => s + v.cost.deductible, 0),
    latestDate: dated[dated.length - 1] ?? '',
    topDisease: top ? { disease: top.disease, code: top.code, visitCount: top.visitCount } : null
  }
}

export type BoardTableSortKey =
  | 'date'
  | 'hospital'
  | 'department'
  | 'kind'
  | 'disease'
  | 'procedures'
  | 'medicationDays'
  | 'total'
  | 'deductible'
  | 'publicCharge'
  | 'disclosure'
  | 'payout'

export interface BoardTableRow {
  key: string
  date: string
  dateLabel: string
  hospital: string
  /** 원본에 없으면 빈 문자열 — 표에서는 '—' */
  department: string
  kind: CareRecord['kind']
  disease: string
  code: string
  proceduresText: string
  /** 처방일수 합계 — 처방약이 없거나 일수가 없으면 null('—') */
  medicationDays: number | null
  total: number | null
  deductible: number
  /** 비용 항목이 하나라도 있는지 — 없으면 본인부담금도 '—' */
  hasCost: boolean
  publicCharge: number | null
  disclosureStatus: '고지 후보' | '—'
  disclosureLabel: string
  /** 실손형 보장 지급 대조 상태 — 대조 전에는 not_checked('미대조') */
  payoutStatus: Credit4uPayoutStatus
  /** 실손지급 열 표시 문자열 — '실손 지급 확인 · 120,000원 …' / '지급기록 없음 · 청구 확인 필요' / '미대조' */
  payoutLabel: string
  payoutAmount: number | null
}

/** 카드(방문)를 표 행으로 평탄화 — 진료일 최신순 기본. 실손 지급 대조 결과(선택)를 방문 key 로 붙인다. */
export function buildVisitTableRows(cards: BoardDiseaseCard[], payout?: Credit4uMatchResult | null): BoardTableRow[] {
  const rows: BoardTableRow[] = []
  for (const c of cards) {
    for (const v of c.visits) {
      const days = v.medications.reduce((s, m) => s + (m.days > 0 ? m.days : 0), 0)
      const pm = payout?.visits?.[v.key]
      rows.push({
        key: v.key,
        date: v.date,
        dateLabel: v.dateLabel,
        hospital: v.hospital,
        department: v.department,
        kind: v.kind,
        disease: c.disease,
        code: c.code,
        proceduresText: v.procedures.join(' · '),
        medicationDays: v.medications.length && days > 0 ? days : null,
        total: v.cost.total,
        deductible: v.cost.deductible,
        hasCost: v.cost.hasAny,
        publicCharge: v.cost.publicCharge,
        disclosureStatus: v.disclosureTags.length ? '고지 후보' : '—',
        disclosureLabel: v.disclosureTags[0] ?? '—',
        payoutStatus: pm?.status ?? 'not_checked',
        payoutLabel: pm?.label ?? '미대조',
        payoutAmount: pm?.amount ?? null
      })
    }
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key))
}

const sortValue = (r: BoardTableRow, key: BoardTableSortKey): string | number | null => {
  switch (key) {
    case 'date':
      return r.date || null
    case 'hospital':
      return r.hospital || null
    case 'department':
      return r.department || null
    case 'kind':
      return r.kind
    case 'disease':
      return r.disease || null
    case 'procedures':
      return r.proceduresText || null
    case 'medicationDays':
      return r.medicationDays
    case 'total':
      return r.total
    case 'deductible':
      return r.hasCost ? r.deductible : null
    case 'publicCharge':
      return r.publicCharge
    case 'disclosure':
      return r.disclosureStatus === '고지 후보' ? r.disclosureStatus : null
    case 'payout':
      // 미대조는 값 없음과 같이 항상 뒤로 — 대조한 지급 결과가 앞에 온다.
      return r.payoutStatus === 'not_checked' ? null : r.payoutLabel
  }
}

/** 빈 값(null/'')은 방향과 무관하게 항상 뒤로 — 없는 값을 0으로 섞지 않는다. */
export function sortVisitTableRows(rows: BoardTableRow[], key: BoardTableSortKey, dir: 'asc' | 'desc'): BoardTableRow[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const av = sortValue(a, key)
    const bv = sortValue(b, key)
    if (av === null && bv === null) return b.date.localeCompare(a.date) || a.key.localeCompare(b.key)
    if (av === null) return 1
    if (bv === null) return -1
    const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv), 'ko')
    if (cmp !== 0) return cmp * sign
    return b.date.localeCompare(a.date) || a.key.localeCompare(b.key)
  })
}

const csvCell = (v: string | number | null): string => {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 전체 진료표 CSV — 열 순서는 표와 동일(12열: 고지상태 뒤 실손지급), 원본에 없는 값은 빈칸/'자료 없음'. */
export function buildVisitTableCsv(rows: BoardTableRow[]): string {
  const header = ['진료일', '병원', '진료과', '구분', '병명', '처치·수술', '처방일수', '총진료비', '본인부담금', '공단부담금', '고지상태', '실손지급']
  const lines = [header.map(csvCell).join(',')]
  for (const r of rows) {
    lines.push(
      [
        r.date ? r.dateLabel : '날짜 확인 필요',
        r.hospital,
        r.department || '자료 없음',
        r.kind,
        r.code ? `${r.disease} (${r.code})` : r.disease,
        r.proceduresText || '자료 없음',
        r.medicationDays !== null ? `${r.medicationDays}일` : '',
        r.total !== null ? r.total : '',
        r.hasCost ? r.deductible : '',
        r.publicCharge !== null ? r.publicCharge : '',
        r.disclosureStatus === '고지 후보' ? `고지 후보 (${r.disclosureLabel})` : '',
        r.payoutLabel
      ]
        .map(csvCell)
        .join(',')
    )
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

// ─────────────────────────────────────────────────────────────────────────────
// 2026-12-28 — 조회 결과 첫 화면 1→2→3 초심플 카드 + FC 바로 읽기 시트 (순수 함수)
// ★ 새 숫자·병원·수술종류는 모두 기존 원본(진료기록·고지 리포트·분류기)에서만 만든다.
// ★ 확정 표현 금지: 카드 2는 '검토', 종수술비는 '참고(확정 아님)', 보험료는 '예시'.
// ─────────────────────────────────────────────────────────────────────────────

/** 신규·미가입 고객 회원가입 직행 고정 주소 — QR·링크에 고객 정보를 담지 않는다. */
export const CREDIT4U_SIGNUP_URL = 'https://www.credit4u.or.kr'

/** 신규·미가입 고객용 초간단 3줄 안내. */
export const CREDIT4U_SIGNUP_GUIDE: readonly [string, string, string] = [
  '고객 폰으로 QR을 찍거나 링크를 여세요.',
  'credit4u.or.kr에서 본인인증 후 회원가입만 하면 돼요.',
  '가입한 아이디·비밀번호를 알려주시면 실손 지급내역을 바로 대조해 드려요.'
]

/** FC 바로 읽기 필수 안전 고지(1줄). */
export const FC_SCRIPT_SAFETY = '참고 예시 (확정 아님 · 약관/설계서 확인)'

export type BoardHospitalBadge = '3개월 안' | '5년 안'

export interface BoardDisclosureHospital {
  key: string
  date: string
  dateLabel: string
  /** 예: 9월 28일 */
  shortDate: string
  hospital: string
  disease: string
  badge: BoardHospitalBadge
  procedures: string[]
  surgeryNames: string[]
  surgeryNote: string | null
}

/** YYYYMMDD → '9월 28일' (달력 날짜가 아니면 '날짜 확인 필요'). */
export function formatShortDateKo(ymd: string): string {
  if (!/^\d{8}$/.test(ymd)) return '날짜 확인 필요'
  const y = Number(ymd.slice(0, 4))
  const m = Number(ymd.slice(4, 6))
  const d = Number(ymd.slice(6))
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '날짜 확인 필요'
  return `${m}월 ${d}일`
}

/**
 * 3번 코랄 카드 — 3개월/5년 고지 대상 병원만 날짜·병원명·배지로.
 * 같은 날짜·병원은 한 줄로 합치고, 3개월과 5년에 함께 걸리면 '3개월 안'을 쓴다.
 * 정렬: 3개월 안 먼저 → 최근 날짜 순.
 */
export function buildDisclosureHospitals(cards: BoardDiseaseCard[]): BoardDisclosureHospital[] {
  const map = new Map<string, BoardDisclosureHospital>()
  for (const c of cards) {
    for (const v of c.visits) {
      const has3m = v.disclosureTags.includes('최근 3개월 이내')
      const has5y = v.disclosureTags.some((t) => t.startsWith('최근 5년'))
      if (!has3m && !has5y) continue
      const badge: BoardHospitalBadge = has3m ? '3개월 안' : '5년 안'
      const key = `${v.date}|${v.hospital}`
      const existing = map.get(key)
      if (existing) {
        if (badge === '3개월 안') existing.badge = '3개월 안'
        existing.procedures = [...new Set([...existing.procedures, ...v.procedures])]
        existing.surgeryNames = [...new Set([...existing.surgeryNames, ...v.surgeryNames])]
        if (!existing.surgeryNote && v.surgeryNote) existing.surgeryNote = v.surgeryNote
        continue
      }
      map.set(key, {
        key,
        date: v.date,
        dateLabel: v.dateLabel,
        shortDate: formatShortDateKo(v.date),
        hospital: v.hospital,
        disease: c.disease,
        badge,
        procedures: [...v.procedures],
        surgeryNames: [...v.surgeryNames],
        surgeryNote: v.surgeryNote
      })
    }
  }
  const weight = (b: BoardHospitalBadge): number => (b === '3개월 안' ? 0 : 1)
  return [...map.values()].sort(
    (a, b) => weight(a.badge) - weight(b.badge) || (b.date || '').localeCompare(a.date || '') || a.hospital.localeCompare(b.hospital)
  )
}

/** 2번 카드 — 기존 건강체·간편 분류 결과를 쉬운 말 한 줄로. */
export interface SimpleUwCard {
  tone: 'green' | 'yellow'
  label: string
  reason: string
}

export function buildSimpleUwCard(board: DesignManagerBoardData): SimpleUwCard {
  const rc = board.summary.reviewCandidate
  const hits = (id: string): BoardQuestionSummary['hits'] => board.summary.questions.find((q) => q.id === id)?.hits ?? []
  if (rc.grade === 'standard') {
    return { tone: 'green', label: '건강체 OK', reason: '3개월·5년 고지 기록 없음' }
  }
  if (rc.grade === 'mild' || rc.grade === 'simplified') {
    const q5 = hits('q5y')
    const reason = q5.length
      ? q5.some((h) => /입원|수술/.test(h.reason))
        ? '5년 안 입원·수술 기록 있음'
        : '5년 안 고지 기록 있음'
      : hits('q1y').length
        ? '1년 안 추가검사 기록 있음'
        : hits('q5yMajor').length
          ? '5년 안 중대질환 기록 있음'
          : '5년 안 고지 기록 있음'
    return { tone: 'yellow', label: '간편보험 추천해요', reason }
  }
  if (rc.grade === 'referral') {
    let reason = '고지 항목 확인 필요'
    if (hits('q3m').length) reason = '3개월 안 병원 기록 있음'
    else if (board.summary.undatedCount > 0) reason = '날짜 미확인 기록 있음'
    else if (hits('q5yMajor').length) reason = '5년 안 중대질환 기록 있음'
    else if (hits('q5y').length) reason = '5년 안 입원·수술 기록 있음'
    else if (hits('q1y').length) reason = '1년 안 추가검사 기록 있음'
    return { tone: 'yellow', label: '사전심사 확인 필요', reason }
  }
  return { tone: 'yellow', label: '진료내역 확인 필요', reason: '진료 기록·고지 항목을 먼저 확인해 주세요' }
}

export interface FcScriptInput {
  hospital: string
  date?: string
  disease?: string
  badge?: BoardHospitalBadge
  procedures?: string[]
  surgeryNames?: string[]
  surgeryNote?: string | null
}

export interface FcScript {
  /** 증상 추정 한 줄 */
  symptoms: string
  /** 그대로 읽는 질문 멘트 (구어체) */
  question: string
  /** 이어서 물어볼 것 */
  followup: string
  /** 종수술비 참고 종(1~5) — 수술 기록·키워드가 있을 때만, 없으면 null */
  surgeryTier: number | null
  /** '종수술비 3종 참고 (확정 아님 …)' — 없으면 null */
  surgeryRef: string | null
  /** 추천 설계 기본값 (FC가 시트에서 수정) */
  defaultPlan: string
  /** 월 보험료 예시 기본값(원) */
  defaultPremium: number
  safety: string
}

const FC_SYMPTOM_RULES: ReadonlyArray<{ re: RegExp; symptoms: string; question: string }> = [
  { re: /피부|가려|발진|두드러기|아토피|여드름|습진|트러블|건선|연조직염|봉와직염/, symptoms: '가려움·트러블', question: '혹시 가려움·트러블 때문에 가신 거 아니에요?' },
  { re: /정형|무릎|관절|허리|디스크|척추|어깨|골절|인대|십자|염좌/, symptoms: '관절·허리 통증', question: '혹시 무릎·허리·어깨가 불편해서 가신 거 아니에요?' },
  { re: /이비인후|비염|중이염|편도|인후|축농증|코막힘|귀|목감기/, symptoms: '코·목·귀 불편', question: '혹시 코막힘·목 통증·귀 불편 때문에 가신 거 아니에요?' },
  { re: /안과|눈|시력|결막|백내장|녹내장|라식|다래끼/, symptoms: '눈 불편', question: '혹시 눈이 불편해서 가신 거 아니에요?' },
  { re: /치과|치아|잇몸|충치|사랑니/, symptoms: '치아 불편', question: '혹시 치아가 불편해서 가신 거 아니에요?' },
  { re: /산부인|부인과|비뇨|전립선|방광|요로|신장|생리/, symptoms: '배·소변 불편', question: '혹시 배나 소변 쪽이 불편해서 가신 거 아니에요?' },
  { re: /심장|협심|심근|부정맥|가슴/, symptoms: '가슴 두근거림·답답함', question: '혹시 가슴이 두근거리거나 답답해서 가신 거 아니에요?' },
  { re: /신경|두통|어지럼|저림|수전증/, symptoms: '두통·어지럼', question: '혹시 두통이나 어지럼 때문에 가신 거 아니에요?' },
  { re: /정신|우울|불안|공황|불면|수면/, symptoms: '잠·기분 불편', question: '혹시 잠이 안 오거나 기분이 가라앉아서 가신 거 아니에요?' },
  { re: /내과|위염|위장|소화|복통|설사|장염|간|췌장|감기|기관지|폐|고혈압|당뇨|갑상선/, symptoms: '속 쓰림·소화기 증상', question: '혹시 속 쓰림·복통·감기 같은 증상 때문에 가신 거 아니에요?' }
]

const NO_DISEASE_RE = /^(?:|상병\s*정보\s*없음|상병\s*연결\s*미확인|상병\s*미확인)$/

/**
 * 병원 줄 탭 → FC 바로 읽기 시트 내용.
 * 증상 추정·질문 멘트는 병원명·상병명·처치 키워드 기반 구어체 '예시'다(진단 아님).
 */
export function buildFcScript(input: FcScriptInput): FcScript {
  const disease = (input.disease ?? '').trim()
  const hospital = (input.hospital ?? '').trim()
  const procedures = (input.procedures ?? []).filter(Boolean)
  const surgeryNames = (input.surgeryNames ?? []).filter(Boolean)
  const text = [disease, hospital, ...procedures, ...surgeryNames, input.surgeryNote ?? ''].join(' ')

  let symptoms = '불편한 곳 확인 필요'
  let question = '어디가 어떻게 불편해서 가신 거예요?'
  if (!NO_DISEASE_RE.test(disease)) {
    symptoms = disease
    question = `혹시 ${disease} 때문에 가신 거 아니에요?`
  }
  for (const rule of FC_SYMPTOM_RULES) {
    if (rule.re.test(text)) {
      symptoms = rule.symptoms
      question = rule.question
      break
    }
  }

  const surgeryHit =
    surgeryNames.length > 0 ||
    !!input.surgeryNote ||
    procedures.some((p) => /수술|절제|제거|봉합|내시경/.test(p))
  let surgeryTier: number | null = null
  if (surgeryHit) {
    if (/개흉|개복|개두|악성|암|종양|심장|뇌|장기이식|대동맥|판막/.test(text)) surgeryTier = 5
    else if (/척추|추간판|디스크|협착|관절|골절|인대|십자|어깨|무릎|고관절|견봉|수근|터널/.test(text)) surgeryTier = 4
    else if (/충수|맹장|담낭|담석|탈장|편도|제왕|자궁|전립선|항문|치핵|갑상선|정맥류/.test(text)) surgeryTier = 3
    else if (/내시경|절제|제거|봉합|천자|배농|성형|레이저|시술/.test(text)) surgeryTier = 2
    else surgeryTier = 1
  }
  const surgeryRef = surgeryTier
    ? `종수술비 ${surgeryTier}종 참고 (확정 아님 — 보험사 약관·수술분류표 확인)`
    : null

  return {
    symptoms,
    question,
    followup: '언제부터 그러셨는지, 약 처방이나 추가 검사를 받으셨는지도 여쭤봐 주세요.',
    surgeryTier,
    surgeryRef,
    defaultPlan: surgeryTier ? '실손 + 수술비 + 입원일당' : '실손 + 진단비 + 입원일당',
    defaultPremium: 80000,
    safety: FC_SCRIPT_SAFETY
  }
}

/** 월 보험료 숫자 → '8만원대' (1만원 미만은 '5,000원대'). */
export function formatPremiumBand(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return 'OO원대'
  if (amount >= 10000) return `${Math.floor(amount / 10000).toLocaleString('ko-KR')}만원대`
  return `${Math.round(amount).toLocaleString('ko-KR')}원대`
}

/** FC가 그대로 읽는 문구 — "저라면 이렇게 맞춰서 월 OO원대 플랜 제안드릴게요". */
export function buildFcQuote(amount: number): string {
  return `저라면 이렇게 맞춰서 월 ${formatPremiumBand(amount)} 플랜 제안드릴게요`
}
