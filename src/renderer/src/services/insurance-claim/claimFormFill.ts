import { defaultClaimTemplate, expandClaimValues, mergeClaimTemplate } from './claimFormDefaults'
import { insurerNamesMatch, normalizeInsurerName } from '@shared/insurance/insurerName'
import { parseRrn } from '@renderer/services/commercial/customerValidation'
import type { ClaimBoxGrid, ClaimFillMask, FillItem } from '@renderer/services/files/pdfFill'
import { isProtectedPdfError, protectedPdfMessage } from '@renderer/services/files/pdfProtection'

/**
 * 보험사 공식 청구서 양식 자동 채움 — 공통 유틸.
 *
 * - 빠른도구(③ 보험금 청구서)와 청구비서의 모바일팩스용 PDF 저장(ClaimFaxPanel)이 같은 규칙을 쓴다.
 * - 순수 함수만 둔다(서버·DOM·pdf-lib 의존 없음) → 테스트 가능.
 * - 실제 PDF 생성은 download/fill 함수를 주입받는다(fillPdf 는 한글 폰트를 불러와야 해서 지연 로드).
 */

export interface ClaimFormTemplateSlot {
  fieldKey: string
  page: number
  xf: number
  yf: number
  sizePt?: number
  /** 텍스트가 넘지 않아야 할 칸 폭(페이지 폭 대비 비율) */
  maxWidthF?: number
  /** 최대 줄 수(기본 1). 2 이상이면 개행을 보존해 여러 줄로 그린다. */
  maxLines?: number
  /** 여러 줄 글자 블록이 넘지 않아야 할 높이(페이지 높이 비율) */
  maxHeightF?: number
  /** 박스형 글자 칸(주민번호 13칸 등) — 한 글자씩 칸 가운데에 그린다 */
  boxGrid?: ClaimBoxGrid
  /** 인쇄된 안내문·라벨 자리를 흰색으로 덮는다 */
  mask?: ClaimFillMask
  /** 인쇄 라벨에 이미 붙어 있는 접미사(예: 병원·은행) — 값 끝에 같은 말이 있으면 뗀다 */
  trimSuffix?: string
  /** 'text'(기본) | 'check'(동의함 네모 V체크) | 'signature'(손으로 그린 서명 이미지) */
  kind?: 'text' | 'check' | 'signature'
  /** 서명 이미지 칸 크기(페이지 비율) */
  widthF?: number
  heightF?: number
  /** 날짜 슬롯 표기 형식 — 예: 'YYYY'(4자리 연도) · 'YYYY-MM-DD' · 'YYYY/MM/DD' · 'YYYY년 MM월 DD일' */
  format?: string
}

/** 양식 채우기 추가 옵션 — 동의 체크·서명은 화면의 메모리 상태에서만 넘긴다(저장 금지). */
export interface BuildClaimFormItemsOptions {
  /** 동의서 '동의함' 체크박스 일괄 V체크 (기본 true — 끄면 동의 칸을 비워 둔다) */
  consentChecks?: boolean
  /** 서명 패드에서 그린 서명 이미지(투명 PNG data URL). 메모리 전용 — localStorage·DB에 저장하지 않는다. */
  signatureDataUrl?: string | null
}

/** InsurerClaimForm(claimFormLibrary)과 구조가 같다 — 순환 의존 없이 받기 위한 최소 인터페이스. */
export interface ClaimFormLike {
  id: string
  insurer: string
  storagePath: string
  fileName: string | null
  template: ClaimFormTemplateSlot[]
  updatedAt: string
}

