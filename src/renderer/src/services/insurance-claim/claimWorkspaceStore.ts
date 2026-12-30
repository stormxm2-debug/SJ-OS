import { useSyncExternalStore } from 'react'
import { normalizeInsurerName } from '@shared/insurance/insurerName'
import { parseRrn } from '@renderer/services/commercial/customerValidation'
import { birthDateFromRrnFront } from './claimRrnFront'

/**
 * 보험금 청구서 작업 공용 메모리 저장소 (③ 보험금 청구서 ↔ 청구비서).
 *
 * - 두 화면(FcQuickToolsPage 안 ③ 보험금 청구서, InsuranceClaimAssistantPage 청구비서)이
 *   같은 값(고객·기본정보, 고른 보험사, 첨부 서류, 동의 V체크, 서명, 주민번호 뒷자리)을
 *   공유하도록 모듈 싱글톤 + useSyncExternalStore 구독으로 둔다.
 * - **메모리 전용(저장 금지)**: 주민등록번호 뒷자리(rrnBack 7자리) · 서명 이미지(signatureDataUrl) ·
 *   첨부 서류(attachedFiles File[]) 는 이 store 의 메모리에만 있고 localStorage·DB에 쓰지 않는다.
 *   새로고침하면 사라진다.
 * - 비민감 기본정보만 기존처럼 `fc-tools-claim` localStorage 초안으로 왕복한다
 *   (`claimDraftFromWorkspace` · `applyClaimWorkspaceDraft` — 민감 키가 초안에 들어가지 않는다).
 */

export type ClaimWorkspaceStep = 1 | 2 | 3 | 4

/** 청구 종류 — 상해 / 질병 (Step 1 맨 위 토글, 2026-12-28 세로형 개편). */
export type ClaimType = 'injury' | 'disease' | ''

/** 청구서 화면 표기 — 상해 / 질병 / 빈 값. */
export function claimTypeLabel(t: ClaimType): string {
  return t === 'injury' ? '상해' : t === 'disease' ? '질병' : ''
}

/** 수령 계좌 입력 방식 — `company`(당사 자동이체계좌) / `manual`(직접 입력). */
export type ClaimAccountMode = 'company' | 'manual'

/** Step 1(고객 · 청구 기본 정보) 입력값 중 비민감 항목. rrnBack 은 별도 메모리 전용 필드. */
export interface ClaimWorkspaceBasicInfo {
  custQuery: string
  /** 상해 / 질병 — 청구 종류 */
  claimType: ClaimType
  /** 계약자 성명 — `policyholderSameAsInsured` 가 true 면 화면·출력은 피보험자 성명을 쓴다. */
  policyholderName: string
  /** 계약자 = 피보험자와 동일 (기본 켜짐) */
  policyholderSameAsInsured: boolean
  insuredName: string
  insuredBirth: string
  insuredPhone: string
  /** 담당자(FC) 연락처 — 로그인한 직원 profiles.phone 자동 채움, 직접 수정 가능 */
  fcPhone: string
  accidentDate: string
  hospital: string
  diagnosis: string
  detail: string
  /** 수령 계좌 입력 방식 — 기본 `company`(당사 자동이체계좌) */
  accountMode: ClaimAccountMode
  bank: string
  account: string
  accountHolder: string
  policyNo: string
  claimDate: string
}

/** 계약자 표시값 — `피보험자와 동일` 이면 피보험자 성명, 아니면 직접 적은 계약자 성명. */
export function effectivePolicyholderName(
  b: Pick<ClaimWorkspaceBasicInfo, 'insuredName' | 'policyholderName' | 'policyholderSameAsInsured'>
): string {
  return b.policyholderSameAsInsured ? b.insuredName : b.policyholderName
}

/**
 * 청구서(PDF·출력)에 넣을 수령 계좌 값.
 * - `company`(당사 자동이체계좌): 보험사에 등록된 자동이체 계좌로 진행하므로 은행·계좌번호·예금주를 비워 둔다
 *   (입력해 두었던 직접 입력 값은 저장소에 그대로 남아 있다가 `manual` 로 돌리면 다시 나온다).
 * - `manual`(직접 입력): 기존과 똑같이 입력한 은행·계좌번호·예금주를 그대로 돌려준다(기존 PDF 호환).
 */
export function effectiveClaimAccount(
  b: Pick<ClaimWorkspaceBasicInfo, 'accountMode' | 'bank' | 'account' | 'accountHolder'>
): { bank: string; account: string; accountHolder: string } {
  if (b.accountMode === 'company') return { bank: '', account: '', accountHolder: '' }
  return { bank: b.bank, account: b.account, accountHolder: b.accountHolder }
}

