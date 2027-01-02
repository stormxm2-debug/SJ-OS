import { useCallback, useEffect, useState } from 'react'
import KbJobNameBox from '@renderer/components/customer/KbJobNameBox'
import KbPreConsentDialog from '@renderer/components/customer/KbPreConsentDialog'
import { loadGuardianSigned, loadPreConsentStatus, type PreConsentStatus } from '@renderer/services/commercial/registrationPreConsentService'
import {
  requestRegistrationAfterFax,
  requestRegistrationRetry,
  requestKbRegisterAfterManualFax
} from '@renderer/services/commercial/registrationService'
import { parseRrn } from '@renderer/services/commercial/customerValidation'
import { registrationConsentInsurersFor, selfSignInsurers } from '@renderer/services/insurance-claim/registrationConsentDefaults'
import { isSignedToday, isUnder14, showManualFaxRegisterButton } from '@renderer/services/insurance-claim/registrationPreConsent'
import { parseRegistrationFaxFailureNote } from '@shared/insurance/registrationFaxNote'
import { registerStopKind } from '@shared/insurance/registrationRegisterNote'
import type { CustomerRegistration } from '@renderer/services/commercial/registrationService'

/**
 * 고객등록 대기 1건의 **일괄** 서명 진행 상태 — [일괄 동의서 서명 받기] → 서명 받음(자동 처리 대기) → 팩스 접수(승인 대기).
 * 담당자(FC)·대표·총무가 각자 PC·휴대폰에서 같은 버튼을 쓴다.
 * 한 번 받은 서명은 이 요청의 손해보험사 전부(최대 11곳)의 동의서에 함께 쓰인다.
 */
