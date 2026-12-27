import { useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, Phone, Wrench } from 'lucide-react'
import {
  formatPhoneInput,
  hiraLinkSmsSentText,
  SOLAPI_REQUIRED_SECRETS
} from '@shared/insurance/hiraLinkSms'
import { BRAND, brandSiteUrl } from '@renderer/brand/brand'
import { createHyphenHealthLink } from '@renderer/services/health-record/hyphenHealthService'
import { getSmsOutboxRow, sendHiraLinkSms } from '@renderer/services/health-record/hiraLinkSmsService'
import { quickSendHyphenLink, type QuickSendOutcome } from '@renderer/services/health-record/hiraQuickSend'
import {
  applySmsPollToOutcome,
  pollSmsOutboxQueue,
  SMS_QUEUE_WAITING_TEXT
} from '@renderer/services/health-record/hiraSmsQueuePoll'
import type { UploadKind } from '@renderer/services/health-record/healthUploadService'
import HiraManualModePanel from '@renderer/components/health-record/HiraManualModePanel'
import { useHealthManualMode } from '@renderer/components/health-record/HealthManualModeContext'

/**
 * 건강기록 조회 맨 위 1줄 바 — 번호만 넣고 [⚡ 문자로 바로 보내기] 한 번.
 *
 *   [ 010-0000-0000 ]  [ ⚡ 문자로 바로 보내기 ]  [ 수동 모드 ]
 *
 * - ①에서 고른 고객이 있으면 그 이름·번호(customerPhone)가 자동으로 쓰인다.
 *   이름을 비워 두고 번호만 넣어도 링크 행에는 '고객'으로 저장되고 바로 발송된다.
 * - 한 번 누르면 하이픈 간편인증 링크 발급 + 솔라피 문자(LMS) 발송을 한 번에 한다.
 * - 솔라피가 발신 IP 를 거절하면 엣지가 PC 워커 대기열에 넣고 202 { queued:true, queueId } 를 돌려준다.
 *   그동안은 📡 PC 워커로 문자 보내는 중… (잠시만요) → 1.5초마다 최대 18초 상태를 읽어
 *   sent 면 완료, failed/시간 초과면 솔직한 오류 + [수동 모드] 자동 펼침(같은 링크 그대로 재사용).
 * - 실패(솔라피 오류·링크 발급 실패)하면 바로 아래 [수동 모드]가 펼쳐져
 *   카톡 문구 복사 · 문자 앱으로 열기(sms:) · 0원 PDF 업로드 링크를 1탭으로 쓸 수 있다.
 * - 화면에는 가린 번호(010-****-5678)만 보여 주고, 번호 원문은 로그로 남기지 않는다.
 */