/** 청구비서 판독한 서류 요약 중 ③ 청구서 자동 채움·팩스 제외 판단에 쓰는 최소 정보. */
export interface ClaimWorkspaceAnalysisDoc {
  fileName?: string
  docType: string
  insurer?: string | null
  policyNo?: string | null
  medicalFacts?: { date?: string; fact: string }[]
}

/** 청구비서 분석의 회사별·담보별 예상 금액 — ③ 청구서 Step 4 담보별 추천 카드·일괄 저장에 쓴다. */
export interface ClaimWorkspaceCompany {
  name: string
  items: { coverage: string; amount: number; calc?: string; basisSource?: string }[]
}

export interface ClaimWorkspaceState {
  /** 비민감 기본 정보 — 기존 localStorage 초안(fc-tools-claim)에도 유지된다. */
  basicInfo: ClaimWorkspaceBasicInfo
  /** 주민등록번호 뒷자리 7자리 — **메모리 전용** (localStorage·DB 저장 금지). */
  rrnBack: string
  /** 서명 이미지(투명 PNG data URL) — **메모리 전용** (localStorage·DB 저장 금지). */
  signatureDataUrl: string | null
  /** 동의서 ‘동의함 □’ 일괄 V체크 — 기본 켜짐. */
  consentChecked: boolean
  /** 첨부 서류(사진·PDF) — **메모리 전용** (localStorage·DB 저장 금지). */
  attachedFiles: File[]
  /** 선택한 보험사 목록(선택 순서). 마지막에 고른 곳이 현재 보험사가 된다. */
  selectedInsurers: string[]
  /** 현재(마지막으로 고른/직접 입력한) 보험사. */
  insurer: string
  /** 청구비서 AI 판독 서류 요약 — Step 4 자동 채움·팩스 제외(증권·약관) 판단에 쓴다. */
  analysisDocs: ClaimWorkspaceAnalysisDoc[]
  /** 청구비서 분석의 회사별·담보별 예상 금액 — Step 4 담보별 추천 카드·일괄 저장에 쓴다. */
  analysisCompanies: ClaimWorkspaceCompany[]
  /** 청구비서 분석 예상 총액(요약 표시용, 없으면 null). */
  analysisGrandTotal: number | null
  /** ③ 보험금 청구서의 현재 단계 — 청구비서 결과에서 Step 4로 바로 이동할 수 있게 공유한다. */
  step: ClaimWorkspaceStep
  /** 다른 화면(청구비서)에서 ③ 보험금 청구서 ‘form’ 탭으로 이동 요청을 보낸 횟수(0 = 없음). */
  formTabRequested: number
}

/** 절대 localStorage 초안·DB에 넣으면 안 되는 키 목록(테스트·문서용 상수). */
export const CLAIM_MEMORY_ONLY_KEYS = ['rrnBack', 'signatureDataUrl', 'attachedFiles'] as const

/** YYYY-MM-DD 오늘 날짜(로컬 기준). */
export function todayClaimDateIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function createInitialClaimWorkspace(): ClaimWorkspaceState {
  return {
    basicInfo: {
      custQuery: '',
      claimType: '',
      policyholderName: '',
      policyholderSameAsInsured: true,
      insuredName: '',
      insuredBirth: '',
      insuredPhone: '',
      fcPhone: '',
      accidentDate: '',
      hospital: '',
      diagnosis: '',
      detail: '',
      accountMode: 'company',
      bank: '',
      account: '',
      accountHolder: '',
      policyNo: '',
      claimDate: todayClaimDateIso()
    },
    rrnBack: '',
    signatureDataUrl: null,
    consentChecked: true,
    attachedFiles: [],
    selectedInsurers: [],
    insurer: '',
    analysisDocs: [],
    analysisCompanies: [],
    analysisGrandTotal: null,
    step: 1,
    formTabRequested: 0
  }
}

let state: ClaimWorkspaceState = createInitialClaimWorkspace()
const listeners = new Set<() => void>()

/** 현재 저장소 상태(읽기 전용 스냅샷). */
export function getClaimWorkspaceState(): ClaimWorkspaceState {
  return state
}

