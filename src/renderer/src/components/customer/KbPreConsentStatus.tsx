import { useCallback, useEffect, useState } from 'react'
import KbPreConsentDialog from '@renderer/components/customer/KbPreConsentDialog'
import { loadPreConsentStatus, type PreConsentStatus } from '@renderer/services/commercial/registrationPreConsentService'
import { parseRrn } from '@renderer/services/commercial/customerValidation'
import type { CustomerRegistration } from '@renderer/services/commercial/registrationService'

/**
 * 고객등록 대기 1건의 서명 진행 상태 — [고객 서명 받기] → 서명 받음(자동 처리 대기) → 팩스 접수(보험사 승인 대기).
 * 담당자(FC)·대표·총무가 각자 휴대폰에서 같은 버튼을 쓴다.
 */
export default function KbPreConsentStatus({
  reg,
  insurerName = 'KB손해보험',
  onSigned
}: {
  reg: CustomerRegistration
  /** 어느 보험사 동의서인지 — 생략하면 KB손해보험(기존 동작) */
  insurerName?: string
  onSigned?: () => void
}): JSX.Element {
  // undefined: 확인 중 · null: 조회 실패
  const [status, setStatus] = useState<PreConsentStatus | null | undefined>()
  const [open, setOpen] = useState(false)
  const minor = (parseRrn(reg.customer?.rrn)?.age ?? 19) < 19

  const reload = useCallback(async (): Promise<void> => setStatus(await loadPreConsentStatus(reg.id)), [reg.id])
  // reg 는 목록을 새로 읽을 때마다 새 객체라, 실시간 갱신 때 상태도 함께 갱신된다.
  useEffect(() => void reload(), [reload, reg])

  const fmt = (iso: string): string =>
    new Date(iso).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
      {status === undefined ? (
        <span className="text-[#64748b]">{insurerName} 서명 확인 중…</span>
      ) : status === null ? (
        <span className="font-semibold text-[#92400e]">{insurerName} 서명 상태를 불러오지 못했습니다. 새로고침해 주세요.</span>
      ) : status.faxedAt ? (
        <span className="rounded-full bg-[#e0f2fe] px-2.5 py-1 font-bold text-[#075985]">
          ✓ {insurerName} 동의서 팩스 접수 · {insurerName} 승인 대기 · {fmt(status.faxedAt)}
        </span>
      ) : status.signedAt ? (
        <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 font-bold text-[#065f46]">
          ✓ {insurerName} 고객 서명 받음 · {fmt(status.signedAt)}
        </span>
      ) : !reg.customerName.trim() ? (
        <span className="font-semibold text-[#92400e]">고객 이름을 확인할 수 없어 서명을 받을 수 없습니다. 고객 정보를 확인해 주세요.</span>
      ) : minor ? (
        <span className="font-semibold text-[#92400e]">미성년 고객은 본인 서명만으로 받을 수 없습니다.</span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-lg bg-[#1b64da] px-3 py-2 font-bold text-white hover:bg-[#1557c0]"
          >
            {insurerName} 고객 서명 받기
          </button>
          <span className="text-[#475569]">동의서 PDF를 먼저 보여 드린 뒤 서명받으세요.</span>
        </>
      )}
      {open ? (
        <KbPreConsentDialog
          registrationId={reg.id}
          customerName={reg.customerName}
          insurerName={insurerName}
          onClose={(saved) => {
            setOpen(false)
            void reload()
            if (saved) onSigned?.()
          }}
        />
      ) : null}
    </div>
  )
}
