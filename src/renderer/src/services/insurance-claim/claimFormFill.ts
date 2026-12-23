import { defaultClaimTemplate, expandClaimValues, mergeClaimTemplate } from './claimFormDefaults'
import { insurerNamesMatch, normalizeInsurerName } from '@shared/insurance/insurerName'
import type { FillItem } from '@renderer/services/files/pdfFill'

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
  const birth = input.customer?.birthDate?.trim() || String(input.customer?.rrn ?? '').trim().slice(0, 6)
  if (birth) out.insuredBirth = birth
  if (customerName && !out.accountHolder) out.accountHolder = customerName

  const claimDate = (input.claimDate ?? '').trim() || formatToday()
  if (claimDate) out.claimDate = claimDate
  return out
}

/**
 * 템플릿 + 입력값 → 편집기/그리기 항목. 값이 빈 칸은 건너뛴다.
 * 파생값(사고일 YY/MM/DD, 청구일 YYYY/MM/DD, 생년월일 6자리)도 함께 채운다.
 */
export function buildClaimFormItems(template: ClaimFormTemplateSlot[], values: Record<string, string>): FillItem[] {
  const expanded = expandClaimValues(values)
  return template
    .filter((t) => (expanded[t.fieldKey] ?? '').trim())
    .map((t, i) => ({
      id: `tpl-${i}-${t.fieldKey}`,
      page: t.page,
      xf: t.xf,
      yf: t.yf,
      kind: 'text' as const,
      text: expanded[t.fieldKey].trim(),
      sizePt: t.sizePt,
      maxWidthF: t.maxWidthF,
      fieldKey: t.fieldKey
    }))
}

/** 양식의 저장된 위치 + 보험사 기본 위치(예: 삼성화재) → 채울 항목. */
export function buildClaimFormItemsForForm(form: ClaimFormLike, values: Record<string, string>): FillItem[] {
  const template = mergeClaimTemplate(form.template, defaultClaimTemplate(form.insurer))
  return buildClaimFormItems(template, values)
}

/** 공식 양식 PDF를 내려받아 자동 채움한 PDF 바이트를 만든다. */
export async function buildFilledClaimFormPdf(
  form: ClaimFormLike,
  values: Record<string, string>,
  deps: ClaimFormPdfDeps
): Promise<BuildClaimFormPdfResult> {
  const items = buildClaimFormItemsForForm(form, values)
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
  } catch {
    return { ok: false, error: '청구서 PDF를 만들지 못했습니다.' }
  }
}

const FIELD_LABELS: Record<string, string> = {
  insuredName: '성명',
  insuredBirth: '생년월일',
  insuredBirth6: '생년월일',
  insuredPhone: '연락처',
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
  claimDD: '청구일'
}

/** 이 양식에서 실제로 채워질 항목 이름(중복 제거) — 화면 미리보기용. */
export function filledClaimFieldLabels(form: ClaimFormLike, values: Record<string, string>): string[] {
  const expanded = expandClaimValues(values)
  const template = mergeClaimTemplate(form.template, defaultClaimTemplate(form.insurer))
  const labels: string[] = []
  for (const key of new Set(template.map((t) => t.fieldKey))) {
    if (!(expanded[key] ?? '').trim()) continue
    const label = FIELD_LABELS[key] ?? key
    if (!labels.includes(label)) labels.push(label)
  }
  return labels
}