/** 구독 — React의 useSyncExternalStore 와 테스트에서 함께 쓴다. 해제 함수를 돌려준다. */
export function subscribeClaimWorkspace(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function emit(): void {
  for (const fn of [...listeners]) {
    try {
      fn()
    } catch {
      /* 구독자 오류가 저장소 갱신을 막지 않게 */
    }
  }
}

function setState(patch: Partial<ClaimWorkspaceState> | ((s: ClaimWorkspaceState) => Partial<ClaimWorkspaceState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...p }
  emit()
}

/** React 훅 — 구독형 store 스냅샷. */
export function useClaimWorkspace(): ClaimWorkspaceState {
  return useSyncExternalStore(subscribeClaimWorkspace, getClaimWorkspaceState, getClaimWorkspaceState)
}

// ── 기본정보(비민감) ────────────────────────────────────────────────────────────

export function patchClaimBasicInfo(patch: Partial<ClaimWorkspaceBasicInfo>): void {
  setState((s) => ({ basicInfo: { ...s.basicInfo, ...patch } }))
}

/**
 * 주민번호 앞 6자리(YYMMDD)와 뒷자리(7자리, 첫 글자 = 성별·세기 코드)로 생년월일(YYYY-MM-DD)을 만든다.
 * 뒷자리가 없으면 연도 두 자리로 세기를 추정한다(00~26 → 2000년대, 그 밖 → 1900년대).
 * 달력에 없는 날짜면 빈 문자열.
 * (세기 규칙은 Step 1 수기 입력 헬퍼 claimRrnFront.birthDateFromRrnFront 한 곳에 둔다 — 2026-12-27)
 */
export function birthDateFromRrnParts(front6: string, rrnBack?: string | null): string {
  return birthDateFromRrnFront(front6, rrnBack)
}

/**
 * 고객 레코드의 주민번호(rrn)에서 뒷자리 7자리를 뽑는다(13자리일 때만). 마스킹·부분 입력이면 빈 문자열.
 */
export function rrnBackFromCustomer(c: { rrn?: string | null } | null | undefined): string {
  const digits = String(c?.rrn ?? '').replace(/\D/g, '')
  return digits.length === 13 ? digits.slice(6) : ''
}

/**
 * 고객 레코드에서 생년월일(YYYY-MM-DD)을 구한다.
 * 앱의 고객 등록 화면은 주민번호(rrn)만 저장하고 birth_date 는 비워 두는 경우가 많아,
 * birthDate 가 없으면 주민번호에서 생년월일을 계산한다(2026-12-24 주민번호 앞자리 미표시 버그 수정).
 */
export function birthDateFromCustomer(c: { birthDate?: string | null; rrn?: string | null } | null | undefined): string {
  const given = String(c?.birthDate ?? '').trim()
  if (given) return given
  const raw = String(c?.rrn ?? '')
  const digits = raw.replace(/\D/g, '')
  const info = parseRrn(raw)
  if (info) return info.birthDate
  if (digits.length >= 6) return birthDateFromRrnParts(digits.slice(0, 6), digits.slice(6))
  return ''
}

/** Step 1 고객 검색에서 고객을 고르면 이름·연락처·생년월일·예금주를 채운다(주민 뒷자리는 메모리로만). */
export function pickClaimCustomer(c: {
  name?: string | null
  phone?: string | null
  birthDate?: string | null
  rrn?: string | null
}): void {
  const name = String(c.name ?? '').normalize('NFC')
  const phone = String(c.phone ?? '').normalize('NFC')
  const birthDate = birthDateFromCustomer(c)
  setState((s) => ({
    basicInfo: {
      ...s.basicInfo,
      insuredName: name,
      insuredPhone: phone,
      insuredBirth: birthDate,
      accountHolder: name,
      custQuery: name,
      // 계약자가 '피보험자와 동일' 이면 함께 맞춘다(직접 따로 적어 둔 계약자는 유지).
      policyholderName: s.basicInfo.policyholderSameAsInsured ? name : s.basicInfo.policyholderName
    },
    // 고객 레코드에 주민번호가 있으면 뒷자리만 메모리로 가져온다(초안·DB에 새로 저장하지 않는다).
    rrnBack: rrnBackFromCustomer(c)
  }))
}

// ── 메모리 전용 민감 항목 ────────────────────────────────────────────────────────

export function setClaimRrnBack(v: string): void {
  setState({ rrnBack: String(v ?? '').replace(/\D/g, '').slice(0, 7) })
}

export function setClaimSignatureDataUrl(dataUrl: string | null): void {
  setState({ signatureDataUrl: dataUrl })
}

export function setClaimConsentChecked(checked: boolean): void {
  setState({ consentChecked: checked })
}

/** 청구서 파일로 받을 수 있는 형식(PDF·이미지)인지. */
export function isClaimDocFile(f: { type?: string }): boolean {
  const t = String(f.type ?? '')
  return t === 'application/pdf' || t.startsWith('image/')
}

/**
 * 첨부 서류 추가 — 이름:크기 기준 중복 제거. 메모리에만 둔다.
 * @returns 새로 추가된 개수
 */
export function addClaimAttachedFiles(incoming: ArrayLike<File> | File[]): number {
  const list = Array.from(incoming as ArrayLike<File>)
  let added = 0
  setState((s) => {
    const seen = new Set(s.attachedFiles.map((f) => `${f.name}:${f.size}`))
    const next = [...s.attachedFiles]
    for (const f of list) {
      const key = `${f.name}:${f.size}`
      if (seen.has(key)) continue
      seen.add(key)
      next.push(f)
      added += 1
    }
    return added > 0 ? { attachedFiles: next } : {}
  })
  return added
}

export function removeClaimAttachedFile(index: number): void {
  setState((s) => ({ attachedFiles: s.attachedFiles.filter((_, i) => i !== index) }))
}

export function clearClaimAttachedFiles(): void {
  setState((s) => (s.attachedFiles.length === 0 ? {} : { attachedFiles: [] }))
}

// ── 보험사 선택 ────────────────────────────────────────────────────────────────

/**
 * 보험사 카드 토글 — 여러 곳 선택 가능, 마지막에 누른 곳이 현재 보험사가 된다.
 * (기존 FcQuickToolsPage 의 picked/insurer 규칙 그대로)
 */
export function toggleClaimInsurer(name: string): void {
  setState((s) => {
    const k = normalizeInsurerName(name)
    const on =
      s.selectedInsurers.some((x) => normalizeInsurerName(x) === k) ||
      (s.selectedInsurers.length === 0 && normalizeInsurerName(s.insurer) === k)
    const next = on ? s.selectedInsurers.filter((x) => normalizeInsurerName(x) !== k) : [...s.selectedInsurers, name]
    return {
      selectedInsurers: next,
      insurer: on ? (next[next.length - 1] ?? '') : name
    }
  })
}

/** 직접 입력칸 — 입력한 이름이 현재 보험사가 된다(한 곳 체크는 풀리고, 여러 곳 체크는 유지). */
export function setClaimInsurerDirect(name: string): void {
  setState((s) => ({
    insurer: name,
    selectedInsurers: s.selectedInsurers.length < 2 ? [] : s.selectedInsurers
  }))
}

export function setClaimSelectedInsurers(picked: string[], current?: string): void {
  const list = picked.map((p) => p.trim()).filter(Boolean)
  setState({ selectedInsurers: list, insurer: current ?? list[list.length - 1] ?? '' })
}

// ── 단계 · 화면 이동 연결 ────────────────────────────────────────────────────────

export function setClaimWorkspaceStep(step: ClaimWorkspaceStep): void {
  setState({ step })
}

/** 청구비서 → ③ 보험금 청구서(form 탭)로 이동 요청. `step`(기본 4) 카드로 바로 연다. */
export function requestClaimFormTab(step: ClaimWorkspaceStep = 4): void {
  setState((s) => ({ step, formTabRequested: s.formTabRequested + 1 }))
}

/** 이동 요청 소비 — FcQuickToolsPage 가 form 탭으로 전환한 뒤 부른다. */
export function consumeClaimFormTabRequest(): void {
  setState((s) => (s.formTabRequested === 0 ? {} : { formTabRequested: 0 }))
}

// ── localStorage 초안(비민감 항목만) ─────────────────────────────────────────────

/** 빠른도구 ③ 보험금 청구서 localStorage 초안 형태 — 민감 항목(rrnBack·서명·첨부서류) 없음. */
export interface ClaimWorkspaceDraft {
  insurer: string
  picked: string[]
  policyNo: string
  insuredName: string
  insuredBirth: string
  insuredPhone: string
  claimType?: ClaimType
  policyholderName?: string
  policyholderSameAsInsured?: boolean
  fcPhone?: string
  accountMode?: ClaimAccountMode
  accidentDate: string
  hospital: string
  diagnosis: string
  detail: string
  bank: string
  account: string
  accountHolder: string
  custQuery: string
}

/** 저장소 상태 → localStorage 초안. 민감 항목은 절대 포함하지 않는다. */
export function claimDraftFromWorkspace(s: ClaimWorkspaceState): ClaimWorkspaceDraft {
  const b = s.basicInfo
  const acc = effectiveClaimAccount(b)
  return {
    insurer: s.insurer,
    picked: [...s.selectedInsurers],
    policyNo: b.policyNo,
    insuredName: b.insuredName,
    insuredBirth: b.insuredBirth,
    insuredPhone: b.insuredPhone,
    claimType: b.claimType,
    policyholderName: effectivePolicyholderName(b),
    policyholderSameAsInsured: b.policyholderSameAsInsured,
    fcPhone: b.fcPhone,
    accountMode: b.accountMode,
    accidentDate: b.accidentDate,
    hospital: b.hospital,
    diagnosis: b.diagnosis,
    detail: b.detail,
    // 당사 자동이체계좌면 계좌 3칸은 청구서(PDF)에도 쓰지 않는다(직접 입력이면 기존 그대로).
    bank: acc.bank,
    account: acc.account,
    accountHolder: acc.accountHolder,
    custQuery: b.custQuery
  }
}

/** 초안이 비었는지 — 비면 null 로 넘겨 저장된 초안을 지운다. */
export function isClaimWorkspaceDraftEmpty(d: ClaimWorkspaceDraft): boolean {
  return (
    !d.insurer &&
    d.picked.length === 0 &&
    !d.policyNo &&
    !d.insuredName &&
    !d.insuredBirth &&
    !d.insuredPhone &&
    !d.claimType &&
    !d.policyholderName &&
    !d.fcPhone &&
    !d.accidentDate &&
    !d.hospital &&
    !d.diagnosis &&
    !d.detail &&
    !d.bank &&
    !d.account &&
    !d.accountHolder
  )
}

/** 저장된 초안 복원 — 비민감 항목만 반영한다(메모리 전용 항목은 건드리지 않는다). */
export function applyClaimWorkspaceDraft(d: Partial<ClaimWorkspaceDraft> | null | undefined): void {
  if (!d) return
  setState((s) => {
    const hasManualAccount = Boolean((d.bank ?? '').trim() || (d.account ?? '').trim() || (d.accountHolder ?? '').trim())
    const accountMode: ClaimAccountMode =
      d.accountMode === 'company' || d.accountMode === 'manual'
        ? d.accountMode
        : hasManualAccount
          ? 'manual'
          : s.basicInfo.accountMode
    const sameAsInsured = d.policyholderSameAsInsured ?? s.basicInfo.policyholderSameAsInsured
    return {
      insurer: d.insurer ?? s.insurer,
      selectedInsurers: Array.isArray(d.picked) ? [...d.picked] : s.selectedInsurers,
      basicInfo: {
        ...s.basicInfo,
        policyNo: d.policyNo ?? '',
        insuredName: d.insuredName ?? '',
        insuredBirth: d.insuredBirth ?? '',
        insuredPhone: d.insuredPhone ?? '',
        claimType: d.claimType ?? s.basicInfo.claimType,
        policyholderName: d.policyholderName ?? '',
        policyholderSameAsInsured: sameAsInsured,
        fcPhone: d.fcPhone ?? s.basicInfo.fcPhone,
        accountMode,
        accidentDate: d.accidentDate ?? '',
        hospital: d.hospital ?? '',
        diagnosis: d.diagnosis ?? '',
        detail: d.detail ?? '',
        bank: d.bank ?? '',
        account: d.account ?? '',
        accountHolder: d.accountHolder ?? '',
        custQuery: d.custQuery ?? ''
      }
    }
  })
}

/** 팩스로 보내지 않는 보관용 서류(증권·약관)인지 — AI 판독 docType 기준. */
export function isNeverFaxDocType(docType: string): boolean {
  const t = String(docType ?? '')
  return t.includes('증권') || t.includes('약관') || t.includes('보장분석') || t.includes('가입내역')
}

/** 첨부 서류 중 팩스로 보낼 수 있는 서류만 — AI 판독 docType 이 증권·약관인 파일은 뺀다. */
export function selectFaxableClaimFiles(files: File[], docs: ClaimWorkspaceAnalysisDoc[]): File[] {
  const byName = new Map<string, string>()
  for (const d of docs ?? []) {
    if (d.fileName) byName.set(d.fileName, d.docType || '기타')
  }
  return (files ?? []).filter((f) => {
    const dt = byName.get(f.name)
    return !(dt && isNeverFaxDocType(dt))
  })
}

// ── 청구비서 AI 결과 → 청구서 작업으로 넘기기 ────────────────────────────────────

export interface AssistantClaimCustomerLike {
  name?: string | null
  phone?: string | null
  birthDate?: string | null
  rrn?: string | null
}

export interface AssistantClaimResultLike {
  companies?: {
    name: string
    items?: { coverage: string; amount?: number | string; calc?: string; basisSource?: string }[]
  }[]
  docs?: ClaimWorkspaceAnalysisDoc[]
  grandTotal?: number
}

export interface AssistantClaimBridgeInput {
  customer?: AssistantClaimCustomerLike | null
  /** 고객 목록에 없는 이름(직접 입력)으로 분석한 경우 */
  manualName?: string | null
  result: AssistantClaimResultLike
  /** 분석에 쓴 원본 서류(File[]) — Step 4 PDF 저장에 그대로 쓴다. */
  files?: File[]
  /** 담보별 추천 카드에서 고른 보험사만 넘길 때 — 없으면 분석 결과의 회사 전체. */
  selectedInsurers?: string[] | null
}

/** 청구비서 판독 결과에서 ③ 청구서 칸에 채울 진료일·진단명·사고경위를 뽑는다. */
export function deriveClaimInfoFromResult(result: AssistantClaimResultLike): {
  accidentDate?: string
  diagnosis?: string
  detail?: string
} {
  const docs = Array.isArray(result.docs) ? result.docs : []
  const facts = docs
    .flatMap((d) => (Array.isArray(d.medicalFacts) ? d.medicalFacts : []))
    .map((f) => ({ date: String(f?.date ?? '').trim(), fact: String(f?.fact ?? '').trim() }))
    .filter((f) => f.fact !== '')
  let accidentDate: string | undefined
  const dateRe = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/
  for (const f of [...facts.map((x) => x.date), ...facts.map((x) => x.fact)]) {
    const m = dateRe.exec(f)
    if (m) {
      accidentDate = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
      break
    }
  }
  // AI 결과에는 별도 '진단명' 필드가 없어, 판독된 진료 사실의 첫 문장을 진단명 칸 후보로 쓴다.
  const diagnosis = facts[0] ? facts[0].fact.slice(0, 60) : undefined
  const detail = facts.length > 0 ? facts.slice(0, 3).map((f) => f.fact).join(' / ') : undefined
  return { accidentDate, diagnosis, detail }
}

export interface AssistantWorkspaceBridge {
  basicInfo: Partial<ClaimWorkspaceBasicInfo>
  rrnBack: string | null
  selectedInsurers: string[]
  insurer: string
  attachedFiles: File[] | null
  analysisDocs: ClaimWorkspaceAnalysisDoc[]
  analysisCompanies: ClaimWorkspaceCompany[]
  analysisGrandTotal: number | null
}

/** 순수 변환 — 청구비서 결과를 저장소에 넣을 값으로 바꾼다(테스트 대상). */
export function buildAssistantWorkspaceBridge(input: AssistantClaimBridgeInput): AssistantWorkspaceBridge {
  const result = input.result ?? {}
  const companyNames: string[] = []
  const seen = new Set<string>()
  for (const c of result.companies ?? []) {
    const name = String(c?.name ?? '').trim()
    if (!name) continue
    const key = normalizeInsurerName(name) || name
    if (seen.has(key)) continue
    seen.add(key)
    companyNames.push(name)
  }
  const derived = deriveClaimInfoFromResult(result)
  const basicInfo: Partial<ClaimWorkspaceBasicInfo> = {}
  const custName = String(input.customer?.name ?? '').trim() || String(input.manualName ?? '').trim()
  if (custName) basicInfo.insuredName = custName.normalize('NFC')
  const phone = String(input.customer?.phone ?? '').trim()
  if (phone) basicInfo.insuredPhone = phone.normalize('NFC')
  const birth = birthDateFromCustomer(input.customer)
  if (birth) basicInfo.insuredBirth = birth
  if (derived.accidentDate) basicInfo.accidentDate = derived.accidentDate
  if (derived.diagnosis) basicInfo.diagnosis = derived.diagnosis
  if (derived.detail) basicInfo.detail = derived.detail

  const customerRrnBack = rrnBackFromCustomer(input.customer)
  const docs = Array.isArray(result.docs)
    ? result.docs.map((d) => ({
        fileName: d.fileName,
        docType: d.docType || '기타',
        insurer: d.insurer ?? null,
        policyNo: d.policyNo ?? null,
        medicalFacts: Array.isArray(d.medicalFacts) ? d.medicalFacts : []
      }))
    : []
  // 회사별·담보별 예상 금액 — Step 4 추천 카드·일괄 저장이 같은 분석을 다시 쓸 수 있게 함께 넘긴다.
  const analysisCompanies: ClaimWorkspaceCompany[] = (result.companies ?? [])
    .map((c) => ({
      name: String(c?.name ?? '').trim(),
      items: (Array.isArray(c?.items) ? c.items : [])
        .map((it) => {
          const raw = typeof it?.amount === 'number' ? it.amount : Number(String(it?.amount ?? '').replace(/[^\d.-]/g, ''))
          return {
            coverage: String(it?.coverage ?? '').trim(),
            amount: Number.isFinite(raw) ? Math.round(raw) : 0,
            ...(it?.calc ? { calc: String(it.calc) } : {}),
            ...(it?.basisSource ? { basisSource: String(it.basisSource) } : {})
          }
        })
        .filter((it) => it.coverage !== '')
    }))
    .filter((c) => c.name !== '')
  // 추천 카드에서 고른 보험사만 넘겼으면 그 목록으로(중복 제거), 없으면 분석 결과의 회사 전체.
  const overrideNames: string[] = []
  const overrideSeen = new Set<string>()
  for (const n of input.selectedInsurers ?? []) {
    const name = String(n ?? '').trim()
    if (!name) continue
    const key = normalizeInsurerName(name) || name
    if (overrideSeen.has(key)) continue
    overrideSeen.add(key)
    overrideNames.push(name)
  }
  const chosenInsurers = overrideNames.length > 0 ? overrideNames : companyNames
  const files = Array.isArray(input.files) ? input.files.slice() : []
  return {
    basicInfo,
    rrnBack: customerRrnBack || null,
    selectedInsurers: chosenInsurers,
    insurer: chosenInsurers[chosenInsurers.length - 1] ?? '',
    attachedFiles: files.length > 0 ? files : null,
    analysisDocs: docs,
    analysisCompanies,
    analysisGrandTotal: typeof result.grandTotal === 'number' ? result.grandTotal : null
  }
}

/** 청구비서 결과 화면의 [이 결과로 청구서 만들기 →] — 결과를 저장소에 넣고 Step 4로 맞춘다. */
export function applyAssistantResultToWorkspace(input: AssistantClaimBridgeInput): void {
  const bridge = buildAssistantWorkspaceBridge(input)
  setState((s) => {
    const cur = s.basicInfo
    const merged: ClaimWorkspaceBasicInfo = { ...cur, ...bridge.basicInfo }
    // 사고경위는 사용자가 이미 적어 둔 내용이 있으면 덮어쓰지 않는다.
    if (cur.detail.trim()) merged.detail = cur.detail
    // 예금주가 비어 있으면 방금 채운 성명으로 채운다(기존 고객 선택 동작과 동일).
    if (!cur.accountHolder.trim() && merged.insuredName) merged.accountHolder = merged.insuredName
    return {
      basicInfo: merged,
      rrnBack: bridge.rrnBack ?? s.rrnBack,
      selectedInsurers: bridge.selectedInsurers.length > 0 ? bridge.selectedInsurers : s.selectedInsurers,
      insurer: bridge.selectedInsurers.length > 0 ? bridge.insurer : s.insurer,
      attachedFiles: bridge.attachedFiles ?? s.attachedFiles,
      analysisDocs: bridge.analysisDocs,
      analysisCompanies: bridge.analysisCompanies,
      analysisGrandTotal: bridge.analysisGrandTotal,
      step: 4
    }
  })
}

// ── 보험금 발굴 → 청구비서·③ 청구서로 넘기기 ───────────────────────────────────

/** 보험금 발굴이 찾은 대표 진료 1건 — ③ 청구서 기본값(사고일·병원·진단명·경위) 자동 채움에 쓴다. */
export interface ClaimFinderTreatmentInfo {
  /** 진료일 YYYYMMDD 또는 YYYY-MM-DD */
  date?: string | null
  hospital?: string | null
  diagnosis?: string | null
  procedure?: string | null
  treatType?: string | null
}

/** YYYYMMDD·YYYY-MM-DD → YYYY-MM-DD (달력에 없는 날짜는 빈 문자열). */
export function isoDateFromYmd(v: unknown): string {
  const d = String(v ?? '').replace(/\D/g, '')
  if (d.length !== 8) return ''
  const y = Number(d.slice(0, 4))
  const m = Number(d.slice(4, 6))
  const day = Number(d.slice(6, 8))
  if (m < 1 || m > 12 || day < 1 || day > 31) return ''
  const dt = new Date(Date.UTC(y, m - 1, day))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== day) return ''
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
}

