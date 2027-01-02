import { useEffect, useState } from 'react'
import { AlertTriangle, Check, Loader2, PenLine } from 'lucide-react'
import SignaturePad from '@renderer/components/insurance-claim/SignaturePad'
import { savePreConsent } from '@renderer/services/commercial/registrationPreConsentService'
import {
  agreedItemsRange,
  buildRegistrationConsentChecks,
  GUARDIAN_RELATIONS,
  KB_CONSENT_CHECKS,
  KB_CONSENT_ITEM_COUNT,
  type GuardianRelation,
  type RegistrationConsentCheck
} from '@renderer/services/insurance-claim/registrationPreConsent'
import {
  registrationConsentInsurerFor,
  registrationConsentInsurersFor,
  type RegistrationConsentInsurer
} from '@renderer/services/insurance-claim/registrationConsentDefaults'

/**
 * 손해보험 고객등록 **일괄** 서명 — 직원이 동의서 PDF 를 보여준 뒤 고객에게 **한 번만** 서명받는 화면.
 *
 * - 요청에 포함된 손해보험 11곳(KB·삼성·DB·NH·라이나·롯데·메리츠·하나·한화·현대·흥국) 중
 *   슬롯이 등록된 보험사 전부가 **서명 1개**를 그대로 재사용한다.
 * - 보험사마다 동의함 개수가 달라(8~12곳) 일괄 동의 항목은 가장 많은 개수(1~12) 기준으로 받고,
 *   각 보험사에 없는 번호는 동의서를 채울 때 자동으로 건너뛴다(agreedItemsForInsurer).
 * - 서명 바로 위에 무엇에 서명하는지 한 문장으로 보여주고, 어느 보험사에 적용되는지 배지로 보여준다.
 * - 동의하지 않는 항목이 있으면 고객이 뺄 수 있고, 뺀 번호는 동의서에 체크되지 않는다.
 * - 만 14세 미만(guardian)이면 본인 대신 법정대리인(부모)의 이름·관계·서명을 받는다.
 * - PC(마우스)·모바일(터치) 모두 같은 서명 패드를 쓴다. 바깥을 눌러도 닫히지 않는다.
 */
