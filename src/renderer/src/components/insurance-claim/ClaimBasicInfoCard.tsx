import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, PencilLine, Search } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useOutsideClose } from '@renderer/hooks/useOutsideClose'
import { birthToYYMMDD } from '@renderer/services/insurance-claim/claimFormDefaults'
import { birthDateFromRrnFront, parseRrnFrontInput } from '@renderer/services/insurance-claim/claimRrnFront'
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

/** 필수 칸 강조 — 연한 하늘색 틴트 박스 + 작은 `필수` 배지 (2026-12-24 지시 반영). */
const requiredBoxCls = 'rounded-xl border border-[#93c5fd] bg-[#f0f7ff] p-1.5'
const requiredInputCls = compactInputCls.replace('border-[#cbd5e1]', 'border-[#93c5fd]')

/**
 * 라벨 + (필수면) 연한 하늘색 틴트 박스·`필수` 배지.
 * 선택 칸은 틴트 없이 라벨만 — 첫 화면에서 필수만 눈에 들어오게 한다.
 */
function MiniField({
  label,
  required = false,
  error,
  htmlFor,
  title,
  className = '',
  children
}: {
  label: string
  required?: boolean
  error?: string
  htmlFor?: string
  title?: string
  className?: string
  children: ReactNode
}): JSX.Element {
  return (
    <div className={['min-w-0', required ? requiredBoxCls : '', className].filter(Boolean).join(' ')}>
      <label htmlFor={htmlFor} title={title} className="mb-1 flex min-h-[18px] flex-wrap items-center gap-1 text-[12px] font-bold leading-tight text-[#334155]">
        <span>{label}</span>
        {required ? (
          <span className="rounded-full bg-[#2272eb] px-1.5 py-[1px] text-[10px] font-extrabold leading-none text-white">필수</span>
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
 * Step 1 — 고객 · 청구 기본 정보 (2026-12-24 개편).
 *
 * 김세종님 지시("청구할때 꼭 필요한 정보칸만 연한게 색상을 칠해줘 필요없는 칸들은 없애주고") 반영:
 *   · 필수 칸(연한 하늘색 틴트 + `필수` 배지): 성명 · 연락처 · 주민번호(생년월일=앞 6자리 + 뒤 7자리) ·
 *     사고(진료)일 · 병원명 · 진단명 · 사고경위/치료내용 · 수령 계좌(은행·계좌번호·예금주)
 *   · 첫 화면에서 뺀 칸: 생년월일(주민번호 앞 6자리와 같은 값이라 합침) ·
 *     청구일(오늘 자동) · 증권번호 → 아래 `선택 입력` 접힘 안으로 이동
 *   · 고객 검색으로 고객을 고르면 이름·연락처·생년월일·주민 뒷자리(메모리 전용)가 함께 들어온다.
 * 입력칸은 공용 NfcInput/NfcTextarea(PR #490 한글 IME 핫픽스) 그대로 재사용한다.
 *
 * 주민번호 앞 6자리(2026-12-27): 달력(`type="date"`) 대신 숫자 6자리 수기 입력(예: 990419)을 쓴다.
 * - 저장소의 생년월일(basicInfo.insuredBirth)은 예전 그대로 YYYY-MM-DD — 고객 birth_date 자동 채움·
 *   초안·청구서 PDF 채움(insuredBirth6·insuredRrn)과 그대로 호환된다.
 * - 6자리가 차면 뒷자리 첫 글자로 세기를 정해 YYYY-MM-DD 로 바꿔 저장하고 뒷자리 칸으로 자동 이동한다.
 * - `990419-1234567` 을 붙여넣으면 앞 6자리 + 뒷자리 7자리로 나눠 넣는다(뒷자리는 메모리 전용).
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
  const rrnBackFull = values.rrnBack.length === 7

  // 앞 6자리 입력칸에 보여 줄 YYMMDD — 저장소의 생년월일(YYYY-MM-DD)에서 뽑는다.
  const derived6 = useMemo(() => birthToYYMMDD(values.insuredBirth) ?? '', [values.insuredBirth])
  const [birthInput, setBirthInput] = useState(derived6)
  // 마지막으로 values.insuredBirth 에서 읽은 6자리 — 고객 선택·초안 복원처럼 밖에서 생년월일이 바뀌면 입력칸도 맞춘다.
  const syncedBirth6 = useRef(derived6)
  useEffect(() => {
    if (derived6 !== syncedBirth6.current) {
      syncedBirth6.current = derived6
      setBirthInput(derived6)
    }
  }, [derived6])

  /**
   * 주민번호 앞 6자리 입력 처리 — 숫자만 남기고, 6자리가 차면 생년월일(YYYY-MM-DD)로 바꿔 저장한다.
   * 뒷자리까지 붙여넣으면(`990419-1234567`) 앞 6자리는 이 칸에, 뒷자리 7자리는 메모리(rrnBack)로 나눠 넣는다.
   */
  const applyRrnFront = (raw: string, pastedBack?: string): void => {
    const { front6 } = parseRrnFrontInput(raw)
    const nextBack = pastedBack !== undefined ? pastedBack.replace(/\D/g, '').slice(0, 7) : values.rrnBack
    const iso = front6.length === 6 ? birthDateFromRrnFront(front6, nextBack) : ''
    const wasComplete = birthInput.length === 6
    syncedBirth6.current = birthToYYMMDD(iso) ?? ''
    setBirthInput(front6)
    if (iso !== values.insuredBirth || nextBack !== values.rrnBack) {
      onChange(pastedBack !== undefined ? { insuredBirth: iso, rrnBack: nextBack } : { insuredBirth: iso })
    }
    // 6자리가 처음으로 다 차면(올바른 생년월일일 때) 뒷자리 칸으로 자동 이동한다.
    if (!wasComplete && front6.length === 6 && iso && nextBack.length < 7) {
      document.getElementById('claim-basic-rrn')?.focus()
    }
  }

  // 뒷자리 첫 글자(성별·세기 코드)가 바뀌면 생년월일의 세기를 다시 계산한다.
  // — 앞 6자리를 직접 넣어 만든 생년월일과 지금 값이 같을 때만 건드린다(고객 birth_date 등 밖에서 온 생년월일은 그대로).
  const prevRrnBack = useRef(values.rrnBack)
  useEffect(() => {
    const prev = prevRrnBack.current
    prevRrnBack.current = values.rrnBack
    if (prev === values.rrnBack || birthInput.length !== 6) return
    const fromPrev = birthDateFromRrnFront(birthInput, prev)
    if (!fromPrev || fromPrev !== values.insuredBirth) return
    const next = birthDateFromRrnFront(birthInput, values.rrnBack)
    if (!next || next === values.insuredBirth) return
    syncedBirth6.current = birthToYYMMDD(next) ?? ''
    onChange({ insuredBirth: next })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.rrnBack])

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
      <ClaimStepHeading step={1} title="고객 · 청구 기본 정보" desc="연한 하늘색 칸이 청구서에 꼭 들어가는 필수 정보입니다. 나머지는 접어 두었습니다." />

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
                <span className="text-[12.5px] text-[#64748b]">
                  {[c.birthDate, c.phone].filter(Boolean).join(' · ') || '연락처 없음'}
                </span>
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

      {/* ② 필수 — 성명 | 연락처 | 주민등록번호(생년월일=앞 6자리 + 뒤 7자리) */}
      <div className="mt-2.5 grid grid-cols-2 items-start gap-2 lg:grid-cols-4">
        <MiniField label="피보험자 성명" required error={nameError} htmlFor="claim-basic-name">
          <NfcInput
            id="claim-basic-name"
            value={values.insuredName}
            onValue={(v) => onChange({ insuredName: v })}
            aria-invalid={nameError === '성명을 입력하세요.' || undefined}
            className={requiredInputCls}
          />
        </MiniField>
        <MiniField label="연락처" required htmlFor="claim-basic-phone">
          <NfcInput
            id="claim-basic-phone"
            inputMode="tel"
            value={values.insuredPhone}
            onValue={(v) => onChange({ insuredPhone: v })}
            className={requiredInputCls}
          />
        </MiniField>
        <MiniField
          label="주민등록번호 (생년월일 · 뒤 7자리)"
          required
          htmlFor="claim-basic-birth"
          className="col-span-2"
          title="뒷자리는 메모리에만 두고 저장하지 않습니다(새로고침 시 초기화)"
        >
          <div className="flex flex-wrap items-center gap-1">
            <input
              id="claim-basic-birth"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="앞 6자리 (예: 990419)"
              aria-label="주민등록번호 앞 6자리 (생년월일 YYMMDD)"
              value={birthInput}
              onChange={(e) => applyRrnFront(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text')
                if (!text) return
                const { back7 } = parseRrnFrontInput(text)
                // 숫자만 6자리 이하로 붙여넣는 경우는 브라우저 기본 붙여넣기에 맡긴다.
                if (!back7 && /^\d{1,6}$/.test(text)) return
                e.preventDefault()
                applyRrnFront(text, back7 || undefined)
              }}
              className={`${requiredInputCls.replace('w-full', '')} w-[10.5rem] min-w-0 flex-none text-center font-bold tracking-[0.12em] tabular-nums placeholder:font-normal placeholder:tracking-normal`}
            />
            <span className="shrink-0 text-[15px] font-extrabold text-[#64748b]" aria-hidden="true">
              -
            </span>
            <NfcInput
              id="claim-basic-rrn"
              inputMode="numeric"
              autoComplete="off"
              maxLength={7}
              aria-label="주민등록번호 뒷자리 7자리"
              value={values.rrnBack}
              onValue={(v) => onChange({ rrnBack: v.replace(/\D/g, '').slice(0, 7) })}
              placeholder="뒷자리 7자리"
              className={`${requiredInputCls.replace('w-full', '')} min-w-[7.5rem] flex-1`}
            />
          </div>
          <p className="mt-1 text-[11.5px] leading-4 text-[#475569]">
            {rrnBackFull && birth6 ? (
              <>
                주민번호 13자리 준비됨 — 앞 6자리 <b className="tabular-nums text-[#1b64da]">{birth6}</b> · 뒷자리는 메모리에만 보관
              </>
            ) : birth6 ? (
              <>
                앞 6자리 <b className="tabular-nums text-[#1b64da]">{birth6}</b> · 보안상 뒷자리는 직접 1회 입력해 주세요.
              </>
            ) : birthInput.length === 6 ? (
              <span className="font-semibold text-[#be123c]">앞 6자리가 올바른 생년월일이 아닙니다. 예: 990419</span>
            ) : rrnBackFull ? (
              '앞 6자리를 입력하면 생년월일이 맞춰집니다.'
            ) : (
              '고객을 고르면 주민번호가 자동으로 들어옵니다. 예: 990419 (6자리 입력하면 뒷자리로 자동 이동해요)'
            )}
          </p>
        </MiniField>
      </div>

      {/* ③ 필수 — 사고(진료)일 | 병원명 | 진단명 */}
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-3">
        <MiniField label="사고(진료)일" required htmlFor="claim-basic-accident">
          <input
            id="claim-basic-accident"
            type="date"
            value={values.accidentDate}
            onChange={(e) => onChange({ accidentDate: e.target.value })}
            className={requiredInputCls}
          />
        </MiniField>
        <MiniField label="병원명" required htmlFor="claim-basic-hospital">
          <NfcInput
            id="claim-basic-hospital"
            value={values.hospital}
            onValue={(v) => onChange({ hospital: v })}
            className={requiredInputCls}
          />
        </MiniField>
        <MiniField label="진단명" required htmlFor="claim-basic-diagnosis" className="col-span-2 lg:col-span-1">
          <NfcInput
            id="claim-basic-diagnosis"
            value={values.diagnosis}
            onValue={(v) => onChange({ diagnosis: v })}
            className={requiredInputCls}
          />
        </MiniField>
      </div>

      {/* ④ 필수 — 사고 경위 · 치료 내용 */}
      <div className="mt-2">
        <MiniField label="사고 경위 · 치료 내용" required htmlFor="claim-basic-detail">
          <NfcTextarea
            id="claim-basic-detail"
            value={values.detail}
            onValue={(v) => onChange({ detail: v })}
            rows={2}
            className={`${requiredInputCls} min-h-[56px] resize-y py-2 leading-5`}
          />
        </MiniField>
      </div>

      {/* ⑤ 필수 — 수령 계좌(은행 | 계좌번호 | 예금주) */}
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-3">
        <MiniField label="은행" required htmlFor="claim-basic-bank">
          <NfcInput id="claim-basic-bank" value={values.bank} onValue={(v) => onChange({ bank: v })} className={requiredInputCls} />
        </MiniField>
        <MiniField label="계좌번호" required htmlFor="claim-basic-account">
          <NfcInput
            id="claim-basic-account"
            inputMode="numeric"
            value={values.account}
            onValue={(v) => onChange({ account: v })}
            className={requiredInputCls}
          />
        </MiniField>
        <MiniField
          label="예금주"
          required
          htmlFor="claim-basic-holder"
          error={hasSplitJamo(values.accountHolder) ? '자모가 분리됐습니다 — 지우고 다시 입력해 주세요.' : undefined}
        >
          <NfcInput
            id="claim-basic-holder"
            value={values.accountHolder}
            onValue={(v) => onChange({ accountHolder: v })}
            className={requiredInputCls}
          />
        </MiniField>
      </div>

      {/* 선택 입력 — 보통 비워 두는 칸은 접어 둔다 (청구일은 오늘 날짜로 자동 입력) */}
      <details className="group mt-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[13px] font-bold text-[#334155] [&::-webkit-details-marker]:hidden">
          <span>
            선택 입력 <span className="font-semibold text-[#64748b]">— 청구일 · 증권번호 (보통 비워 두어도 됩니다)</span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="grid grid-cols-2 gap-2 border-t border-[#e2e8f0] p-2 lg:grid-cols-4">
          <MiniField label="청구일" htmlFor="claim-basic-claim-date">
            <input
              id="claim-basic-claim-date"
              type="date"
              value={values.claimDate}
              onChange={(e) => onChange({ claimDate: e.target.value })}
              className={compactInputCls}
            />
          </MiniField>
          <MiniField label="증권번호" htmlFor="claim-basic-policy">
            <NfcInput
              id="claim-basic-policy"
              value={values.policyNo}
              onValue={(v) => onChange({ policyNo: v })}
              className={compactInputCls}
            />
          </MiniField>
        </div>
      </details>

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