/**
 * 발굴한 진료 1건 → ③ 청구서 기본값. 값이 없는 칸은 건드리지 않는다.
 * 경위는 "2025.06.01 C병원 외래 진료 — 대장암 · 수술: 결장절제술" 꼴로 확인된 사실만 적는다.
 */
export function claimFinderTreatmentFields(t?: ClaimFinderTreatmentInfo | null): Partial<ClaimWorkspaceBasicInfo> {
  if (!t) return {}
  const out: Partial<ClaimWorkspaceBasicInfo> = {}
  const iso = isoDateFromYmd(t.date)
  if (iso) out.accidentDate = iso
  const hospital = String(t.hospital ?? '').trim().normalize('NFC')
  if (hospital) out.hospital = hospital
  const diagnosis = String(t.diagnosis ?? '').trim().normalize('NFC')
  const procedure = String(t.procedure ?? '').trim().normalize('NFC')
  const primary = diagnosis || procedure
  if (primary) out.diagnosis = primary
  const treatType = String(t.treatType ?? '').trim().normalize('NFC')
  const head: string[] = []
  if (iso) head.push(iso.replace(/-/g, '.'))
  if (hospital) head.push(hospital)
  if (treatType) head.push(`${treatType} 진료`)
  let detail = head.join(' ')
  if (primary) detail = detail ? `${detail} — ${primary}` : primary
  if (procedure && procedure !== primary) detail += `${detail ? ' ' : ''}· 수술: ${procedure}`
  if (detail.trim()) out.detail = detail.trim()
  return out
}