export default function HiraQuickSendBar({
  customerName,
  customerId,
  customerPhone,
  kind
}: {
  /** ①에서 고르거나 입력한 고객 이름 — 비어 있어도 된다 */
  customerName: string
  customerId?: string
  /** ①에서 고른 고객의 휴대폰 번호 — 있으면 번호 칸을 미리 채운다 */
  customerPhone: string
  /** ②에서 고른 자료 종류 — 수동 모드의 0원 PDF 업로드 링크 종류 */
  kind: UploadKind
}): JSX.Element {
  const [phone, setPhone] = useState(() => formatPhoneInput(customerPhone))
  const [phase, setPhase] = useState<'idle' | 'sending' | 'queued' | 'sent' | 'error'>('idle')
  const [outcome, setOutcome] = useState<QuickSendOutcome | null>(null)
  // 수동 모드 펼침 — 화면(HealthRecordPage)이 HealthManualModeContext 로 함께 제어하면 그 스위치를 쓰고
  // (1·2·3 올리기 카드도 같이 열림), 혼자 렌더될 때(테스트 등)는 이 컴포넌트 state 로 연다.
  const manualMode = useHealthManualMode()
  const [manualLocal, setManualLocal] = useState(false)
  const manualOpen = manualMode ? manualMode.open : manualLocal
  const setManualOpen = (open: boolean): void => {
    if (manualMode) manualMode.setOpen(open)
    else setManualLocal(open)
  }

  // ①에서 고객을 고르면 그 번호를 미리 채운다.
  useEffect(() => {
    if (customerPhone) setPhone(formatPhoneInput(customerPhone))
  }, [customerPhone])

  const sending = phase === 'sending'
  /** 보내는 중 · PC 워커 대기 중에는 번호 칸과 버튼을 잠근다(중복 발송 방지) */
  const busy = sending || phase === 'queued'
  const highlightManual = phase === 'error' && Boolean(outcome?.suggestManual)

  const changePhone = (v: string): void => {
    if (busy) return
    setPhone(formatPhoneInput(v))
    if (phase !== 'idle') {
      setPhase('idle')
      setOutcome(null)
    }
  }

  const send = async (): Promise<void> => {
    if (busy) return
    setPhase('sending')
    setOutcome(null)
    const origin = brandSiteUrl(BRAND, typeof window !== 'undefined' ? window.location.origin : '')
    const out = await quickSendHyphenLink(
      { createLink: createHyphenHealthLink, sendSms: sendHiraLinkSms },
      { phone, customerName, customerId: customerId || undefined, appOrigin: origin, brandName: BRAND.name }
    )
    // PC 워커 대기열에 들어간 경우 — 1.5초마다 최대 18초 상태를 읽어 완료/오류로 넘긴다.
    if (out.ok && out.queued && out.queueId) {
      setOutcome(out)
      setPhase('queued')
      const polled = await pollSmsOutboxQueue(out.queueId, { fetchRow: getSmsOutboxRow })
      const finalOut = applySmsPollToOutcome(out, polled)
      setOutcome(finalOut)
      setPhase(finalOut.ok ? 'sent' : 'error')
      if (finalOut.suggestManual) setManualOpen(true)
      return
    }
    setOutcome(out)
    setPhase(out.ok ? 'sent' : 'error')
    if (out.suggestManual) setManualOpen(true)
  }

  const missingSecrets = outcome?.missing?.length ? outcome.missing : [...SOLAPI_REQUIRED_SECRETS]

  return (
    <section id="hira-quick-send" data-testid="hira-quick-send-bar" className="rounded-2xl border border-[#bfdbfe] bg-[#eff6ff] p-3 text-[#0e1e3a] shadow-sm sm:p-4">
      {/* 맨 위 1줄 — 390px 에서는 번호 칸이 한 줄, 버튼 두 개가 그 아래 한 줄로 자연스럽게 접힌다 */}
      <div className="flex flex-wrap items-stretch gap-2">
        <div className="relative min-w-0 basis-full flex-1 sm:basis-auto">
          <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748b]" />
          <input
            id="hira-quick-phone"
            aria-label="받는 분 휴대폰 번호"
            value={phone}
            onChange={(e) => changePhone(e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            placeholder="010-0000-0000"
            disabled={busy}
            className="min-h-[46px] w-full rounded-xl border border-[#cbd5e1] bg-white py-2.5 pl-9 pr-3 text-[16px] font-extrabold tracking-tight text-[#0e1e3a] placeholder:font-normal placeholder:text-[#94a3b8] outline-none focus:border-[#2272eb] disabled:opacity-60"
          />
        </div>
        <div className="flex min-w-0 flex-1 items-stretch gap-2 sm:flex-none">
          <button
            id="hira-quick-send-btn"
            type="button"
            onClick={() => void send()}
            disabled={busy}
            className="inline-flex min-h-[46px] flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#0e1e3a] px-3.5 text-[14.5px] font-black text-white transition hover:opacity-90 disabled:opacity-60 sm:flex-none"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {phase === 'queued' ? 'PC 워커로 보내는 중…' : sending ? '보내는 중…' : '⚡ 문자로 바로 보내기'}
          </button>
          <button
            id="hira-manual-toggle"
            type="button"
            aria-expanded={manualOpen}
            aria-controls="hira-manual-panel"
            onClick={() => setManualOpen(!manualOpen)}
            className={[
              'inline-flex min-h-[46px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border bg-white px-3 text-[14px] font-extrabold text-[#0e1e3a] transition hover:bg-[#f1f5f9]',
              highlightManual ? 'border-[#be123c] ring-2 ring-[#be123c]/25' : 'border-[#0e1e3a]'
            ].join(' ')}
          >
            <Wrench className="h-4 w-4 text-[#b0821f]" />
            수동 모드
            {manualOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {phase === 'queued' ? (
        <p role="status" data-testid="hira-quick-queued" className="mt-2.5 rounded-lg bg-[#e0ecff] px-3 py-2 text-[12.5px] font-extrabold text-[#1d4ed8]">
          {SMS_QUEUE_WAITING_TEXT}
        </p>
      ) : null}

      {phase === 'sent' && outcome ? (
        <p role="status" data-testid="hira-quick-sent" className="mt-2.5 rounded-lg bg-[#d1fae5] px-3 py-2 text-[12.5px] font-extrabold text-[#065f46]">
          {hiraLinkSmsSentText('hyphen_auth', outcome.maskedPhone)}
        </p>
      ) : null}

      {phase === 'error' && outcome ? (
        <div role="alert" data-testid="hira-quick-error" className="mt-2.5 rounded-lg bg-[#ffe4e6] px-3 py-2 text-[12.5px] font-semibold text-[#be123c]">
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{outcome.error}</span>
          </div>
          {outcome.code === 'SOLAPI_NOT_CONFIGURED' ? (
            <div className="mt-1.5 rounded-md bg-white/70 px-2.5 py-2 text-[12px] leading-5 text-[#7f1d1d]">
              <b>설정 필요</b> — Supabase 시크릿에 이 이름으로 등록하면 바로 문자로 발송돼요:
              <div className="mt-1 flex flex-wrap gap-1">
                {missingSecrets.map((k) => (
                  <code key={k} className="rounded bg-[#fee2e2] px-1.5 py-0.5 font-mono text-[11.5px] font-bold text-[#991b1b]">
                    {k}
                  </code>
                ))}
              </div>
            </div>
          ) : null}
          {outcome.suggestManual ? (
            <p className="mt-1.5 text-[12px] leading-5 text-[#7f1d1d]">
              아래 <b>수동 모드</b>에서 바로 보낼 수 있어요 — 카톡 문구 복사 · 문자 앱으로 열기(sms:) · 0원 PDF 업로드 링크.
            </p>
          ) : null}
        </div>
      ) : null}

      {manualOpen ? (
        <HiraManualModePanel
          phone={phone}
          customerName={customerName}
          customerId={customerId}
          kind={kind}
          existingHyphenLink={outcome?.linkUrl ? { url: outcome.linkUrl, shareText: outcome.shareText ?? '' } : null}
          onClose={() => setManualOpen(false)}
        />
      ) : null}
    </section>
  )
}
