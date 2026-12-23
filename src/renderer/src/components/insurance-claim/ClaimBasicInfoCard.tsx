import { useMemo, useRef, useState } from 'react'
import { ArrowRight, PencilLine, Search } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useOutsideClose } from '@renderer/hooks/useOutsideClose'
import { birthToYYMMDD } from '@renderer/services/insurance-claim/claimFormDefaults'
import { ClaimStepHeading } from './ClaimStepBar'
import { NfcInput, NfcTextarea, hasSplitJamo } from './ClaimTextFields'

/** Step 1(고객 · 청구 기본 정보)이 편집하는 값 — 주민 뒷자리(rrnBack)는 메모리 state 전용. */
export interface ClaimBasicInfoValues {
  custQuery: string
  insuredName: string
  insuredBirth: string
  rrnBack: string
  insuredPhone: string
  accidentDate: string
  hospital: string
  diagnosis: string
  detail: string
  bank: string
  account: string
  accountHolder: string
  policyNo: string
  claimDate: string
}

export interface ClaimBasicInfoCardProps {
  values: ClaimBasicInfoValues
  onChange: (patch: Partial<ClaimBasicInfoValues>) => void
  customers: CustomerRecord[]
  onPickCustomer: (id: string) => void
  onNext: () => void
}

/** 초압축 입력칸 — 44px 터치 타겟은 유지하고 글자·패딩을 조여 한 화면에 다 들어오게. */
const compactInputCls =
  'min-h-[44px] w-full rounded-xl border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[14.5px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]'