export interface ClaimFinderBridgeCandidateLike {
  status?: string
  treatmentEventIds?: string[]
}
export interface ClaimFinderBridgeEventLike {
  id: string
  date?: string
  institution?: string
  treatType?: string
  diagnosisName?: string | null
  procedureName?: string | null
}

const CLAIM_FINDER_BRIDGE_STATUS_ORDER = ['CONFIRMED_CONDITIONS', 'POTENTIAL', 'NEED_DOCUMENTS', 'ALREADY_PAID', 'EXCLUDED']

/**
 * 발굴 후보 중 '지금 청구할 대표 진료 1건'을 고른다 — 조건 확인 → 가능성 → 서류 필요 순.
 * 같은 진료에 여러 담보 후보가 붙어도 진료 이벤트 하나만 돌려준다. 없으면 null.
 */
export function representativeClaimTreatment(
  candidates: ClaimFinderBridgeCandidateLike[] | null | undefined,
  events: ClaimFinderBridgeEventLike[] | null | undefined
): ClaimFinderBridgeEventLike | null {
  const list = Array.isArray(candidates) ? candidates : []
  const byId = new Map((Array.isArray(events) ? events : []).map((e) => [e.id, e]))
  const pick = (c: ClaimFinderBridgeCandidateLike | null | undefined): ClaimFinderBridgeEventLike | null => {
    const id = Array.isArray(c?.treatmentEventIds) ? c!.treatmentEventIds![0] : undefined
    return id ? (byId.get(id) ?? null) : null
  }
  for (const status of CLAIM_FINDER_BRIDGE_STATUS_ORDER) {
    for (const c of list) {
      if (c?.status !== status) continue
      const ev = pick(c)
      if (ev) return ev
    }
  }
  for (const c of list) {
    const ev = pick(c)
    if (ev) return ev
  }
  return null
}

