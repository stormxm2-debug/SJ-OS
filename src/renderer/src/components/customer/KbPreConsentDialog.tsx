import { useEffect, useState } from 'react'
import { AlertTriangle, Check, Loader2 } from 'lucide-react'
import SignaturePad from '@renderer/components/insurance-claim/SignaturePad'
import { savePreConsent } from '@renderer/services/commercial/registrationPreConsentService'
import {
  KB_CONSENT_ITEMS,
  preConsentProblem,
  type KbConsentItem
} from '@renderer/services/insurance-claim/registrationPreConsent'

/**
 * KB손해보험 고객등록 사전 동의 — 담당자가 기기를 건네고 **고객이 직접** 읽고 동의·이름·서명하는 화면.
 *
 * - 처음에는 아무 항목도 선택돼 있지 않고 '모두 동의'도 없다(항목별로 직접 고른다).
 * - 이름을 미리 채우지 않는다. 고객이 쓴 이름이 등록할 고객과 다르면 저장하지 않는다.
 * - 바깥을 눌러도 닫히지 않는다(서명하다 사라지지 않게).
 */
export default function KbPreConsentDialog({
  registrationId,
  customerName,
  items = KB_CONSENT_ITEMS,
  save = savePreConsent,
  onClose
}: {
  registrationId: string
  customerName: string
  items?: readonly KbConsentItem[]
  save?: typeof savePreConsent
  onClose: (saved: boolean) => void
}): JSX.Element {
  const [agreed, setAgreed] = useState<number[]>([])
  const [signerName, setSignerName] = useState('')
  const [signature, setSignature] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 고객이 고치기 시작하면 지난 안내는 지운다.
  useEffect(() => setError(null), [agreed, signerName, signature])

  const toggle = (no: number): void =>
    setAgreed((prev) => (prev.includes(no) ? prev.filter((n) => n !== no) : [...prev, no].sort((a, b) => a - b)))

  const submit = async (): Promise<void> => {
    if (busy) return
    const problem = preConsentProblem({ items, agreedItems: agreed, signerName, customerName, signatureDataUrl: signature })
    if (problem || !signature) {
      setError(problem ?? '서명을 해 주세요.')
      return
    }
    setBusy(true)
    setError(null)
    const res = await save({ registrationId, signerName, agreedItems: agreed, signatureDataUrl: signature })
    setBusy(false)
    if (res.ok) onClose(true)
    else setError(res.error ?? '서명을 저장하지 못했습니다.')
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="KB손해보험 고객등록 동의"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-2xl bg-white text-[#0e1e3a] shadow-xl sm:rounded-2xl">
        <div className="border-b border-[#e2e8f0] px-4 py-3">
          <h3 className="text-[17px] font-extrabold text-[#0e1e3a]">KB손해보험 고객등록 동의</h3>
          <p className="mt-0.5 text-[13px] text-[#475569]">
            <b className="text-[#0e1e3a]">{customerName || '고객'}</b>님, 내용을 읽고 항목별로 직접 선택해 주세요.
          </p>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {items.map((it) => {
            const on = agreed.includes(it.no)
            return (
              <div key={it.no} className="rounded-xl border border-[#e2e8f0] bg-white p-3">
                <div className="flex items-start gap-2">
                  <span
                    className={[
                      'mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold',
                      it.required ? 'bg-[#ffe4e6] text-[#be123c]' : 'bg-[#f1f5f9] text-[#475569]'
                    ].join(' ')}
                  >
                    {it.required ? '필수' : '선택'}
                  </span>
                  <span className="text-[14px] font-bold leading-5 text-[#0e1e3a]">
                    {it.no}. {it.title}
                  </span>
                </div>
                <div className="mt-2 max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#f1f5f9] px-3 py-2 text-[13px] leading-5 text-[#334155]">
                  {it.body}
                </div>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={`${it.no}번 동의`}
                  disabled={busy}
                  onClick={() => toggle(it.no)}
                  className={[
                    'mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-[14px] font-bold',
                    on ? 'border-[#1b64da] bg-[#1b64da] text-white' : 'border-[#cbd5e1] bg-white text-[#334155]'
                  ].join(' ')}
                >
                  {on ? <Check className="h-4 w-4" /> : null}
                  {on ? '동의함' : '동의하려면 누르기'}
                </button>
              </div>
            )
          })}

          <label className="block">
            <span className="text-[13px] font-bold text-[#334155]">이름</span>
            <input
              value={signerName}
              onChange={(e) => setSignerName(e.target.value)}
              disabled={busy}
              maxLength={50}
              autoComplete="off"
              placeholder="고객 본인 이름"
              className="mt-1 w-full rounded-lg border border-[#cbd5e1] bg-white px-3 py-2.5 text-[16px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
            />
          </label>

          <div>
            <div className="mb-1 text-[13px] font-bold text-[#334155]">서명</div>
            <SignaturePad
              value={signature}
              onChange={setSignature}
              hint="서명은 KB손해보험 고객등록 동의서 작성에만 쓰고, 팩스 접수가 끝나면 서버에서 지웁니다. 팩스로 보낸 동의서 사본(서명 포함)은 접수 기록으로 보관됩니다."
            />
          </div>
        </div>

        <div className="border-t border-[#e2e8f0] px-4 py-3">
          {error ? (
            <p role="alert" className="mb-2 flex items-start gap-1.5 rounded-lg bg-[#ffe4e6] px-3 py-2 text-[13px] font-semibold text-[#be123c]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </p>
          ) : null}
          <div className="flex gap-2">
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
              동의 {agreed.length}/{items.length} · 서명 제출
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
