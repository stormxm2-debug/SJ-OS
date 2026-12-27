import { SMS_QUEUE_WAITING_TEXT } from '@shared/insurance/smsOutbox'
import type { QuickSendOutcome } from '@renderer/services/health-record/hiraQuickSend'

/**
 * PC 워커 문자 대기열 폴링 규칙 (화면 · 단독 테스트).
 *
 * 솔라피 발신 IP 거절로 send-hira-link-sms 가 202 { queued:true, queueId } 를 돌려주면
 * PC 워커가 3초마다 집어 보낸다. 화면은 queueId 행의 status 를 1.5초마다(최대 18초) 읽는다:
 *   - sent            → '✅ 010-****-5678로 발송 완료! …'
 *   - failed / expired → 솔직한 오류 + [수동 모드] 자동 펼침 (이미 만든 같은 링크 재사용 — 중복 링크 없음)
 *   - 18초 넘게 대기  → 솔직한 시간 초과 안내 + [수동 모드] 자동 펼침
 */

export const SMS_QUEUE_POLL_INTERVAL_MS = 1500
export const SMS_QUEUE_POLL_TIMEOUT_MS = 18000

export { SMS_QUEUE_WAITING_TEXT }

export type SmsQueuePollOutcome = 'sent' | 'failed' | 'timeout'

export interface SmsQueuePollRow {
  ok: boolean
  status?: string
  recipientMasked?: string
  errorMessage?: string
  error?: string
}

export interface SmsQueuePollResult {
  outcome: SmsQueuePollOutcome
  /** sent 일 때만 — 010-****-5678 */
  recipientMasked?: string
  error?: string
  code?: 'SMS_QUEUE_FAILED' | 'SMS_QUEUE_TIMEOUT'
  /** 상태를 읽은 횟수(테스트·디버그용) */
  polls?: number
}

export interface SmsQueuePollDeps {
  fetchRow: (queueId: string) => Promise<SmsQueuePollRow>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  intervalMs?: number
  timeoutMs?: number
}

/** 실패·만료 안내 — 서버의 error_message 는 이미 마스킹된 짧은 문구(<=300자)만 담는다. */
export function smsQueueFailureMessage(status: string, errorMessage?: string): string {
  const detail = String(errorMessage ?? '').trim().slice(0, 200)
  if (status === 'expired') {
    return 'PC 워커가 10분 안에 문자를 보내지 못해 대기열에서 만료됐어요. 아래 [수동 모드]에서 같은 링크로 바로 보내 주세요.'
  }
  return `PC 워커가 문자를 보내지 못했어요${detail ? ` — ${detail}` : ''}. 아래 [수동 모드]에서 같은 링크로 바로 보내 주세요.`
}

export function smsQueueTimeoutMessage(timeoutMs: number = SMS_QUEUE_POLL_TIMEOUT_MS): string {
  const sec = Math.max(1, Math.round(timeoutMs / 1000))
  return `PC 워커가 ${sec}초 안에 발송을 확인하지 못했어요. 아래 [수동 모드]에서 같은 링크로 바로 보내 주세요.`
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 대기열 행 1건을 상태가 끝(sent·failed·expired)날 때까지 폴링한다.
 * fetchRow 가 일시적으로 실패해도 계속 다시 본다(최종 판단은 시간 초과).
 */
export async function pollSmsOutboxQueue(
  queueId: string,
  deps: SmsQueuePollDeps
): Promise<SmsQueuePollResult> {
  const intervalMs = Math.max(1, deps.intervalMs ?? SMS_QUEUE_POLL_INTERVAL_MS)
  const timeoutMs = Math.max(0, deps.timeoutMs ?? SMS_QUEUE_POLL_TIMEOUT_MS)
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? defaultSleep
  const deadline = now() + timeoutMs
  let polls = 0
  for (;;) {
    polls += 1
    let row: SmsQueuePollRow | null = null
    try {
      row = await deps.fetchRow(queueId)
    } catch {
      row = null
    }
    if (row?.ok) {
      const status = String(row.status ?? '').trim()
      if (status === 'sent') {
        return { outcome: 'sent', recipientMasked: row.recipientMasked, polls }
      }
      if (status === 'failed' || status === 'expired') {
        return {
          outcome: 'failed',
          code: 'SMS_QUEUE_FAILED',
          error: smsQueueFailureMessage(status, row.errorMessage),
          polls
        }
      }
    }
    const remaining = deadline - now()
    if (remaining <= 0) {
      return { outcome: 'timeout', code: 'SMS_QUEUE_TIMEOUT', error: smsQueueTimeoutMessage(timeoutMs), polls }
    }
    await sleep(Math.min(intervalMs, remaining))
  }
}

/**
 * 폴링 결과를 1줄 발송 결과(QuickSendOutcome)에 반영한다.
 *  - sent    → ok:true, queued:false, 가린 번호(완료 문구용)
 *  - failed / timeout → ok:false, queued:false, suggestManual:true — **linkUrl·shareText 는 그대로 둔다**
 *    (수동 모드가 같은 링크를 재사용하므로 링크가 두 번 만들어지지 않는다).
 */
export function applySmsPollToOutcome(out: QuickSendOutcome, polled: SmsQueuePollResult): QuickSendOutcome {
  if (polled.outcome === 'sent') {
    return {
      ...out,
      ok: true,
      queued: false,
      maskedPhone: polled.recipientMasked || out.maskedPhone,
      error: undefined,
      code: undefined,
      missing: undefined,
      suggestManual: false
    }
  }
  return {
    ...out,
    ok: false,
    queued: false,
    code: polled.code ?? 'SMS_QUEUE_FAILED',
    error: polled.error ?? smsQueueTimeoutMessage(),
    suggestManual: true
  }
}