export interface ClaimFinderBridgeInput {
  customer?: AssistantClaimCustomerLike | null
  /** 고객 목록에 없는 이름(직접 입력)으로 발굴한 경우 */
  manualName?: string | null
  /** 발굴 결과(검토 후보)에서 나온 보험사 이름들 — 중복은 정규화 키로 합친다. */
  insurers?: string[] | null
  /** 발굴한 대표 진료 1건 — 있으면 ③ 청구서 사고일·병원·진단명·경위를 자동으로 채운다. */
  treatment?: ClaimFinderTreatmentInfo | null
}

/**
 * 보험금 발굴 결과의 고객·보험사·대표 진료를 ③ 청구서 작업 공간에 반영한다.
 * 발굴은 새 사건 기준이므로 이전 분석(서류·판독결과·예상금액)과 이전 입력은 비우고,
 * 고객 신상 정보·고른 보험사·발굴한 진료 1건의 사고일/병원/진단명/경위만 채운다(주민 뒷자리는 메모리 전용).
 * (단계 이동은 호출하는 쪽에서 setClaimWorkspaceStep / requestClaimFormTab 로 정한다)
 */
export function applyClaimFinderSelectionToWorkspace(input: ClaimFinderBridgeInput): void {
  const fresh = createInitialClaimWorkspace()
  const treat = claimFinderTreatmentFields(input.treatment)
  const name = (String(input.customer?.name ?? '').trim() || String(input.manualName ?? '').trim()).normalize('NFC')
  const phone = String(input.customer?.phone ?? '').trim().normalize('NFC')
  const birth = birthDateFromCustomer(input.customer)
  const insurers: string[] = []
  const seen = new Set<string>()
  for (const raw of input.insurers ?? []) {
    const n = String(raw ?? '').trim()
    if (!n) continue
    const k = normalizeInsurerName(n) || n
    if (seen.has(k)) continue
    seen.add(k)
    insurers.push(n)
  }
  setState((s) => ({
    basicInfo: {
      ...fresh.basicInfo,
      insuredName: name,
      insuredPhone: phone,
      insuredBirth: birth,
      accountHolder: name,
      custQuery: name,
      ...treat
    },
    rrnBack: rrnBackFromCustomer(input.customer),
    // 서명·동의 설정은 사용자가 이미 해 둔 값을 유지하려고 건드리지 않으나, 이전 분석의 서류·판독결과는 이 사건의 것이 아니므로 비운다.
    signatureDataUrl: s.signatureDataUrl,
    consentChecked: s.consentChecked,
    attachedFiles: [],
    selectedInsurers: insurers,
    insurer: insurers[insurers.length - 1] ?? '',
    analysisDocs: [],
    analysisCompanies: [],
    analysisGrandTotal: null
  }))
}

// ── 초기화 ──────────────────────────────────────────────────────────────────

/** 청구서 작업 전체 초기화 — 메모리 전용 항목도 함께 비운다(claimDate 는 오늘로, 동의 V체크 기본 켜짐). */
export function resetClaimWorkspace(): void {
  const fresh = createInitialClaimWorkspace()
  setState(() => ({ ...fresh }))
}