/** 빠른도구 ③ 보험금 청구서의 입력 초안(localStorage 'fc-tools-claim') 중 채움에 쓰는 값. */
export interface ClaimFormDraft {
  insurer?: string
  picked?: string[]
  policyNo?: string
  insuredName?: string
  insuredBirth?: string
  insuredPhone?: string
  /** 상해 / 질병 (Step 1 상단 토글 값 — `상해` | `질병`) */
  claimType?: string
  /** 계약자 성명 (피보험자와 동일이면 피보험자 성명) */
  policyholderName?: string
  /** 담당자(FC) 연락처 */
  fcPhone?: string
  /** 수령 계좌 방식 — `company`(당사 자동이체계좌) · `manual`(직접 입력). 없으면 옛 초안으로 보고 직접 입력으로 본다. */
  accountMode?: 'company' | 'manual'
  accidentDate?: string
  hospital?: string
  diagnosis?: string
  detail?: string
  bank?: string
  account?: string
  accountHolder?: string
}

export interface ClaimFormValuesCustomer {
  name?: string | null
  phone?: string | null
  birthDate?: string | null
  rrn?: string | null
}

export interface ClaimFormValuesDoc {
  insurer?: string | null
  policyNo?: string | null
  medicalFacts?: { date?: string; fact?: string }[]
}

export interface BuildClaimFormValuesInput {
  customer?: ClaimFormValuesCustomer | null
  draft?: ClaimFormDraft | null
  insurer?: string | null
  docs?: ClaimFormValuesDoc[] | null
  /** YYYY-MM-DD (없으면 오늘) */
  claimDate?: string | null
  /** 주민등록번호 뒷자리 7자리 — 화면 메모리 state 에서만 넘긴다(localStorage·DB 저장 금지). */
  rrnBack?: string | null
}

export interface ClaimFormPdfDeps {
  download: (form: ClaimFormLike) => Promise<{ ok: boolean; data?: ArrayBuffer; error?: string }>
  fill: (original: ArrayBuffer, items: FillItem[]) => Promise<Uint8Array>
}

export interface BuildClaimFormPdfResult {
  ok: boolean
  bytes?: Uint8Array
  itemCount?: number
  error?: string
}

/** 보험사 이름 비교용 키(공백·법인표기 정리). */
function simpleKey(name: string | null | undefined): string {
  return String(name ?? '').replace(/\s+/g, '').toLowerCase()
}

/**
 * 공식 양식 목록에서 보험사 이름이 맞는 양식 찾기.
 * 보험사명 정규화(삼성화재해상보험(주) ↔ 삼성화재, DB ↔ 동부화재 등)를 먼저 보고,
 * 안 맞으면 공백 제거 부분 문자열로 찾는다.
 */
export function findClaimForm<T extends { insurer: string }>(forms: T[], insurer: string | null | undefined): T | undefined {
  const name = String(insurer ?? '').trim()
  if (!name) return undefined
  const byNorm = forms.find((f) => insurerNamesMatch(f.insurer, name))
  if (byNorm) return byNorm
  const key = simpleKey(name)
  const normKey = normalizeInsurerName(name)
  return (
    forms.find((f) => simpleKey(f.insurer) === key || (normKey !== '' && normalizeInsurerName(f.insurer) === normKey)) ??
    forms.find((f) => {
      const fk = simpleKey(f.insurer)
      return fk.length >= 2 && key.length >= 2 && (fk.includes(key) || key.includes(fk))
    })
  )
}

function formatToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function normPersonName(name: string | null | undefined): string {
  return String(name ?? '').replace(/\s+/g, '').toLowerCase()
}

/** 청구 종류 — 저장소 코드값(`injury`/`disease`)을 청구서 표기(`상해`/`질병`)로 바꾼다. 이미 한글이면 그대로. */
export function claimTypeText(raw: string | null | undefined): string {
  const v = String(raw ?? '').trim()
  if (v === 'injury') return '상해'
  if (v === 'disease') return '질병'
  return v === '상해' || v === '질병' ? v : ''
}

/**
 * 고객 정보 + (같은 고객일 때) 빠른도구 청구서 초안 + 청구비서 판독 문서로
 * 공식 양식에 넣을 값을 만든다.
 *
 * - 고객 이름이 다르면 초안 값은 쓰지 않는다(다른 고객 서류에 값이 섞이는 것을 막는다).
 * - 증권번호는 해당 보험사와 일치할 때만 초안·판독 문서에서 가져온다.
 * - 사고일·사고경위는 초안에 없으면 판독 문서의 medicalFacts에서 보충한다.
 */
