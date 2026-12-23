import { useMemo, useRef, useState } from 'react'
import { ArrowRight, PencilLine, Search, Stethoscope, User, Wallet } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useOutsideClose } from '@renderer/hooks/useOutsideClose'
import { birthToYYMMDD } from '@renderer/services/insurance-claim/claimFormDefaults'
import { ClaimStepHeading } from './ClaimStepBar'
import { Field, NfcInput, NfcTextarea, claimInputCls, hasSplitJamo } from './ClaimTextFields'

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

function SectionTitle({ icon, children }: { icon: JSX.Element; children: string }): JSX.Element {
  return (
    <h3 className="flex items-center gap-1.5 text-[13.5px] font-extrabold text-[#1b64da]">
      {icon}
      {children}
    </h3>
  )
}

/**
 * Step 1 — 고객 · 청구 기본 정보 카드.
 * 한 카드 안을 '고객 정보 / 사고·진료 정보 / 계좌·증권' 세 소제목으로 나누고,
 * 데스크톱 2열·모바일 1열 그리드로 놓는다. 입력칸은 공용 NfcInput/NfcTextarea(한글 IME 안전) 재사용.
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
  const rrnFull = birth6 && values.rrnBack.length === 7 ? `${birth6}-${values.rrnBack}` : birth6
  // 안내문에 보여 줄 주민번호 예시 — 뒷자리를 다 넣으면 실제 값, 아니면 990419-1234567 예시.
  const rrnPreview = birth6 && values.rrnBack.length === 7 ? `${birth6}-${values.rrnBack}` : `${birth6 || '990419'}-1234567`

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
      ? '성명이 자모 분리된 것 같습니다(예: 김ㅅ제ㅗㅇ) — 지우고 다시 입력해 주세요.'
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
    onChange({ insuredName: direct, accountHolder: direct })
    setCustOpen(false)
  }

  return (
    <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="고객 · 청구 기본 정보">
      <ClaimStepHeading step={1} title="고객 · 청구 기본 정보" desc="* 표시는 꼭 필요한 항목입니다. 나머지는 비워 두어도 괜찮습니다." />

      {/* ── 고객 정보 ── */}
      <div className="mt-4 space-y-3">
        <SectionTitle icon={<User className="h-4 w-4" />}>고객 정보</SectionTitle>

        <div ref={custRef} className="relative">
          <Field label="고객 검색 (내 고객이면 이름·연락처 자동 입력)">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748b]" />
              <NfcInput
                value={values.custQuery}
                onValue={(v) => {
                  onChange({ custQuery: v })
                  setCustOpen(true)
                }}
                onFocus={() => setCustOpen(true)}
                placeholder="고객 이름 또는 연락처"
                className={`${claimInputCls} pl-9`}
              />
            </div>
          </Field>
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
                  className="flex min-h-[44px] w-full items-center justify-between gap-2 border-b border-[#f1f5f9] px-3 py-2.5 text-left text-[15px] hover:bg-[#e8f3ff]"
                >
                  <span className="font-bold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                  <span className="text-[13.5px] text-[#64748b]">{[c.birthDate, c.phone].filter(Boolean).join(' · ') || '연락처 없음'}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={useDirectCustomer}
                className="flex min-h-[44px] w-full items-center gap-1.5 bg-[#f8fafc] px-3 py-2.5 text-left text-[14.5px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
              >
                <PencilLine className="h-3.5 w-3.5 shrink-0" />
                {custMatches.length === 0 ? `등록된 고객이 없습니다 — "${values.custQuery.trim()}" 직접 입력` : `"${values.custQuery.trim()}" 직접 입력`}
              </button>
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="피보험자 성명" required error={nameError}>
            <NfcInput
              id="claim-basic-name"
              value={values.insuredName}
              onValue={(v) => onChange({ insuredName: v })}
              aria-invalid={nameError === '성명을 입력하세요.' || undefined}
              className={claimInputCls}
            />
          </Field>
          <Field label="생년월일">
            <input
              type="date"
              value={values.insuredBirth}
              onChange={(e) => onChange({ insuredBirth: e.target.value })}
              className={claimInputCls}
            />
          </Field>
          <Field
            label="주민등록번호 뒷자리 (7자리, 선택)"
            hint={
              <>
                뒷자리는 이 화면 메모리에만 두고 저장하지 않습니다 — 새로고침하면 지워집니다. 입력하면 PDF 주민번호 칸에{' '}
                <b className="text-[#334155]">{rrnPreview}</b> 전체가 들어갑니다.
              </>
            }
          >
            <div className="flex items-center gap-2">
              <span className="flex min-h-[44px] shrink-0 items-center rounded-lg bg-[#f1f5f9] px-2.5 text-[14px] font-bold tabular-nums text-[#334155]">
                {birth6 || '생년월일'}-
              </span>
              <NfcInput
                inputMode="numeric"
                autoComplete="off"
                maxLength={7}
                aria-label="주민등록번호 뒷자리 7자리"
                value={values.rrnBack}
                onValue={(v) => onChange({ rrnBack: v.replace(/\D/g, '').slice(0, 7) })}
                placeholder="예) 1234567"
                className={claimInputCls}
              />
            </div>
          </Field>
          <Field label="연락처">
            <NfcInput inputMode="tel" value={values.insuredPhone} onValue={(v) => onChange({ insuredPhone: v })} className={claimInputCls} />
          </Field>
        </div>
      </div>

      <hr className="my-4 border-[#e2e8f0]" />

      {/* ── 사고 · 진료 정보 ── */}
      <div className="space-y-3">
        <SectionTitle icon={<Stethoscope className="h-4 w-4" />}>사고 · 진료 정보</SectionTitle>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="사고(발병)일">
            <input type="date" value={values.accidentDate} onChange={(e) => onChange({ accidentDate: e.target.value })} className={claimInputCls} />
          </Field>
          <Field label="병원명">
            <NfcInput value={values.hospital} onValue={(v) => onChange({ hospital: v })} className={claimInputCls} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3">
          <Field label="진단명">
            <NfcInput value={values.diagnosis} onValue={(v) => onChange({ diagnosis: v })} className={claimInputCls} />
          </Field>
          <Field label="사고 경위 · 치료 내용">
            <NfcTextarea
              value={values.detail}
              onValue={(v) => onChange({ detail: v })}
              rows={3}
              className={[claimInputCls, 'min-h-[88px] resize-y leading-6'].join(' ')}
            />
          </Field>
        </div>
      </div>

      <hr className="my-4 border-[#e2e8f0]" />

      {/* ── 계좌 · 증권 ── */}
      <div className="space-y-3">
        <SectionTitle icon={<Wallet className="h-4 w-4" />}>계좌 · 증권</SectionTitle>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="은행">
            <NfcInput value={values.bank} onValue={(v) => onChange({ bank: v })} className={claimInputCls} />
          </Field>
          <Field label="계좌번호">
            <NfcInput inputMode="numeric" value={values.account} onValue={(v) => onChange({ account: v })} className={claimInputCls} />
          </Field>
          <Field
            label="예금주"
            error={
              hasSplitJamo(values.accountHolder)
                ? '예금주가 자모 분리된 것 같습니다(예: 김ㅅ제ㅗㅇ) — 지우고 다시 입력해 주세요.'
                : undefined
            }
          >
            <NfcInput value={values.accountHolder} onValue={(v) => onChange({ accountHolder: v })} className={claimInputCls} />
          </Field>
          <Field label="증권번호">
            <NfcInput value={values.policyNo} onValue={(v) => onChange({ policyNo: v })} className={claimInputCls} />
          </Field>
          <Field label="청구일">
            <input type="date" value={values.claimDate} onChange={(e) => onChange({ claimDate: e.target.value })} className={claimInputCls} />
          </Field>
        </div>
      </div>

      <div className="mt-5 flex justify-end">
        <button
          type="button"
          onClick={goNext}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-5 py-3 text-[15px] font-extrabold text-white hover:brightness-110 sm:w-auto"
        >
          다음: 보험사 선택 <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </section>
  )
}
