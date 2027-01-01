import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Activity, ArrowRight, Check, ChevronDown, Landmark, PencilLine, Phone, Search, Stethoscope } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useOutsideClose } from '@renderer/hooks/useOutsideClose'
import { birthToYYMMDD } from '@renderer/services/insurance-claim/claimFormDefaults'
import { birthDateFromRrnFront, parseRrnFrontInput } from '@renderer/services/insurance-claim/claimRrnFront'
import type { ClaimAccountMode, ClaimType } from '@renderer/services/insurance-claim/claimWorkspaceStore'
import { ClaimStepHeading } from './ClaimStepBar'
import { NfcInput, NfcTextarea, hasSplitJamo } from './ClaimTextFields'

/** Step 1(고객 · 청구 기본 정보)이 편집하는 값 — 주민 뒷자리(rrnBack)는 메모리 state 전용. */
export interface ClaimBasicInfoValues {
  custQuery: string
  claimType: ClaimType
  policyholderName: string
  policyholderSameAsInsured: boolean
  insuredName: string
  insuredBirth: string
  rrnBack: string
  insuredPhone: string
  fcPhone: string
  accidentDate: string
  hospital: string
  diagnosis: string
  detail: string
  accountMode: ClaimAccountMode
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

/** 세로형 큰 입력칸 — 52px 터치 타겟 · 16.5px 글자 · 파란 포커스 링. */
const bigInputCls =
  'min-h-[52px] w-full rounded-2xl border border-[#cbd5e1] bg-white px-4 py-3 text-[16.5px] font-medium text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb] focus:ring-2 focus:ring-[#bfdbfe]'

/** 필수 칸(피보험자 성명만) 강조 — 연한 하늘색 틴트 박스. */
const requiredBoxCls = 'rounded-2xl border border-[#93c5fd] bg-[#f5f9ff] p-2.5'
const requiredInputCls = bigInputCls.replace('border-[#cbd5e1]', 'border-[#93c5fd]')

/**
 * 라벨 + (필수면) 연한 하늘색 틴트 박스·`필수` 배지.
 * 선택 칸은 틴트 없이 라벨만 — 꼭 필요한 칸만 눈에 들어오게 한다.
 */
function MiniField({
  label,
  required = false,
  error,
  htmlFor,
  title,
  hint,
  className = '',
  children
}: {
  label: string
  required?: boolean
  error?: string
  htmlFor?: string
  title?: string
  hint?: ReactNode
  className?: string
  children: ReactNode
}): JSX.Element {
  return (
    <div className={['min-w-0', required ? requiredBoxCls : '', className].filter(Boolean).join(' ')}>
      <label
        htmlFor={htmlFor}
        title={title}
        className="mb-1.5 flex min-h-[20px] flex-wrap items-center gap-1.5 text-[14px] font-extrabold leading-tight text-[#334155]"
      >
        <span>{label}</span>
        {required ? (
          <span className="rounded-full bg-[#2272eb] px-2 py-[2px] text-[11px] font-extrabold leading-none text-white">필수</span>
        ) : null}
      </label>
      {children}
      {hint ? <p className="mt-1 text-[12.5px] leading-4 text-[#64748b]">{hint}</p> : null}
      {error ? (
        <p role="alert" className="mt-1 text-[12.5px] font-semibold leading-tight text-[#be123c]">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Step 1 — 고객 · 청구 기본 정보 (2026-12-28 세로형 개편, 2027-01 PC 2칸 배치).
 *
 * 2027-01 새 디자인: 사고 종류 + 고객 찾기를 한 줄로, 성명·연락처·주민번호·담당자 연락처를 PC에서 2칸씩 나란히 둔다(휴대폰은 1칸).
 *
 * 김세종님 지시("세로 형식으로 가고 싶어. 한두 개씩만 가로 형식 · 내용 적는 게 전부 필수가 아님 ·
 * 계약자·피보험자·연락처·주민번호·담당자 연락처는 자동 · 상해/질병 체크 · 당사 자동이체계좌 체크 또는 입력하기") 반영:
 *   · 맨 위 `상해` / `질병` 큰 토글 버튼
 *   · 계약자 + 피보험자 — 기본 `[☑ 피보험자와 동일]` 로 1줄 통합(해제 시 계약자 입력칸 노출)
 *   · 피보험자 연락처 · 주민등록번호(앞 6자리 - 뒤 7자리 한 줄) · 담당자(FC) 연락처(프로필 번호 자동)
 *   · 수령 계좌 — `[당사 자동이체계좌]` / `[직접 입력]` 토글(자동이체면 은행·계좌번호·예금주 3칸 숨김)
 *   · `필수` 배지는 피보험자 성명에만. 사고(진료)일·병원명·진단명·사고 경위는 `사고 내용 입력하기` 접힘 안으로
 *     (값이 하나라도 채워져 있으면 자동으로 펼쳐 데이터가 숨지 않게).
 *   · 고객 검색으로 고객을 고르면 이름·연락처·생년월일·주민 뒷자리(메모리 전용)가 함께 들어온다.
 * 입력칸은 공용 NfcInput/NfcTextarea(PR #490 한글 IME 핫픽스) 그대로 재사용한다.
 *
 * 주민번호 앞 6자리(2026-12-27, PR #560): 달력(`type="date"`) 대신 숫자 6자리 수기 입력(예: 990419)을 쓴다.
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

  // 사고 내용 접힘 — 값이 하나라도 있으면 펼쳐서 시작하고, 밖(고객 선택·발굴·청구비서)에서 새로 채워져도 자동으로 펼친다.
  // (사용자가 직접 접었을 때는 값이 그대로인 동안 다시 펼치지 않는다)
  const hasAccidentInfo = Boolean(
    values.accidentDate.trim() || values.hospital.trim() || values.diagnosis.trim() || values.detail.trim()
  )
  const [accidentOpen, setAccidentOpen] = useState<boolean>(hasAccidentInfo)
  const prevHasAccident = useRef(hasAccidentInfo)
  useEffect(() => {
    if (hasAccidentInfo && !prevHasAccident.current) setAccidentOpen(true)
    prevHasAccident.current = hasAccidentInfo
  }, [hasAccidentInfo])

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

  const toggleClaimType = (t: Exclude<ClaimType, ''>): void => {
    onChange({ claimType: values.claimType === t ? '' : t })
  }

  const bigChoiceCls = (active: boolean): string =>
    [
      'flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[15.5px] font-extrabold transition',
      active ? 'bg-white text-[#2272eb] shadow-[0_1px_3px_rgba(15,23,42,0.12)]' : 'text-[#475569] hover:text-[#0e1e3a]'
    ].join(' ')

  const accountModeCls = (active: boolean): string =>
    [
      'flex min-h-[56px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-2xl border-2 px-1.5 py-2.5 text-[13.5px] font-extrabold leading-tight transition sm:gap-1.5 sm:px-3 sm:text-[15.5px]',
      active
        ? 'border-[#2272eb] bg-[#2272eb] text-white shadow-[0_2px_10px_rgba(34,114,235,0.28)]'
        : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#93c5fd] hover:bg-[#f5f9ff]'
    ].join(' ')

  return (
    <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-6" aria-label="고객 · 청구 기본 정보">
      <ClaimStepHeading step={1} title="고객 · 청구 기본 정보" desc="꼭 필요한 칸만 직접 적으면 나머지는 자동으로 채워집니다." />

      <div className="mt-4 space-y-5">
        {/* ①② 사고 종류 + 고객 찾기 한 줄 (PC 2칸, 휴대폰 1칸) */}
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
        <div className="min-w-0">
        <div className="mb-1.5 text-[14px] font-extrabold text-[#334155]">사고 종류</div>
        {/* ① 청구 종류 — 상해 / 질병 선택 칸 */}
        <div role="radiogroup" aria-label="청구 종류 (상해 / 질병)" className="grid grid-cols-2 gap-1 rounded-2xl bg-[#f1f5f9] p-1">
          <button
            type="button"
            role="radio"
            id="claim-basic-type-injury"
            aria-checked={values.claimType === 'injury'}
            onClick={() => toggleClaimType('injury')}
            className={bigChoiceCls(values.claimType === 'injury')}
          >
            <Activity className="h-5 w-5" aria-hidden="true" /> 상해
          </button>
          <button
            type="button"
            role="radio"
            id="claim-basic-type-disease"
            aria-checked={values.claimType === 'disease'}
            onClick={() => toggleClaimType('disease')}
            className={bigChoiceCls(values.claimType === 'disease')}
          >
            <Stethoscope className="h-5 w-5" aria-hidden="true" /> 질병
          </button>
        </div>
        </div>

        {/* ② 고객 검색 + [직접 입력] 한 줄 */}
        <div ref={custRef} className="relative min-w-0">
          <div className="mb-1.5 text-[14px] font-extrabold text-[#334155]">고객 찾기</div>
          <div className="flex items-stretch gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#64748b]" />
              <NfcInput
                value={values.custQuery}
                onValue={(v) => {
                  onChange({ custQuery: v })
                  setCustOpen(true)
                }}
                onFocus={() => setCustOpen(true)}
                placeholder="고객 이름·연락처"
                aria-label="고객 검색"
                className={`${bigInputCls} pl-11`}
              />
            </div>
            <button
              type="button"
              onClick={useDirectCustomer}
              disabled={!allowDirect}
              title={allowDirect ? undefined : '검색칸에 이름을 적으면 직접 입력할 수 있습니다'}
              className="inline-flex min-h-[52px] shrink-0 items-center gap-1 rounded-2xl border border-[#cbd5e1] bg-white px-3.5 text-[14.5px] font-extrabold text-[#334155] hover:border-[#2272eb] hover:bg-[#f1f5f9] disabled:opacity-50"
            >
              <PencilLine className="h-4 w-4" aria-hidden="true" /> 직접 입력
            </button>
          </div>
          {custOpen && allowDirect ? (
            <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white text-[#0e1e3a] shadow-lg">
              {custMatches.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onPickCustomer(c.id)
                    setCustOpen(false)
                  }}
                  className="flex min-h-[52px] w-full items-center justify-between gap-2 border-b border-[#f1f5f9] px-4 py-2.5 text-left text-[15.5px] hover:bg-[#e8f3ff]"
                >
                  <span className="font-bold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                  <span className="text-[13px] text-[#64748b]">
                    {[c.birthDate, c.phone].filter(Boolean).join(' · ') || '연락처 없음'}
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={useDirectCustomer}
                className="flex min-h-[52px] w-full items-center gap-1.5 bg-[#f8fafc] px-4 py-2.5 text-left text-[14.5px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
              >
                <PencilLine className="h-4 w-4 shrink-0" />
                {custMatches.length === 0 ? `등록된 고객 없음 — "${values.custQuery.trim()}" 직접 입력` : `"${values.custQuery.trim()}" 직접 입력`}
              </button>
            </div>
          ) : null}
        </div>
        </div>

        {/* ③ 계약자 · 피보험자 — 기본은 [☑ 피보험자와 동일] 로 1줄 통합 */}
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[14px] font-extrabold text-[#334155]">계약자 · 피보험자</span>
            <button
              type="button"
              id="claim-basic-same-policyholder"
              role="checkbox"
              aria-checked={values.policyholderSameAsInsured}
              onClick={() => {
                const next = !values.policyholderSameAsInsured
                onChange(
                  next
                    ? { policyholderSameAsInsured: true }
                    : { policyholderSameAsInsured: false, policyholderName: values.policyholderName || values.insuredName }
                )
              }}
              className={[
                'inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[14px] font-extrabold transition',
                values.policyholderSameAsInsured
                  ? 'border-[#93c5fd] bg-[#e8f3ff] text-[#1957c2]'
                  : 'border-[#cbd5e1] bg-white text-[#475569] hover:border-[#2272eb]'
              ].join(' ')}
            >
              <span
                aria-hidden="true"
                className={[
                  'flex h-5 w-5 items-center justify-center rounded-md border-2',
                  values.policyholderSameAsInsured ? 'border-[#2272eb] bg-[#2272eb] text-white' : 'border-[#94a3b8] bg-white'
                ].join(' ')}
              >
                {values.policyholderSameAsInsured ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : null}
              </span>
              피보험자와 동일
            </button>
          </div>
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
          {values.policyholderSameAsInsured ? (
            <MiniField label="피보험자 성명" required error={nameError} htmlFor="claim-basic-name">
              <NfcInput
                id="claim-basic-name"
                value={values.insuredName}
                onValue={(v) => onChange({ insuredName: v })}
                placeholder="피보험자 성명 (계약자와 동일)"
                aria-invalid={nameError === '성명을 입력하세요.' || undefined}
                className={requiredInputCls}
              />
            </MiniField>
          ) : (
            <>
              <MiniField label="계약자 성명" htmlFor="claim-basic-policyholder">
                <NfcInput
                  id="claim-basic-policyholder"
                  value={values.policyholderName}
                  onValue={(v) => onChange({ policyholderName: v })}
                  placeholder={values.insuredName || '계약자 성명'}
                  className={bigInputCls}
                />
              </MiniField>
              <MiniField label="피보험자 성명" required error={nameError} htmlFor="claim-basic-name">
                <NfcInput
                  id="claim-basic-name"
                  value={values.insuredName}
                  onValue={(v) => onChange({ insuredName: v })}
                  placeholder="피보험자 성명"
                  aria-invalid={nameError === '성명을 입력하세요.' || undefined}
                  className={requiredInputCls}
                />
              </MiniField>
            </>
          )}

        {/* ④ 피보험자 연락처 */}
        <MiniField label="피보험자 연락처" htmlFor="claim-basic-phone">
          <div className="relative">
            <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#64748b]" />
            <NfcInput
              id="claim-basic-phone"
              inputMode="tel"
              value={values.insuredPhone}
              onValue={(v) => onChange({ insuredPhone: v })}
              placeholder="010-0000-0000"
              className={`${bigInputCls} pl-11`}
            />
          </div>
        </MiniField>

        {/* ⑤ 주민등록번호 — 앞 6자리 수기 입력 + 뒤 7자리 한 줄 (PR #560 로직 그대로) */}
        <MiniField
          label="주민등록번호"
          htmlFor="claim-basic-birth"
          title="뒷자리는 메모리에만 두고 저장하지 않습니다(새로고침 시 초기화)"
        >
          <div className="flex flex-wrap items-center gap-2">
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
              className={`${bigInputCls.replace('w-full', '')} w-[10.5rem] min-w-0 flex-none text-center font-bold tracking-[0.12em] tabular-nums placeholder:text-[12.5px] placeholder:font-normal placeholder:tracking-normal sm:w-[11.5rem] sm:placeholder:text-[13.5px]`}
            />
            <span className="shrink-0 text-[20px] font-extrabold text-[#64748b]" aria-hidden="true">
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
              className={`${bigInputCls.replace('w-full', '')} min-w-0 flex-1`}
            />
          </div>
          <p className="mt-1.5 text-[12.5px] leading-4 text-[#475569]">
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

        {/* ⑥ 담당자(FC) 연락처 — 로그인한 직원 프로필 번호 자동 채움, 직접 수정 가능 */}
        <MiniField
          label="담당자(FC) 연락처"
          htmlFor="claim-basic-fc-phone"
          hint="로그인한 내 프로필 번호가 자동으로 채워집니다 — 직접 고쳐도 됩니다."
        >
          <div className="relative">
            <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#64748b]" />
            <NfcInput
              id="claim-basic-fc-phone"
              inputMode="tel"
              value={values.fcPhone}
              onValue={(v) => onChange({ fcPhone: v })}
              placeholder="내 프로필 번호 자동 입력"
              className={`${bigInputCls} pl-11`}
            />
          </div>
        </MiniField>
          </div>
        </div>

        {/* ⑦ 수령 계좌 — [당사 자동이체계좌] / [직접 입력] */}
        <div>
          <div className="mb-2 text-[14px] font-extrabold text-[#334155]">보험금 받을 계좌</div>
          <div role="radiogroup" aria-label="수령 계좌 입력 방식" className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              role="radio"
              id="claim-basic-account-company"
              aria-checked={values.accountMode === 'company'}
              onClick={() => onChange({ accountMode: 'company' })}
              className={accountModeCls(values.accountMode === 'company')}
            >
              <Landmark className="h-5 w-5" aria-hidden="true" /> 당사 자동이체계좌
            </button>
            <button
              type="button"
              role="radio"
              id="claim-basic-account-manual"
              aria-checked={values.accountMode === 'manual'}
              onClick={() => onChange({ accountMode: 'manual' })}
              className={accountModeCls(values.accountMode === 'manual')}
            >
              <PencilLine className="h-5 w-5" aria-hidden="true" /> 직접 입력
            </button>
          </div>
          {values.accountMode === 'company' ? (
            <div className="mt-2.5 rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] px-4 py-3 text-[14px] font-semibold leading-5 text-[#1957c2]">
              보험사에 등록된 당사 자동이체계좌로 진행합니다 — 은행·계좌번호·예금주는 입력하지 않아도 됩니다.
            </div>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <MiniField label="은행" htmlFor="claim-basic-bank">
                <NfcInput id="claim-basic-bank" value={values.bank} onValue={(v) => onChange({ bank: v })} className={bigInputCls} />
              </MiniField>
              <MiniField label="계좌번호" htmlFor="claim-basic-account">
                <NfcInput
                  id="claim-basic-account"
                  inputMode="numeric"
                  value={values.account}
                  onValue={(v) => onChange({ account: v })}
                  className={bigInputCls}
                />
              </MiniField>
              <MiniField
                label="예금주"
                htmlFor="claim-basic-holder"
                className="sm:col-span-2"
                error={hasSplitJamo(values.accountHolder) ? '자모가 분리됐습니다 — 지우고 다시 입력해 주세요.' : undefined}
              >
                <NfcInput
                  id="claim-basic-holder"
                  value={values.accountHolder}
                  onValue={(v) => onChange({ accountHolder: v })}
                  className={bigInputCls}
                />
              </MiniField>
            </div>
          )}
        </div>

        {/* ⑧ 사고 내용 — 평소엔 접어 두고, 값이 하나라도 있으면 자동으로 펼친다 */}
        <details
          className="group rounded-2xl border border-[#cbd5e1] bg-[#f8fafc]"
          open={accidentOpen}
          onToggle={(e) => setAccidentOpen(e.currentTarget.open)}
        >
          <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-[15.5px] font-extrabold text-[#1e293b] [&::-webkit-details-marker]:hidden">
            <span className="flex flex-wrap items-center gap-2">
              <span>사고 내용 입력하기</span>
              <span className="text-[13px] font-semibold text-[#64748b]">사고(진료)일 · 병원명 · 진단명 · 사고 경위 (선택)</span>
              {hasAccidentInfo && !accidentOpen ? (
                <span className="rounded-full bg-[#e8f3ff] px-2 py-0.5 text-[11.5px] font-bold text-[#1b64da]">입력됨</span>
              ) : null}
            </span>
            <ChevronDown className="h-5 w-5 shrink-0 text-[#64748b] transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="space-y-3 border-t border-[#cbd5e1] p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <MiniField label="사고(진료)일" htmlFor="claim-basic-accident">
                <input
                  id="claim-basic-accident"
                  type="date"
                  value={values.accidentDate}
                  onChange={(e) => onChange({ accidentDate: e.target.value })}
                  className={bigInputCls}
                />
              </MiniField>
              <MiniField label="병원명" htmlFor="claim-basic-hospital">
                <NfcInput
                  id="claim-basic-hospital"
                  value={values.hospital}
                  onValue={(v) => onChange({ hospital: v })}
                  className={bigInputCls}
                />
              </MiniField>
            </div>
            <MiniField label="진단명" htmlFor="claim-basic-diagnosis">
              <NfcInput
                id="claim-basic-diagnosis"
                value={values.diagnosis}
                onValue={(v) => onChange({ diagnosis: v })}
                className={bigInputCls}
              />
            </MiniField>
            <MiniField label="사고 경위 · 치료 내용" htmlFor="claim-basic-detail">
              <NfcTextarea
                id="claim-basic-detail"
                value={values.detail}
                onValue={(v) => onChange({ detail: v })}
                rows={3}
                className={`${bigInputCls} min-h-[88px] resize-y py-3 leading-6`}
              />
            </MiniField>
          </div>
        </details>

        {/* ⑨ 선택 입력 — 보통 비워 두는 칸은 접어 둔다 (청구일은 오늘 날짜로 자동 입력) */}
        <details className="group rounded-2xl border border-[#e2e8f0] bg-[#f8fafc]">
          <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-[14.5px] font-extrabold text-[#334155] [&::-webkit-details-marker]:hidden">
            <span>
              선택 입력 <span className="text-[13px] font-semibold text-[#64748b]">— 청구일 · 증권번호 (보통 비워 두어도 됩니다)</span>
            </span>
            <ChevronDown className="h-5 w-5 shrink-0 text-[#64748b] transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="grid grid-cols-1 gap-3 border-t border-[#e2e8f0] p-4 sm:grid-cols-2">
            <MiniField label="청구일" htmlFor="claim-basic-claim-date">
              <input
                id="claim-basic-claim-date"
                type="date"
                value={values.claimDate}
                onChange={(e) => onChange({ claimDate: e.target.value })}
                className={bigInputCls}
              />
            </MiniField>
            <MiniField label="증권번호" htmlFor="claim-basic-policy">
              <NfcInput
                id="claim-basic-policy"
                value={values.policyNo}
                onValue={(v) => onChange({ policyNo: v })}
                className={bigInputCls}
              />
            </MiniField>
          </div>
        </details>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[12.5px] leading-4 text-[#64748b]">주민 뒷자리·서명은 메모리에만 두고 저장하지 않습니다(새로고침 시 초기화).</p>
          <button
            type="button"
            onClick={goNext}
            className="inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-6 py-3 text-[16.5px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.25)] hover:brightness-110 sm:w-auto"
          >
            다음: 보험사 선택 <ArrowRight className="h-5 w-5" />
          </button>
        </div>
      </div>
    </section>
  )
}