export function buildClaimFormValues(input: BuildClaimFormValuesInput): Record<string, string> {
  const out: Record<string, string> = {}
  const insurer = (input.insurer ?? '').trim()
  const customerName = (input.customer?.name ?? '').trim()
  const draft = input.draft ?? null
  const draftMatches = Boolean(draft && customerName && normPersonName(draft.insuredName) === normPersonName(customerName))

  if (draftMatches && draft) {
    const copy = (src: keyof ClaimFormDraft, dest: string): void => {
      const v = String(draft[src] ?? '').trim()
      if (v) out[dest] = v
    }
    copy('accidentDate', 'accidentDate')
    copy('hospital', 'hospital')
    copy('diagnosis', 'diagnosis')
    copy('detail', 'detail')
    copy('bank', 'bank')
    copy('account', 'account')
    if (draft.accountHolder?.trim()) out.accountHolder = draft.accountHolder.trim()
    if (draft.insuredPhone?.trim()) out.insuredPhone = draft.insuredPhone.trim()
    if (draft.insuredBirth?.trim()) out.insuredBirth = draft.insuredBirth.trim()
    // Step 1 세로형 개편에서 추가된 값 — 있는 양식·템플릿에서 같은 fieldKey 로 채워진다.
    const claimType = claimTypeText(draft.claimType)
    if (claimType) out.claimType = claimType
    copy('policyholderName', 'policyholderName')
    copy('fcPhone', 'fcPhone')
    const draftInsurerMatches =
      Boolean(insurer) &&
      (insurerNamesMatch(draft.insurer ?? '', insurer) ||
        (Array.isArray(draft.picked) && draft.picked.some((p) => insurerNamesMatch(p, insurer))))
    if (draftInsurerMatches && draft.policyNo?.trim()) out.policyNo = draft.policyNo.trim()
  }

  // 청구비서 판독 문서 — 증권번호(같은 보험사)와 진료 사실(사고일·사고경위) 보충
  const docs = input.docs ?? []
  if (!out.policyNo && insurer) {
    const doc = docs.find((d) => String(d.policyNo ?? '').trim() && insurerNamesMatch(d.insurer ?? '', insurer))
    if (doc?.policyNo) out.policyNo = String(doc.policyNo).trim()
  }
  const facts = docs
    .flatMap((d) => (Array.isArray(d.medicalFacts) ? d.medicalFacts : []))
    .filter((f) => String(f?.fact ?? '').trim())
  if (!out.accidentDate) {
    for (const f of facts) {
      const m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(String(f.date ?? ''))
      if (m) {
        out.accidentDate = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
        break
      }
    }
  }
  if (!out.detail && facts.length > 0) {
    out.detail = facts
      .slice(0, 3)
      .map((f) => String(f.fact).trim())
      .join(' / ')
  }

  // 고객 정보가 가장 정확하므로 항상 우선한다.
  if (customerName) out.insuredName = customerName
  if (input.customer?.phone?.trim()) out.insuredPhone = input.customer.phone.trim()
  const customerRrn = String(input.customer?.rrn ?? '').trim()
  // 생년월일이 비어 있으면 주민번호에서 계산한다(고객 등록 화면은 rrn 만 저장하는 경우가 많다).
  const birth = input.customer?.birthDate?.trim() || parseRrn(customerRrn)?.birthDate || customerRrn.slice(0, 6)
  if (birth) out.insuredBirth = birth
  // 주민등록번호 뒷자리 — 화면에서 받은 rrnBack(메모리) 우선, 없으면 고객 레코드의 rrn 이 13자리일 때만 그 뒤 7자리.
  const rrnBackInput = String(input.rrnBack ?? '').replace(/\D/g, '')
  const customerRrnDigits = customerRrn.replace(/\D/g, '')
  const rrnBack =
    rrnBackInput.length === 7 ? rrnBackInput : customerRrnDigits.length === 13 ? customerRrnDigits.slice(6) : ''
  if (rrnBack) out.insuredRrnBack = rrnBack
  // 수령 계좌 — 당사 자동이체계좌(accountMode 'company')면 은행·계좌번호·예금주를 청구서에 쓰지 않는다.
  // (직접 입력·옛 초안은 지금까지처럼 예금주가 비었으면 고객 성명으로 채운다 — 기존 출력 호환)
  const companyAccount = draft?.accountMode === 'company'
  if (companyAccount) {
    delete out.bank
    delete out.account
    delete out.accountHolder
  } else if (customerName && !out.accountHolder) out.accountHolder = customerName

  const claimDate = (input.claimDate ?? '').trim() || formatToday()
  if (claimDate) out.claimDate = claimDate
  // 한글 자소 분리(NFD)로 들어온 값도 완성형(NFC)으로 통일한다.
  for (const k of Object.keys(out)) out[k] = String(out[k]).normalize('NFC')
  return out
}

