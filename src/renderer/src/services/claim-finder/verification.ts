/**
 * SJ CLAIM FINDER — 화면의 수기 확인(조건 검증·증빙·청구 이력)을 엔진 입력으로 변환하는 순수 함수.
 *
 * 화면(ClaimFinderPage)은 이 함수들로 Verification[]·ClaimHistoryEntry[]·TreatmentEvent[] 를 만들어
 * analyzeClaims 에 전달한다. 여기서는 판단하지 않고 사장 표시만 그대로 옮긴다.
 *  - 조건 검증(Verification): 사람이 약관 조항과 진료를 대조해 확인한 경우에만 conditionVerified=true.
 *  - 증빙 보정(Evidence): 수술확인서/입·퇴원 확인서를 사람이 확인한 경우에만 true (기본은 false 유지).
 *  - 청구 이력(ClaimHistory): 사람이 보험사 청구내역을 확인한 경우에만 verified=true.
 */

import type { ClaimHistoryEntry, TreatmentEvent, Verification } from './claimRules'

export type ClaimHistoryChoice = 'unknown' | 'paid' | 'rejected' | 'received'

export const CLAIM_HISTORY_OPTIONS: { value: ClaimHistoryChoice; label: string }[] = [
  { value: 'unknown', label: '청구 이력 미확인(기본)' },
  { value: 'received', label: '청구 접수·진행 확인됨' },
  { value: 'paid', label: '보험사 지급 확인됨' },
  { value: 'rejected', label: '부지급 확인됨' }
]

const HISTORY_STATUS: Record<Exclude<ClaimHistoryChoice, 'unknown'>, string> = {
  received: '청구 접수 확인',
  paid: '지급 확인',
  rejected: '부지급 확인'
}

export function verificationKey(treatmentEventId: string, coverageId: string): string {
  return `${treatmentEventId}::${coverageId}`
}

export function isConditionVerified(list: Verification[], treatmentEventId: string, coverageId: string): boolean {
  return list.some((v) => v.treatmentEventId === treatmentEventId && v.coverageId === coverageId && v.conditionVerified === true)
}

/** 조건 검증 체크 on/off. off 면 해당 (진료,담보) 검증을 제거한다. */
export function setConditionVerification(
  list: Verification[],
  treatmentEventId: string,
  coverageId: string,
  verified: boolean,
  note?: string
): Verification[] {
  const rest = list.filter((v) => !(v.treatmentEventId === treatmentEventId && v.coverageId === coverageId))
  if (!verified) return rest
  const prev = list.find((v) => v.treatmentEventId === treatmentEventId && v.coverageId === coverageId)
  const keptNote = note !== undefined ? note : prev?.note
  const trimmed = keptNote?.trim()
  return [...rest, { treatmentEventId, coverageId, conditionVerified: true, ...(trimmed ? { note: trimmed } : {}) }]
}

/** 조건 검증 근거 메모 갱신(검증이 켜져 있을 때만 반영, 입력 중 공백 보존). */
export function setConditionNote(list: Verification[], treatmentEventId: string, coverageId: string, note: string): Verification[] {
  return list.map((v) => {
    if (v.treatmentEventId !== treatmentEventId || v.coverageId !== coverageId) return v
    return note.trim()
      ? { ...v, note }
      : { conditionVerified: v.conditionVerified, treatmentEventId: v.treatmentEventId, coverageId: v.coverageId }
  })
}

export function claimHistoryChoiceOf(list: ClaimHistoryEntry[], treatmentEventId: string, coverageId: string): ClaimHistoryChoice {
  const hit = list.find((h) => h.treatmentEventId === treatmentEventId && h.coverageId === coverageId && h.source?.kind === 'manual')
  return (hit?.outcome as ClaimHistoryChoice | undefined) ?? 'unknown'
}

/** 사람이 확인한 청구 이력 선택을 ClaimHistoryEntry 로 반영한다(verified=true 는 보험사 내역 확인을 뜻함). */
export function setClaimHistoryChoice(
  list: ClaimHistoryEntry[],
  ctx: { treatmentEventId: string; coverageId: string; date?: string },
  choice: ClaimHistoryChoice
): ClaimHistoryEntry[] {
  const rest = list.filter((h) => !(h.treatmentEventId === ctx.treatmentEventId && h.coverageId === ctx.coverageId && h.source?.kind === 'manual'))
  if (choice === 'unknown') return rest
  return [
    ...rest,
    {
      id: `manual-${ctx.treatmentEventId}-${ctx.coverageId}`,
      coverageId: ctx.coverageId,
      treatmentEventId: ctx.treatmentEventId,
      date: ctx.date,
      paidAmount: null,
      status: HISTORY_STATUS[choice],
      outcome: choice,
      verified: true,
      source: { kind: 'manual', note: '사람 확인(청구 이력)' }
    }
  ]
}

export interface EvidenceOverride {
  surgeryVerified?: boolean
  inpatientVerified?: boolean
  admissionDays?: number | null
}
export type EvidenceMap = Record<string, EvidenceOverride>

export function setEvidence(map: EvidenceMap, treatmentEventId: string, patch: EvidenceOverride): EvidenceMap {
  return { ...map, [treatmentEventId]: { ...(map[treatmentEventId] ?? {}), ...patch } }
}

/** 증빙 확인(수술확인서·입·퇴원 확인서)을 진료 이벤트에 적용한다. 확인 전 값(기본 false)은 유지한다. */
export function applyEvidence(events: TreatmentEvent[], map: EvidenceMap): TreatmentEvent[] {
  return events.map((e) => {
    const o = map[e.id]
    if (!o) return e
    const next: TreatmentEvent = { ...e }
    if (o.surgeryVerified !== undefined) next.surgeryVerified = o.surgeryVerified
    if (o.inpatientVerified !== undefined) next.inpatientVerified = o.inpatientVerified
    if (o.admissionDays !== undefined) next.admissionDays = o.admissionDays
    return next
  })
}