export default function KbPreConsentDialog({
  registrationId,
  customerName,
  insurers,
  insurerName,
  guardian,
  onClose
}: {
  registrationId: string
  customerName: string
  /** 이 고객등록 요청에 포함된 손해보험사(표시명 또는 키) — 전부에 같은 서명을 쓴다 */
  insurers?: string[]
  /** 하위 호환 — 한 곳만 지정할 때(생략하면 KB손해보험) */
  insurerName?: string
  /** 만 14세 미만 고객이면 준다 — 부모 서명 화면이 된다. 아는 값(세대주 이름 등)이 있으면 미리 채운다 */
  guardian?: { name?: string; relation?: GuardianRelation }
  onClose: (saved: boolean) => void
}): JSX.Element {
  const inputNames = insurers && insurers.length > 0 ? insurers : insurerName ? [insurerName] : ['KB손해보험']
  const registered = registrationConsentInsurersFor(inputNames)
  // 등록된 손해보험사가 하나도 없으면 기존 KB 동작으로 떨어진다.
  const specs: RegistrationConsentInsurer[] = registered.length > 0 ? registered : [registrationConsentInsurerFor('KB손해보험')!]
  const isBatch = specs.length > 1
  const first = specs[0]
  const itemCount = Math.max(...specs.map((s) => s.checkCount)) || KB_CONSENT_ITEM_COUNT
  const totalChecks = specs.reduce((n, s) => n + s.checkCount, 0)
  const totalPages = specs.reduce((n, s) => n + s.pages, 0)
  const heading = guardian ? `${first.name} 동의서 부모님 서명` : isBatch ? '일괄 보험사 동의서 서명' : `${first.name} 동의서 서명`

  // 일괄(여러 보험사)이면 번호(1..12)만 보여주고, 한 곳이면 그 보험사의 쪽·순번 번호표를 쓴다.
  const checks: readonly RegistrationConsentCheck[] = isBatch
    ? agreedItemsRange(itemCount).map((no) => ({ no, page: 0, label: `${no}번` }))
    : (() => {
        const list = buildRegistrationConsentChecks(first.slots)
        return list.length > 0 ? list : KB_CONSENT_CHECKS
      })()

  const [agreed, setAgreed] = useState<number[]>(() => agreedItemsRange(itemCount))
  const [choosing, setChoosing] = useState(false)
  const [signature, setSignature] = useState<string | null>(null)
  const [guardianName, setGuardianName] = useState(guardian?.name ?? '')
  const [relation, setRelation] = useState<GuardianRelation | undefined>(guardian?.relation)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 고치기 시작하면 지난 안내는 지운다.
  useEffect(() => setError(null), [agreed, signature, guardianName, relation])

  const toggle = (no: number): void =>
    setAgreed((prev) => (prev.includes(no) ? prev.filter((n) => n !== no) : [...prev, no].sort((a, b) => a - b)))

  const submit = async (): Promise<void> => {
    if (busy) return
    if (agreed.length === 0) return setError('동의한 항목이 없습니다.')
    if (guardian && !guardianName.trim()) return setError('부모님 이름을 적어 주세요.')
    if (guardian && !relation) return setError('자녀와의 관계를 골라 주세요.')
    if (!signature) return setError(guardian ? '부모님 서명을 해 주세요.' : '서명을 해 주세요.')
    setBusy(true)
    setError(null)
    const res = await savePreConsent({
      registrationId,
      signerName: customerName,
      agreedItems: agreed,
      ...(guardian && relation
        ? { guardian: { name: guardianName, relation, signatureDataUrl: signature } }
        : { signatureDataUrl: signature })
    })
    setBusy(false)
    if (res.ok) onClose(true)
    else setError(res.error ?? '서명을 저장하지 못했습니다.')
  }

  const allAgreed = agreed.length === itemCount

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#0e1e3a] shadow-xl sm:rounded-2xl sm:pb-4">
        <h3 className="text-[17px] font-extrabold text-[#0e1e3a]">{heading}</h3>

        {/* 어느 보험사에 적용되는지 한눈에 — 서명 1개가 이 보험사 전부에 들어간다 */}
        <div className="mt-2 flex flex-wrap gap-1" aria-label="서명이 적용되는 보험사">
          {specs.map((s) => (
            <span
              key={s.key}
              className="rounded-full bg-[#e8f3ff] px-2 py-0.5 text-[11.5px] font-bold text-[#1b64da]"
            >
              {s.name} <span className="font-semibold text-[#475569]">동의함 {s.checkCount}곳</span>
            </span>
          ))}
        </div>

        <p className="mt-2 rounded-xl bg-[#e0f2fe] px-3 py-2.5 text-[15px] font-semibold leading-6 text-[#075985]">
          {guardian ? (
            <>
              <b>{customerName || '자녀'}</b>의 법정대리인 <b>{guardianName.trim() || '부모님'}</b>은(는) 안내받은{' '}
            </>
          ) : (
            <>
              <b>{customerName || '고객'}</b> 본인은 안내받은{' '}
            </>
          )}
          {isBatch ? (
            <>
              손해보험 {specs.length}곳 고객등록 동의서(총 {totalPages}쪽 · 동의함 {totalChecks}곳)를 확인했고,{' '}
              {allAgreed ? '동의함 전체에 모두 동의합니다.' : `고른 ${agreed.length}개 번호의 동의함에만 동의합니다.`}
            </>
          ) : (
            <>
              {first.name} 고객등록 동의서({first.pages}쪽)를 확인했고,{' '}
              {allAgreed
                ? `동의함 ${itemCount}곳에 모두 동의합니다.`
                : `동의함 ${itemCount}곳 중 아래에서 고른 ${agreed.length}곳에 동의합니다.`}
            </>
          )}
        </p>
        {isBatch ? (
          <p className="mt-1.5 text-[12px] leading-4 text-[#475569]">
            서명 1개로 선택한 {specs.length}개 보험사 동의서 모두에 들어갑니다 — 보험사마다 동의함 개수(8~12곳)에 맞춰
            자동으로 채워집니다.
          </p>
        ) : null}

        {guardian ? (
          <div className="mt-3 rounded-xl border border-[#fcd34d] bg-[#fffbeb] p-3 text-[#0e1e3a]">
            <p className="text-[13.5px] font-bold text-[#92400e]">
              만 14세 미만 자녀입니다. 자녀 대신 부모님이 직접 서명해 주세요.
            </p>
            <label className="mt-2.5 block text-[12.5px] font-bold text-[#334155]">
              부모님 이름
              <input
                value={guardianName}
                onChange={(e) => setGuardianName(e.target.value)}
                maxLength={50}
                disabled={busy}
                placeholder="서명하는 분 성함"
                className="mt-1 w-full rounded-lg border border-[#cbd5e1] bg-white px-3 py-2.5 text-[16px] font-medium text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#1b64da] focus:outline-none"
              />
            </label>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="자녀와의 관계">
              <span className="mr-1 text-[12.5px] font-bold text-[#334155]">자녀와의 관계</span>
              {GUARDIAN_RELATIONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={relation === r}
                  disabled={busy}
                  onClick={() => setRelation(r)}
                  className={[
                    'min-h-11 min-w-14 rounded-lg border px-3 text-[14px] font-bold',
                    relation === r ? 'border-[#1b64da] bg-[#1b64da] text-white' : 'border-[#cbd5e1] bg-white text-[#334155]'
                  ].join(' ')}
                >
                  {r}
                </button>
              ))}
            </div>
            <p className="mt-2.5 text-[12.5px] leading-5 text-[#334155]">
              서명은 동의서의 법정대리인(친권자) 칸에 들어갑니다. 이 칸에는 “본인은 다른 친권자와 합의 하에 공동으로 친권을
              행사합니다”라는 확인 문구가 있습니다.
            </p>
          </div>
        ) : null}

        <div className="mt-3 rounded-xl border border-[#e2e8f0] p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-bold text-[#334155]">
            <PenLine className="h-3.5 w-3.5" /> {guardian ? '부모님 서명' : '고객 서명'} — 마우스·손가락으로 그려 주세요
          </div>
          <SignaturePad
            value={signature}
            onChange={setSignature}
            width={460}
            height={190}
            hint="서명은 동의서 작성에만 쓰고, 팩스 접수가 끝나면 서버에서 지웁니다. 팩스로 보낸 동의서 사본(서명 포함)은 접수 기록으로 보관됩니다."
          />
        </div>

        {choosing ? (
          <div className="mt-3 rounded-xl border border-[#e2e8f0] p-3">
            <p className="text-[13px] font-bold text-[#334155]">동의하지 않는 항목은 눌러서 빼 주세요</p>
            {isBatch ? (
              <p className="mt-1 text-[11.5px] leading-4 text-[#64748b]">
                번호는 각 보험사 동의서의 동의함 순서(1쪽 위→아래)입니다. 같은 번호가 선택한 모든 보험사에서 함께
                빠집니다.
              </p>
            ) : null}
            <div className={isBatch ? 'mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-6' : 'mt-2 grid grid-cols-3 gap-1.5'}>
              {checks.map((c) => {
                const on = agreed.includes(c.no)
                return (
                  <button
                    key={c.no}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    disabled={busy}
                    onClick={() => toggle(c.no)}
                    className={[
                      'flex min-w-0 items-center justify-center gap-1 rounded-lg border px-2 py-2.5 text-[13px] font-bold',
                      on ? 'border-[#1b64da] bg-[#1b64da] text-white' : 'border-[#cbd5e1] bg-white text-[#64748b]'
                    ].join(' ')}
                  >
                    {on ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                    <span className="truncate">{c.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setChoosing(true)}
            className="mt-2 text-[13px] font-semibold text-[#475569] underline underline-offset-2"
          >
            동의하지 않는 항목이 있어요
          </button>
        )}

        {error ? (
          <p role="alert" className="mt-3 flex items-start gap-1.5 rounded-lg bg-[#ffe4e6] px-3 py-2 text-[13px] font-semibold text-[#be123c]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> <span className="min-w-0 flex-1 break-words">{error}</span>
          </p>
        ) : null}
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onClose(false)}
            className="shrink-0 rounded-lg border border-[#cbd5e1] bg-white px-4 py-3 text-[14px] font-bold text-[#334155] disabled:opacity-50"
          >
            나중에
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#1b64da] px-4 py-3 text-[14px] font-bold text-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            동의하고 서명 제출
          </button>
        </div>
      </div>
    </div>
  )
}
