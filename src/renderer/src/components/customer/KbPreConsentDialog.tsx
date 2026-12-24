import { useEffect, useState } from 'react'
import { AlertTriangle, Check, Loader2 } from 'lucide-react'
import SignaturePad from '@renderer/components/insurance-claim/SignaturePad'
import { savePreConsent } from '@renderer/services/commercial/registrationPreConsentService'
import {
  buildRegistrationConsentChecks,
  KB_CONSENT_CHECKS,
  KB_CONSENT_ITEM_COUNT
} from '@renderer/services/insurance-claim/registrationPreConsent'
import { registrationConsentInsurerFor } from '@renderer/services/insurance-claim/registrationConsentDefaults'

/**
 * 손해보험 고객등록 서명 — 직원이 동의서 PDF 를 보여준 뒤 휴대폰을 건네고 **고객이 서명만** 하는 화면.
 *
 * - 서명 바로 위에 무엇에 서명하는지 한 문장으로 보여준다(기본: 동의함 N곳 모두 동의).
 * - 동의하지 않는 항목이 있으면 고객이 뺄 수 있고, 뺀 항목은 동의서에 체크되지 않는다.
 * - 바깥을 눌러도 닫히지 않는다(서명하다 사라지지 않게).
 */
export default function KbPreConsentDialog({
  registrationId,
  customerName,
  insurerName = 'KB손해보험',
  onClose
}: {
  registrationId: string
  customerName: string
  /** 어느 보험사 동의서인지 — 생략하면 KB손해보험(기존 동작) */
  insurerName?: string
  onClose: (saved: boolean) => void
}): JSX.Element {
  const spec = registrationConsentInsurerFor(insurerName)
  const insurerLabel = spec?.name ?? insurerName
  const checks = spec ? buildRegistrationConsentChecks(spec.slots) : KB_CONSENT_CHECKS
  const itemCount = checks.length || KB_CONSENT_ITEM_COUNT
  const pages = spec?.pages ?? 3
  const [agreed, setAgreed] = useState<number[]>(() => checks.map((c) => c.no))
  const [choosing, setChoosing] = useState(false)
  const [signature, setSignature] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 고치기 시작하면 지난 안내는 지운다.
  useEffect(() => setError(null), [agreed, signature])

  const toggle = (no: number): void =>
    setAgreed((prev) => (prev.includes(no) ? prev.filter((n) => n !== no) : [...prev, no].sort((a, b) => a - b)))

  const submit = async (): Promise<void> => {
    if (busy) return
    if (agreed.length === 0) return setError('동의한 항목이 없습니다.')
    if (!signature) return setError('서명을 해 주세요.')
    setBusy(true)
    setError(null)
    const res = await savePreConsent({ registrationId, signerName: customerName, agreedItems: agreed, signatureDataUrl: signature })
    setBusy(false)
    if (res.ok) onClose(true)
    else setError(res.error ?? '서명을 저장하지 못했습니다.')
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${insurerLabel} 고객등록 서명`}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 text-[#0e1e3a] shadow-xl sm:rounded-2xl">
        <h3 className="text-[17px] font-extrabold text-[#0e1e3a]">{insurerLabel} 고객등록 서명</h3>
        <p className="mt-2 rounded-xl bg-[#e0f2fe] px-3 py-2.5 text-[15px] font-semibold leading-6 text-[#075985]">
          <b>{customerName || '고객'}</b> 본인은 안내받은 {insurerLabel} 고객등록 동의서({pages}쪽)를 확인했고,{' '}
          {agreed.length === itemCount
            ? `동의함 ${itemCount}곳에 모두 동의합니다.`
            : `동의함 ${itemCount}곳 중 아래에서 고른 ${agreed.length}곳에 동의합니다.`}
        </p>

        <div className="mt-3">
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
            <div className="mt-2 grid grid-cols-3 gap-1.5">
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
                      'flex items-center justify-center gap-1 rounded-lg border px-2 py-2.5 text-[13px] font-bold',
                      on ? 'border-[#1b64da] bg-[#1b64da] text-white' : 'border-[#cbd5e1] bg-white text-[#64748b]'
                    ].join(' ')}
                  >
                    {on ? <Check className="h-3.5 w-3.5" /> : null}
                    {c.label}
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
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </p>
        ) : null}
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onClose(false)}
            className="rounded-lg border border-[#cbd5e1] bg-white px-4 py-3 text-[14px] font-bold text-[#334155] disabled:opacity-50"
          >
            나중에
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#1b64da] px-4 py-3 text-[14px] font-bold text-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            동의하고 서명 제출
          </button>
        </div>
      </div>
    </div>
  )
}
