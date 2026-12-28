import { useEffect, useReducer } from 'react'
import { Loader2, Send, AlertTriangle, MessageSquareText } from 'lucide-react'
import {
  buildHiraLinkSmsMessage,
  formatPhoneInput,
  HIRA_SMS_KIND_LABEL,
  hiraLinkSmsSentText,
  maskPhone,
  normalizePhone,
  phoneProblem,
  smsHref,
  SOLAPI_REQUIRED_SECRETS,
  type HiraLinkSmsKind
} from '@shared/insurance/hiraLinkSms'
import { BRAND } from '@renderer/brand/brand'
import { hiraLinkSmsUiReducer, initialHiraLinkSmsUi } from '@renderer/services/health-record/hiraLinkSmsUi'
import { getSmsOutboxRow, sendHiraLinkSms } from '@renderer/services/health-record/hiraLinkSmsService'
import { pollSmsOutboxQueue, SMS_QUEUE_WAITING_TEXT, smsQueueTimeoutMessage } from '@renderer/services/health-record/hiraSmsQueuePoll'

/**
 * 건강기록 조회 고객 링크 — 받는 분 휴대폰 번호를 넣고 [⚡ 문자로 바로 발송].
 * 누르면 한 번 더 인라인 확인(가린 번호 + 링크 종류 + 건당 요금) → 솔라피 자동 문자(LMS).
 * - 성공: "✅ 010-****-5678로 발송 완료! 고객님 인증 끝나면 여기로 바로 알림 와요"
 * - 솔라피 설정이 없으면(SOLAPI_NOT_CONFIGURED): 빠진 시크릿 이름 + [문자 앱으로 열기 (sms:)] 대체 링크.
 */