/** 라벨(12px)·에러(11.5px)를 위아래 최소 여백으로 — 필수(*)는 성명만. */
function MiniField({
  label,
  required = false,
  error,
  htmlFor,
  title,
  children
}: {
  label: string
  required?: boolean
  error?: string
  htmlFor?: string
  title?: string
  children: JSX.Element
}): JSX.Element {
  return (
    <div className="block min-w-0">
      <label htmlFor={htmlFor} title={title} className="mb-0.5 block text-[12px] font-bold leading-tight text-[#475569]">
        {label}
        {required ? (
          <span className="ml-0.5 text-[#be123c]" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      {children}
      {error ? (
        <p role="alert" className="mt-0.5 text-[11.5px] font-semibold leading-tight text-[#be123c]">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Step 1 — 고객 · 청구 기본 정보 (초압축 카드).
 *
 * 김세종님 피드백("첫번째 고객정보입력하는칸이 너무 흩어져있어") 반영:
 * 세 소제목 + 넓은 여백으로 길게 흩어졌던 칸을 한눈에 다 보이는 타이트한 그리드로 정리했다.
 *   ① 고객 검색 + [직접 입력] 한 줄
 *   ② 성명* | 생년월일 | 주민 뒷자리(7) | 연락처
 *   ③ 사고일 | 병원명 | 진단명 | 청구일
 *   ④ 사고경위 (2줄)
 *   ⑤ 은행 | 계좌번호 | 예금주 | 증권번호
 * 데스크톱 4열 / 모바일 2열(아주 좁으면 1열), 패딩 p-3·gap-2.
 * 입력칸은 공용 NfcInput/NfcTextarea(PR #490 한글 IME 핫픽스) 그대로 재사용한다.
 */
export default function ClaimBasicInfoCard({
  values,
  onChange,
  customers,
  onPickCustomer,
  onNext
}: ClaimBasicInfoCardProps): JSX.Element {
  const [custOpen, setCustOpen] = useState(false)
  const custRef = useRef<HTMLDivElement>(null)
  useOutsideClose(custRef, custOpen, () => setCustOpen(false))
  const [triedNext, setTriedNext] = useState(false)

  const birth6 = useMemo(() => birthToYYMMDD(values.insuredBirth) ?? '', [values.insuredBirth])

  // 이름·연락처로 내 고객 검색 (등록 안 된 고객은 그대로 직접 입력)
  const custMatches = useMemo(() => {
    const q = values.custQuery.replace(/\s/g, '').toLowerCase()
    if (!q) return []
    const digits = q.replace(/\D/g, '')
    return customers
      .filter(
        (c) =>
          (c.name ?? '').replace(/\s/g, '').toLowerCase().includes(q) ||
          (digits.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(digits))
      )
      .slice(0, 8)
  }, [values.custQuery, customers])

  const allowDirect = values.custQuery.trim().length > 0

  const nameMissing = !values.insuredName.trim()
  const nameError = nameMissing && triedNext
    ? '성명을 입력하세요.'
    : hasSplitJamo(values.insuredName)
      ? '자모가 분리됐습니다 — 지우고 다시 입력해 주세요.'
      : undefined

  const goNext = (): void => {
    if (nameMissing) {
      setTriedNext(true)
      document.getElementById('claim-basic-name')?.focus()
      return
    }
    onNext()
  }

  const useDirectCustomer = (): void => {
    const direct = values.custQuery.trim().normalize('NFC')
    if (!direct) return
    onChange({ insuredName: direct, accountHolder: direct })
    setCustOpen(false)
  }

  return (
    <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a] sm:p-4" aria-label="고객 · 청구 기본 정보">
      <ClaimStepHeading step={1} title="고객 · 청구 기본 정보" desc="* 성명만 필수 — 나머지는 비워 두어도 됩니다." />

      {/* ① 고객 검색 + [직접 입력] 한 줄 */}
      <div ref={custRef} className="relative mt-2.5">
        <div className="flex items-stretch gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748b]" />
            <NfcInput
              value={values.custQuery}
              onValue={(v) => {
                onChange({ custQuery: v })
                setCustOpen(true)
              }}
              onFocus={() => setCustOpen(true)}
              placeholder="고객 검색 — 이름 또는 연락처 (내 고객이면 자동 입력)"
              aria-label="고객 검색"
              className={`${compactInputCls} pl-8`}
            />
          </div>
          <button
            type="button"
            onClick={useDirectCustomer}
            disabled={!allowDirect}
            title={allowDirect ? undefined : '검색칸에 이름을 적으면 직접 입력할 수 있습니다'}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13.5px] font-bold text-[#334155] hover:border-[#2272eb] hover:bg-[#f1f5f9] disabled:opacity-50"
          >
            <PencilLine className="h-3.5 w-3.5" aria-hidden="true" /> 직접 입력
          </button>
        </div>
        {custOpen && allowDirect ? (
          <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-xl border border-[#e2e8f0] bg-white text-[#0e1e3a] shadow-lg">
            {custMatches.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  onPickCustomer(c.id)
                  setCustOpen(false)
                }}
                className="flex min-h-[44px] w-full items-center justify-between gap-2 border-b border-[#f1f5f9] px-3 py-2 text-left text-[14px] hover:bg-[#e8f3ff]"
              >
                <span className="font-bold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                <span className="text-[12.5px] text-[#64748b]">{[c.birthDate, c.phone].filter(Boolean).join(' · ') || '연락처 없음'}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={useDirectCustomer}
              className="flex min-h-[44px] w-full items-center gap-1.5 bg-[#f8fafc] px-3 py-2 text-left text-[13.5px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
            >
              <PencilLine className="h-3.5 w-3.5 shrink-0" />
              {custMatches.length === 0 ? `등록된 고객 없음 — "${values.custQuery.trim()}" 직접 입력` : `"${values.custQuery.trim()}" 직접 입력`}
            </button>
          </div>
        ) : null}
      </div>

      {/* ② 성명* | 생년월일 | 주민 뒷자리(7) | 연락처 */}
      <div className="mt-2.5 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <MiniField label="피보험자 성명" required error={nameError} htmlFor="claim-basic-name">
          <NfcInput
            id="claim-basic-name"
            value={values.insuredName}
            onValue={(v) => onChange({ insuredName: v })}
            aria-invalid={nameError === '성명을 입력하세요.' || undefined}
            className={compactInputCls}
          />
        </MiniField>
        <MiniField label="생년월일" htmlFor="claim-basic-birth">
          <input
            id="claim-basic-birth"
            type="date"
            value={values.insuredBirth}
            onChange={(e) => onChange({ insuredBirth: e.target.value })}
            className={compactInputCls}
          />
        </MiniField>
        <MiniField
          label="주민 뒷자리 (7자리)"
          htmlFor="claim-basic-rrn"
          title="뒷자리는 메모리에만 두고 저장하지 않습니다(새로고침 시 초기화)"
        >
          <div className="flex items-center gap-1">
            <span className="flex min-h-[44px] shrink-0 items-center rounded-lg bg-[#f1f5f9] px-1.5 text-[12.5px] font-bold tabular-nums text-[#334155]">
              {birth6 || '생년월일'}-
            </span>
            <NfcInput
              id="claim-basic-rrn"
              inputMode="numeric"
              autoComplete="off"
              maxLength={7}
              aria-label="주민등록번호 뒷자리 7자리"
              value={values.rrnBack}
              onValue={(v) => onChange({ rrnBack: v.replace(/\D/g, '').slice(0, 7) })}
              placeholder="1234567"
              className={`${compactInputCls} min-w-0`}
            />
          </div>
        </MiniField>
        <MiniField label="연락처" htmlFor="claim-basic-phone">
          <NfcInput
            id="claim-basic-phone"
            inputMode="tel"
            value={values.insuredPhone}
            onValue={(v) => onChange({ insuredPhone: v })}
            className={compactInputCls}
          />
        </MiniField>
      </div>

      {/* ③ 사고일 | 병원명 | 진단명 | 청구일 */}
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <MiniField label="사고(발병)일" htmlFor="claim-basic-accident">
          <input
            id="claim-basic-accident"
            type="date"
            value={values.accidentDate}
            onChange={(e) => onChange({ accidentDate: e.target.value })}
            className={compactInputCls}
          />
        </MiniField>
        <MiniField label="병원명" htmlFor="claim-basic-hospital">
          <NfcInput id="claim-basic-hospital" value={values.hospital} onValue={(v) => onChange({ hospital: v })} className={compactInputCls} />
        </MiniField>
        <MiniField label="진단명" htmlFor="claim-basic-diagnosis">
          <NfcInput id="claim-basic-diagnosis" value={values.diagnosis} onValue={(v) => onChange({ diagnosis: v })} className={compactInputCls} />
        </MiniField>
        <MiniField label="청구일" htmlFor="claim-basic-claim-date">
          <input
            id="claim-basic-claim-date"
            type="date"
            value={values.claimDate}
            onChange={(e) => onChange({ claimDate: e.target.value })}
            className={compactInputCls}
          />
        </MiniField>
      </div>

      {/* ④ 사고경위 — 2줄 컴팩트 */}
      <div className="mt-2">
        <MiniField label="사고 경위 · 치료 내용" htmlFor="claim-basic-detail">
          <NfcTextarea
            id="claim-basic-detail"
            value={values.detail}
            onValue={(v) => onChange({ detail: v })}
            rows={2}
            className={`${compactInputCls} min-h-[56px] resize-y py-2 leading-5`}
          />
        </MiniField>
      </div>

      {/* ⑤ 은행 | 계좌번호 | 예금주 | 증권번호 */}
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <MiniField label="은행" htmlFor="claim-basic-bank">
          <NfcInput id="claim-basic-bank" value={values.bank} onValue={(v) => onChange({ bank: v })} className={compactInputCls} />
        </MiniField>
        <MiniField label="계좌번호" htmlFor="claim-basic-account">
          <NfcInput
            id="claim-basic-account"
            inputMode="numeric"
            value={values.account}
            onValue={(v) => onChange({ account: v })}
            className={compactInputCls}
          />
        </MiniField>
        <MiniField
          label="예금주"
          htmlFor="claim-basic-holder"
          error={hasSplitJamo(values.accountHolder) ? '자모가 분리됐습니다 — 지우고 다시 입력해 주세요.' : undefined}
        >
          <NfcInput
            id="claim-basic-holder"
            value={values.accountHolder}
            onValue={(v) => onChange({ accountHolder: v })}
            className={compactInputCls}
          />
        </MiniField>
        <MiniField label="증권번호" htmlFor="claim-basic-policy">
          <NfcInput id="claim-basic-policy" value={values.policyNo} onValue={(v) => onChange({ policyNo: v })} className={compactInputCls} />
        </MiniField>
      </div>

      <div className="mt-2.5 flex flex-col-reverse gap-1.5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[11.5px] leading-4 text-[#64748b]">주민 뒷자리·서명은 메모리에만 두고 저장하지 않습니다(새로고침 시 초기화).</p>
        <button
          type="button"
          onClick={goNext}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2 text-[14.5px] font-extrabold text-white hover:brightness-110 sm:w-auto"
        >
          다음: 보험사 선택 <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </section>
  )
}