/**
 * 템플릿 + 입력값 → 편집기/그리기 항목. 값이 빈 칸은 건너뛴다.
 * 파생값(사고일 YY/MM/DD, 청구일 YYYY/MM/DD, 생년월일 6자리·주민번호 전체)도 함께 채운다.
 * - kind:'check' 슬롯(동의함 □)은 consentChecks 가 false 가 아닌 한 모두 V체크한다(기본 ON).
 * - kind:'signature' 슬롯은 signatureDataUrl 이 있을 때만 서명 이미지를 넣는다(없으면 서명란을 비워 둔다).
 */
export function buildClaimFormItems(
  template: ClaimFormTemplateSlot[],
  values: Record<string, string>,
  opts: BuildClaimFormItemsOptions = {}
): FillItem[] {
  const expanded = expandClaimValues(values)
  const consentOn = opts.consentChecks !== false
  const sig =
    typeof opts.signatureDataUrl === 'string' && opts.signatureDataUrl.startsWith('data:image/png')
      ? opts.signatureDataUrl
      : null
  const items: FillItem[] = []
  template.forEach((t, i) => {
    const id = `tpl-${i}-${t.fieldKey}`
    if (t.kind === 'check') {
      if (!consentOn) return
      items.push({
        id,
        page: t.page,
        xf: t.xf,
        yf: t.yf,
        kind: 'check',
        sizePt: t.sizePt ?? 11,
        fieldKey: t.fieldKey
      })
      return
    }
    if (t.kind === 'signature') {
      if (!sig) return
      items.push({
        id,
        page: t.page,
        xf: t.xf,
        yf: t.yf,
        kind: 'signature',
        signatureDataUrl: sig,
        widthF: t.widthF ?? t.maxWidthF,
        heightF: t.heightF,
        ...(t.mask ? { mask: t.mask } : {}),
        fieldKey: t.fieldKey
      })
      return
    }
    let text = String(expanded[t.fieldKey] ?? '').normalize('NFC').trim()
    if (!text) return
    // 인쇄 라벨에 이미 붙어 있는 접미사(병원·은행)가 값 끝에도 있으면 떼어 중복을 막는다(예: "테스트 병원" + 인쇄 "병원").
    if (t.trimSuffix && text.length > t.trimSuffix.length && text.endsWith(t.trimSuffix)) {
      const cut = text.slice(0, -t.trimSuffix.length).trimEnd()
      if (cut) text = cut
    }
    items.push({
      id,
      page: t.page,
      xf: t.xf,
      yf: t.yf,
      kind: 'text',
      text,
      sizePt: t.sizePt,
      maxWidthF: t.maxWidthF,
      ...(t.maxLines !== undefined ? { maxLines: t.maxLines } : {}),
      ...(t.maxHeightF !== undefined ? { maxHeightF: t.maxHeightF } : {}),
      ...(t.boxGrid ? { boxGrid: t.boxGrid } : {}),
      ...(t.mask ? { mask: t.mask } : {}),
      fieldKey: t.fieldKey
    })
  })
  return items
}