export default function HealthLinkSmsSend({
  kind,
  url,
  customerName,
  defaultPhone = ''
}: {
  kind: HiraLinkSmsKind
  url: string
  customerName: string
  defaultPhone?: string
}): JSX.Element {
  const [state, dispatch] = useReducer(hiraLinkSmsUiReducer, defaultPhone, (p: string) => initialHiraLinkSmsUi(p ? formatPhoneInput(p) : ''))

  // ①에서 고객을 고르면 그 고객 번호를 미리 채운다.
  useEffect(() => {
    if (defaultPhone) dispatch({ type: 'phone', value: formatPhoneInput(defaultPhone) })
  }, [defaultPhone])

  const phoneOk = phoneProblem(state.phone) === null
  const maskedNow = phoneOk ? maskPhone(normalizePhone(state.phone)) : ''
  const sending = state.phase === 'sending' || state.phase === 'queued'
  const missingSecrets = state.missing.length > 0 ? state.missing : [...SOLAPI_REQUIRED_SECRETS]
  const fallbackText = buildHiraLinkSmsMessage({ kind, url, customerName, brandName: BRAND.name }).text
  const fallbackHref = phoneOk ? smsHref(state.phone, fallbackText) : ''

  const send = async (): Promise<void> => {
    if (state.phase !== 'confirm') return
    dispatch({ type: 'start' })
    const res = await sendHiraLinkSms({
      toPhone: normalizePhone(state.phone),
      url,
      customerName: customerName.trim(),
      kind
    })
    // PC 워커 대기열에 들어간 경우 — 1.5초마다 최대 18초 상태를 읽어 완료/오류로 넘긴다.
    if (res.ok && res.queued && res.queueId) {
      const queuedMasked = res.recipientMasked ?? maskedNow
      dispatch({ type: 'queue', maskedPhone: queuedMasked })
      const polled = await pollSmsOutboxQueue(res.queueId, { fetchRow: getSmsOutboxRow })
      if (polled.outcome === 'sent') dispatch({ type: 'done', maskedPhone: polled.recipientMasked ?? queuedMasked })
      else
        dispatch({
          type: 'fail',
          error: polled.error ?? smsQueueTimeoutMessage(),
          code: polled.code ?? 'SMS_QUEUE_FAILED',
          missing: []
        })
      return
    }
    if (res.ok) dispatch({ type: 'done', maskedPhone: res.maskedPhone ?? maskedNow })
    else
      dispatch({
        type: 'fail',
        error: res.error ?? '문자를 보내지 못했어요. 잠시 후 다시 시도해 주세요.',
        code: res.code ?? '',
        missing: res.missing ?? []
      })
  }

  return (
    <div className="mt-3 rounded-xl border border-[#dbe6f5] bg-[#f8fbff] p-3" data-testid={`hira-sms-send-${kind}`}>
      <label htmlFor={`hira-sms-phone-${kind}`} className="block text-[12.5px] font-extrabold text-[#0e1e3a]">
        받는 분 휴대폰 번호 <span className="font-semibold text-[#64748b]">(문자로 바로 발송 · 선택)</span>
      </label>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <input
          id={`hira-sms-phone-${kind}`}
          value={state.phone}
          onChange={(e) => dispatch({ type: 'phone', value: formatPhoneInput(e.target.value) })}
          inputMode="numeric"
          autoComplete="off"
          placeholder="010-0000-0000"
          disabled={sending}
          className="min-h-[42px] min-w-0 flex-1 basis-[150px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[14px] font-semibold text-[#0e1e3a] placeholder:font-normal placeholder:text-[#94a3b8] outline-none focus:border-[#2272eb] disabled:opacity-60"
        />
        <button
          id={`hira-sms-send-btn-${kind}`}
          type="button"
          onClick={() => dispatch({ type: 'ask' })}
          disabled={sending}
          className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#0e1e3a] px-3.5 text-[13.5px] font-extrabold text-white hover:opacity-90 disabled:opacity-60"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageSquareText className="h-4 w-4 text-[#e6c877]" />}
          {state.phase === 'queued' ? 'PC 워커로 보내는 중…' : sending ? '보내는 중…' : '⚡ 문자로 바로 발송'}
        </button>
      </div>

      {/* 한 단계 인라인 확인 — 가린 번호 + 링크 종류 + 건당 요금 */}
      {state.phase === 'confirm' ? (
        <div role="group" aria-label="문자 발송 확인" className="mt-2 rounded-lg border border-[#f1d48a] bg-[#fffaf0] px-3 py-2.5">
          <p className="text-[13px] font-extrabold text-[#6b5216]">
            {state.maskedPhone}님에게 ‘{HIRA_SMS_KIND_LABEL[kind]}’ 문자를 보낼까요?
          </p>
          <p className="mt-0.5 text-[12px] text-[#8a6a1f]">건당 문자 요금이 나가요. 번호를 한 번 더 확인해 주세요.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              id={`hira-sms-confirm-btn-${kind}`}
              type="button"
              onClick={() => void send()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#2272eb] px-3.5 text-[13px] font-extrabold text-white hover:brightness-110"
            >
              <Send className="h-3.5 w-3.5" /> 문자 보내기
            </button>
            <button
              id={`hira-sms-cancel-btn-${kind}`}
              type="button"
              onClick={() => dispatch({ type: 'cancel' })}
              className="inline-flex min-h-[38px] items-center rounded-lg border border-[#cbd5e1] bg-white px-3.5 text-[13px] font-bold text-[#334155] hover:bg-[#f8fafc]"
            >
              취소
            </button>
          </div>
        </div>
      ) : null}

      {state.phase === 'queued' ? (
        <p role="status" data-testid="hira-sms-queued" className="mt-2 rounded-lg bg-[#e0ecff] px-3 py-2 text-[12.5px] font-extrabold text-[#1d4ed8]">
          {SMS_QUEUE_WAITING_TEXT}
        </p>
      ) : null}

      {state.phase === 'sent' ? (
        <p role="status" className="mt-2 rounded-lg bg-[#d1fae5] px-3 py-2 text-[12.5px] font-extrabold text-[#065f46]">
          {hiraLinkSmsSentText(kind, state.sentTo || maskedNow)}
        </p>
      ) : null}

      {state.phase === 'error' ? (
        <div role="alert" className="mt-2 rounded-lg bg-[#ffe4e6] px-3 py-2 text-[12.5px] font-semibold text-[#be123c]">
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{state.error}</span>
          </div>
          {state.code === 'SOLAPI_NOT_CONFIGURED' ? (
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
          {phoneOk ? (
            <a
              href={fallbackHref}
              className="mt-2 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#be123c] bg-white px-3.5 text-[12.5px] font-extrabold text-[#be123c] hover:bg-[#fff1f2]"
            >
              📱 문자 앱으로 열기 (sms:)
            </a>
          ) : null}
        </div>
      ) : null}

      <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#64748b]">
        고객님 휴대폰으로 이 링크를 문자(LMS)로 보내요. 고객이 인증(또는 PDF 업로드)을 마치면 「올린 자료」에 바로 나타나고 알림이 와요.
      </p>
    </div>
  )
}