export default function KbPreConsentStatus({
  reg,
  insurerName,
  insurers,
  hideInsurerList = false,
  allowPostFaxRegister = false,
  onSigned
}: {
  reg: CustomerRegistration
  /** 하위 호환 — 한 곳만 지정할 때(생략하면 KB손해보험) */
  insurerName?: string
  /** 이 요청에 포함된 손해보험사 목록 — 주면 이 전부에 같은 서명을 쓴다 */
  insurers?: string[]
  /** 바깥 카드가 이미 보험사 배지를 보여줄 때는 중복으로 그리지 않는다 */
  hideInsurerList?: boolean
  /**
   * 승인 대기 카드에 [KB 승인됨 · 고객등록 진행] 버튼을 보여 준다.
   * 관리자·총무(백오피스) 카드에서만 true — 누르면 확인 모달 1회 뒤 register_requested_at 을 기록한다.
   */
  allowPostFaxRegister?: boolean
  onSigned?: () => void
}): JSX.Element {
  // undefined: 확인 중 · null: 조회 실패
  const [status, setStatus] = useState<PreConsentStatus | null | undefined>()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [manualFaxConfirmOpen, setManualFaxConfirmOpen] = useState(false)
  // 만 14세 미만은 동의서에 부모 서명이 들어간다 — 본인 서명만 있는 요청은 부모 서명을 더 받는다.
  const under14 = isUnder14(reg.customer?.rrn)
  const [guardianSigned, setGuardianSigned] = useState<boolean | null>(null)
  const needsGuardian = under14 && guardianSigned === false && Boolean(status?.signedAt) && !status?.faxedAt
  const minor = (parseRrn(reg.customer?.rrn)?.age ?? 19) < 19

  const asked = registrationConsentInsurersFor(insurers && insurers.length > 0 ? insurers : [insurerName ?? 'KB손해보험'])
  const signable = selfSignInsurers(asked, minor)
  // 미성년 본인 서명 방식이 확인되지 않은 보험사만 있는 요청
  const minorBlocked = asked.length > 0 && signable.length === 0
  const specs = minorBlocked ? asked : signable
  const labels = specs.length > 0 ? specs.map((s) => s.name) : [insurerName ?? 'KB손해보험']
  const isBatch = labels.length > 1
  const label = isBatch ? '일괄 동의서' : labels[0]

  const reload = useCallback(async (): Promise<void> => {
    const [next, signed] = await Promise.all([loadPreConsentStatus(reg.id), under14 ? loadGuardianSigned(reg.id) : null])
    setGuardianSigned(signed)
    setStatus(next)
  }, [reg.id, under14])
  // reg 는 목록을 새로 읽을 때마다 새 객체라, 실시간 갱신 때 상태도 함께 갱신된다.
  useEffect(() => void reload(), [reload, reg])

  const fmt = (iso: string): string =>
    new Date(iso).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  const includesKb = labels.some((n) => n.replace(/\s+/g, '') === 'KB손해보험')
  // 팩스 접수 전인데 워커가 남긴 팩스 실패 메모가 있으면 — 서명은 받아 두었지만 팩스가 안 나갔다는 안내
  const faxFailure = status && !status.faxedAt && !status.kbRegisteredAt ? parseRegistrationFaxFailureNote(reg.note) : null

  // PC 워커가 자동 고객등록을 멈춘 건 — 이미 진행 요청을 눌렀어도 다시 누를 수 있게 한다.
  const registerStop =
    includesKb && status?.faxedAt && !status.kbRegisteredAt ? registerStopKind(reg.note, status.registerRequestedAt) : null

  // KB 승인 확인 뒤 고객등록 진행 요청 — 확인 모달 1회 → register_requested_at 기록.
  const requestPostFaxRegister = async (): Promise<void> => {
    if (busy) return
    const confirmed = window.confirm(
      [
        ...(registerStop === 'unconfirmed'
          ? [
              'KB 화면에서 이 고객이 등록되지 않은 것을 확인하셨나요?',
              '',
              '앞에서 KB [저장]까지 눌렀지만 결과를 확인하지 못했습니다.',
              '이미 등록돼 있으면 [취소]를 누르고 [완료]로 처리해 주세요.'
            ]
          : ['KB 팩스 승인을 확인하셨나요?', '', '이미 KB에 등록된 고객이면 다시 진행하지 마세요.']),
        '',
        `고객: ${reg.customerName || '(고객)'}`,
        '동의서 팩스는 다시 보내지 않고, PC 워커가 KB 고객정보 입력과 저장을 자동으로 진행합니다.',
        '',
        '[KB 승인됨 · 고객등록 진행] — 지금 요청할까요?'
      ].join('\n')
    )
    if (!confirmed) return
    setBusy(true)
    setRequestError(null)
    const previous = status?.registerRequestedAt
    const res = previous ? await requestRegistrationRetry(reg.id, previous) : await requestRegistrationAfterFax(reg.id)
    setBusy(false)
    if (!res.ok) setRequestError(res.error ?? '고객등록 진행 요청을 저장하지 못했습니다.')
    await reload()
  }

  // 팩스 접수 기록(consent_faxed_at)이 비어 있어도 직접 팩스를 이미 보낸 요청이면 — 확인 1회 뒤
  // consent_faxed_at + register_requested_at 을 기록해 PC 워커가 registerOnly 로 고객등록만 진행하게 한다.
  const canManualFaxRegister = showManualFaxRegisterButton({
    registrationStatus: reg.status,
    includesKb,
    allowPostFaxRegister,
    statusLoaded: status !== undefined && status !== null,
    consentFaxedAt: reg.consentFaxedAt,
    faxedAt: status?.faxedAt,
    registerRequestedAt: status?.registerRequestedAt,
    kbRegisteredAt: status?.kbRegisteredAt
  })
  const requestManualFaxRegister = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setRequestError(null)
    const res = await requestKbRegisterAfterManualFax(reg.id)
    setBusy(false)
    setManualFaxConfirmOpen(false)
    if (!res.ok) setRequestError(res.error ?? '고객등록 진행 요청을 저장하지 못했습니다.')
    await reload()
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
      {status === undefined ? (
        <span className="text-[#64748b]">{label} 서명 확인 중…</span>
      ) : status === null ? (
        <span className="font-semibold text-[#92400e]">{label} 서명 상태를 불러오지 못했습니다. 새로고침해 주세요.</span>
      ) : status.faxedAt ? (
        <>
          <span className="rounded-full bg-[#e0f2fe] px-2.5 py-1 font-bold text-[#075985]">
            ✓ {isBatch ? '동의서 팩스 접수' : `${labels[0]} 동의서 팩스 접수`} · 승인 대기 · {fmt(status.faxedAt)}
          </span>
          {status.kbRegisteredAt ? (
            <>
              <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 font-bold text-[#065f46]">
                ✓ {includesKb ? 'KB ' : ''}고객등록 완료 · {fmt(status.kbRegisteredAt)}
              </span>
              <span className="text-[#475569]">같은 요청의 다른 보험사는 별도 처리한 뒤 [완료]를 눌러 주세요.</span>
            </>
          ) : status.registerRequestedAt && !registerStop ? (
            <>
              <span className="rounded-full bg-[#ede9fe] px-2.5 py-1 font-bold text-[#5b21b6]">
                ⏳ 고객등록 진행 대기 중 · {fmt(status.registerRequestedAt)}
              </span>
              <span className="text-[#475569]">PC 워커가 켜져 있으면 KB 고객등록을 자동으로 진행합니다.</span>
            </>
          ) : (
            <>
              {registerStop ? (
                <span className="basis-full break-words rounded-lg bg-[#fef3c7] px-2.5 py-1.5 font-semibold text-[#92400e]">
                  {registerStop === 'unconfirmed'
                    ? '⚠ 고객등록 결과 확인 필요 — KB 화면에서 먼저 확인해 주세요. 등록돼 있으면 [완료]로 처리하고, 안 돼 있을 때만 다시 진행하세요.'
                    : '⚠ 고객등록 멈춤 — PC 워커가 자동 재시도를 멈췄습니다. KB 승인을 확인한 뒤 다시 진행하세요.'}
                </span>
              ) : null}
              {allowPostFaxRegister && registerStop === 'stopped' && reg.customer?.job ? (
                <KbJobNameBox job={reg.customer.job} note={reg.note} canEdit />
              ) : null}
              {allowPostFaxRegister && includesKb ? (
                <button
                  type="button"
                  onClick={() => void requestPostFaxRegister()}
                  disabled={busy}
                  className="rounded-lg bg-[#1b64da] px-3 py-2 font-bold text-white hover:bg-[#1557c0] disabled:opacity-60"
                >
                  {busy ? '요청 저장 중…' : 'KB 승인됨 · 고객등록 진행'}
                </button>
              ) : null}
            </>
          )}
        </>
      ) : needsGuardian ? (
        <>
          <span className="basis-full rounded-lg bg-[#fef3c7] px-2.5 py-1.5 font-bold text-[#92400e]">
            ⚠ 만 14세 미만 자녀 — 부모님 서명이 필요합니다. 받으면 PC 워커가 이어서 진행합니다.
          </span>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-lg bg-[#1b64da] px-3 py-2 font-bold text-white hover:bg-[#1557c0]"
          >
            부모 서명 받기
          </button>
        </>
      ) : status.signedAt && !isSignedToday(status.signedAt) ? (
        <span className="rounded-lg bg-[#fef3c7] px-2.5 py-1.5 font-bold text-[#92400e]">
          ⚠ {label} 다시 서명 필요 · {fmt(status.signedAt)} 서명은 날짜가 지났습니다. 대표·총무가 [서명 지우고 다시 받기]를 누르면 다시
          서명받을 수 있습니다.
        </span>
      ) : status.signedAt ? (
        <>
          <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 font-bold text-[#065f46]">
            ✓ {isBatch ? `일괄 동의서 서명 받음 (${labels.length}곳)` : `${labels[0]} ${under14 ? '부모' : '고객'} 서명 받음`} · {fmt(status.signedAt)}
          </span>
          {faxFailure ? (
            <span className="font-semibold text-[#b45309]">
              {faxFailure.kind === 'unconfirmed'
                ? '⚠ 동의서 팩스 발송 확인 필요 — 대표·총무가 엔팩스 발송결과를 확인해야 합니다.'
                : '⚠ 동의서 팩스 미발송 — PC 워커를 다시 실행해야 합니다.'}
            </span>
          ) : null}
        </>
      ) : !reg.customerName.trim() ? (
        <span className="font-semibold text-[#92400e]">고객 이름을 확인할 수 없어 서명을 받을 수 없습니다. 고객 정보를 확인해 주세요.</span>
      ) : minorBlocked ? (
        <span className="font-semibold text-[#92400e]">미성년 고객의 앱 서명은 KB손해보험만 받을 수 있습니다. 이 보험사는 총무가 직접 등록해 주세요.</span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-lg bg-[#1b64da] px-3 py-2 font-bold text-white hover:bg-[#1557c0]"
          >
            {isBatch ? '일괄 동의서 서명 받기' : under14 ? `${labels[0]} 부모 서명 받기` : `${labels[0]} 고객 서명 받기`}
          </button>
          <span className="text-[#475569]">
            {isBatch
              ? `한 번 서명하면 선택한 ${labels.length}개 손해보험사 동의서에 모두 들어갑니다. 동의서 PDF를 먼저 보여 드린 뒤 서명받으세요.`
              : under14
                ? '만 14세 미만 자녀라 부모님이 서명합니다. 동의서 PDF를 먼저 보여 드린 뒤 서명받으세요.'
                : '동의서 PDF를 먼저 보여 드린 뒤 서명받으세요.'}
          </span>
        </>
      )}
      {canManualFaxRegister ? (
        manualFaxConfirmOpen ? (
          <div
            role="alertdialog"
            aria-label="팩스 이미 보냄 확인"
            data-testid="kb-manual-fax-confirm"
            className="basis-full rounded-xl border border-[#93c5fd] bg-[#eff6ff] p-2.5 text-[12px] leading-4 text-[#0e1e3a]"
          >
            <div className="font-extrabold">동의서 팩스를 이미 보내신 경우에만 눌러 주세요.</div>
            <p className="mt-0.5 break-words">팩스는 다시 보내지 않고 KB 전산 고객등록만 자동으로 진행합니다.</p>
            <p className="mt-0.5 break-words text-[#475569]">
              고객: <b>{reg.customerName || '(고객)'}</b> · 이미 KB에 등록된 고객이면 다시 진행하지 마세요.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void requestManualFaxRegister()}
                disabled={busy}
                data-testid="kb-manual-fax-confirm-go"
                className="rounded-lg bg-[#1b64da] px-3 py-2 text-[12.5px] font-bold text-white hover:bg-[#1557c0] disabled:opacity-60"
              >
                {busy ? '요청 저장 중…' : '진행'}
              </button>
              <button
                type="button"
                onClick={() => setManualFaxConfirmOpen(false)}
                disabled={busy}
                className="rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
              >
                취소
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (busy) return
              setRequestError(null)
              setManualFaxConfirmOpen(true)
            }}
            disabled={busy}
            data-testid="kb-manual-fax-register-btn"
            className="rounded-lg border border-[#93c5fd] bg-white px-3 py-2 font-bold text-[#1b64da] hover:bg-[#e8f3ff] disabled:opacity-60"
          >
            팩스 이미 보냄 · KB 고객등록만 진행
          </button>
        )
      ) : null}
      {requestError ? (
        <span role="alert" className="w-full font-semibold text-[#be123c]">
          {requestError}
        </span>
      ) : null}
      {!hideInsurerList && isBatch && status !== undefined && status !== null && (status.signedAt || status.faxedAt || (!minorBlocked && Boolean(reg.customerName.trim()))) ? (
        <div className="flex basis-full flex-wrap gap-1" aria-label="일괄 서명 적용 보험사">
          {labels.map((n) => (
            <span key={n} className="rounded-full bg-[#e8f3ff] px-2 py-0.5 text-[11px] font-semibold text-[#1b64da]">
              {n}
            </span>
          ))}
        </div>
      ) : null}
      {open ? (
        <KbPreConsentDialog
          registrationId={reg.id}
          customerName={reg.customerName}
          insurers={labels}
          guardian={under14 ? {} : undefined}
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