/** 양식의 저장된 위치 + 보험사 기본 위치(예: 삼성화재) → 채울 항목. */
export function buildClaimFormItemsForForm(
  form: ClaimFormLike,
  values: Record<string, string>,
  opts: BuildClaimFormItemsOptions = {}
): FillItem[] {
  const template = mergeClaimTemplate(form.template, defaultClaimTemplate(form.insurer))
  return buildClaimFormItems(template, values, opts)
}

/** 공식 양식 PDF를 내려받아 자동 채움한 PDF 바이트를 만든다. */
export async function buildFilledClaimFormPdf(
  form: ClaimFormLike,
  values: Record<string, string>,
  deps: ClaimFormPdfDeps,
  opts: BuildClaimFormItemsOptions = {}
): Promise<BuildClaimFormPdfResult> {
  const items = buildClaimFormItemsForForm(form, values, opts)
  if (items.length === 0) return { ok: false, error: '채울 항목이 없습니다.' }
  let downloaded: { ok: boolean; data?: ArrayBuffer; error?: string }
  try {
    downloaded = await deps.download(form)
  } catch {
    return { ok: false, error: '공식 양식 파일을 불러오지 못했습니다.' }
  }
  if (!downloaded.ok || !downloaded.data) return { ok: false, error: downloaded.error ?? '공식 양식 파일을 불러오지 못했습니다.' }
  try {
    const bytes = await deps.fill(downloaded.data, items)
    return { ok: true, bytes, itemCount: items.length }
  } catch (e) {
    if (isProtectedPdfError(e)) {
      const name = form.fileName || `${form.insurer} 공식 양식`
      return { ok: false, error: `${protectedPdfMessage(name)} (공식 양식은 총무·관리자가 다시 등록)` }
    }
    return { ok: false, error: '청구서 PDF를 만들지 못했습니다.' }
  }
}

const FIELD_LABELS: Record<string, string> = {
  insuredName: '성명',
  insuredBirth: '생년월일',
  insuredBirth6: '생년월일',
  insuredRrn: '주민번호',
  insuredPhone: '연락처',
  claimType: '상해/질병',
  policyholderName: '계약자',
  fcPhone: '담당자 연락처',
  policyNo: '증권번호',
  accidentDate: '사고일',
  accidentYY: '사고일',
  accidentMM: '사고일',
  accidentDD: '사고일',
  hospital: '병원명',
  diagnosis: '진단명',
  detail: '사고경위',
  bank: '은행',
  account: '계좌번호',
  accountHolder: '예금주',
  claimDate: '청구일',
  claimYYYY: '청구일',
  claimYY: '청구일',
  claimMM: '청구일',
  claimDD: '청구일',
  consentCheck: '동의서 V체크',
  signature: '서명'
}

/** 이 양식에서 실제로 채워질 항목 이름(중복 제거) — 화면 미리보기용. */
export function filledClaimFieldLabels(
  form: ClaimFormLike,
  values: Record<string, string>,
  opts: BuildClaimFormItemsOptions = {}
): string[] {
  const expanded = expandClaimValues(values)
  const template = mergeClaimTemplate(form.template, defaultClaimTemplate(form.insurer))
  const consentOn = opts.consentChecks !== false
  const hasSig = typeof opts.signatureDataUrl === 'string' && opts.signatureDataUrl.startsWith('data:image/png')
  const labels: string[] = []
  const add = (label: string): void => {
    if (!labels.includes(label)) labels.push(label)
  }
  for (const t of template) {
    if (t.kind === 'check') {
      if (consentOn) add(FIELD_LABELS.consentCheck)
      continue
    }
    if (t.kind === 'signature') {
      if (hasSig) add(FIELD_LABELS.signature)
      continue
    }
    if (!(expanded[t.fieldKey] ?? '').trim()) continue
    add(FIELD_LABELS[t.fieldKey] ?? t.fieldKey)
  }
  return labels
}
