/**
 * PC 워커 경유 솔라피 문자 릴레이 대기열 — 공용 규칙 (엣지 함수 · 화면 · PC 워커 · 테스트 공용).
 *
 * 왜 있나
 *  - 솔라피 SMS API 키는 발신 IP 화이트리스트를 요구한다. Supabase Edge Function 은 egress IP 가
 *    바뀔 수 있어 "허용되지 않은 IP" 로 거절될 때가 있다.
 *  - 집/사무실 PC 의 워커(workers/kb-automation)는 이미 화이트리스트 IP 로 24시간 돌고 있으므로,
 *    엣지가 직접 못 보낸 문자를 대기열(public.sms_outbox_queue)에 넣으면 PC 워커가 대신 보낸다.
 *
 * 흐름
 *  1) send-hira-link-sms(엣지) — 솔라피가 IP 거절을 주거나 SOLAPI_RELAY_MODE=worker 이면
 *     대기열에 status='pending' 으로 1행 넣고 202 { ok:true, queued:true, queueId, recipientMasked } 응답.
 *  2) PC 워커 — claim_next_sms_outbox() 로 원자적으로 1건 선점(FOR UPDATE SKIP LOCKED)
 *     → 솔라피 POST /messages/v4/send → finish_sms_outbox(id, 'sent'|'failed', ...).
 *  3) finish_sms_outbox 는 같은 트랜잭션에서 recipient_to 를 NULL 로 지우고(원문 번호 즉시 삭제),
 *     sent 이면 staff_sms_usage_logs 에 정확히 1행을 남긴다(중복 집계 없음).
 *
 * 보안 원칙
 *  - recipient_to(원문 번호)는 pending · sending 동안만 둔다 — sent / failed / expired 가 되면
 *    반드시 NULL (DB CHECK 제약이 강제). 화면·로그에는 recipient_masked(010-****-5678)만.
 *  - 대기열 쓰기(insert) · 선점 · 마감은 service_role 또는 SECURITY DEFINER 함수로만.
 *    재직 직원(authenticated)은 자기 행만 SELECT 할 수 있다(RLS).
 *  - 엣지 함수는 로그·응답에 번호 원문·토큰·고객 이름을 남기지 않는다.
 *
 * 엣지 함수(supabase/functions/send-hira-link-sms/index.ts)와 PC 워커가 이 파일을 그대로 import 한다.
 */
import { HIRA_SMS_KINDS, maskPhone, normalizePhone } from './hiraLinkSms.ts'
import { SMS_MSG_TYPES, type SmsMsgType } from './smsUsage.ts'

export const SMS_OUTBOX_TABLE = 'sms_outbox_queue'
export const SMS_OUTBOX_MIGRATION_FILE = '20261227_sms_outbox_queue.sql'

/** 대기열 행 유효시간 — 만든 뒤 10분이 지나면 발송하지 않고 expired 로 닫는다(원문 번호 삭제). */
export const SMS_OUTBOX_TTL_MINUTES = 10

export const SMS_OUTBOX_STATUSES = ['pending', 'sending', 'sent', 'failed', 'expired'] as const
export type SmsOutboxStatus = (typeof SMS_OUTBOX_STATUSES)[number]

/** 끝난 상태 — 이 상태에서는 recipient_to 가 반드시 NULL 이다. */
export const SMS_OUTBOX_TERMINAL_STATUSES = ['sent', 'failed', 'expired'] as const
/** 아직 발송 중(원문 번호를 들고 있는) 상태 */
export const SMS_OUTBOX_ACTIVE_STATUSES = ['pending', 'sending'] as const

export function isTerminalSmsOutboxStatus(status: unknown): boolean {
  return (SMS_OUTBOX_TERMINAL_STATUSES as readonly string[]).includes(String(status ?? '').trim())
}

/** 엣지 함수 환경변수 — 'worker' 면 솔라피를 직접 부르지 않고 항상 PC 워커 대기열로 넣는다. */
export const SMS_RELAY_MODE_ENV_KEY = 'SOLAPI_RELAY_MODE'
export function isWorkerRelayMode(raw: unknown): boolean {
  return String(raw ?? '').trim().toLowerCase() === 'worker'
}

/** 대기열 상태 문구 — 화면(HiraQuickSendBar · HealthLinkSmsSend)이 그대로 보여 준다. */
export const SMS_QUEUE_WAITING_TEXT = '📡 PC 워커로 문자 보내는 중… (잠시만요)'

// ── 솔라피 IP 거절 판별 ─────────────────────────────────────────────────────────

/**
 * 솔라피가 발신 IP 화이트리스트 거절을 돌려줬는지 판별한다.
 *  - 예: "허용되지 않은 IP 입니다", "NotAllowedIP", "IP is not allowed", 403 + "...IP..."
 *  - 일반 수신번호 오류("invalid receiver") · 5xx · 네트워크 오류는 해당하지 않는다.
 */
export function isSolapiIpError(httpStatus: number | undefined, message: unknown): boolean {
  const m = String(message ?? '').trim()
  if (!m) return false
  if (/허용되지\s*않은\s*i?p/i.test(m)) return true
  if (/not[\s_-]*allowed[\s_-]*ip|ip[\s_-]*not[\s_-]*allowed|unregistered[\s_-]*ip|invalid[\s_-]*ip[\s_-]*address/i.test(m)) {
    return true
  }
  if (/\bIP\b/i.test(m) && /(허용|차단|등록|화이트|whitelist|denied|forbidden|blocked|not\s+allowed)/i.test(m)) return true
  if (httpStatus === 403 && /\bIP\b/i.test(m)) return true
  return false
}

// ── 대기열 행 만들기 ─────────────────────────────────────────────────────────────

export interface SmsOutboxQueueRow {
  staff_id: string
  link_id: string | null
  link_kind: (typeof HIRA_SMS_KINDS)[number]
  recipient_masked: string
  recipient_to: string
  message_text: string
  msg_type: SmsMsgType
  status: 'pending'
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MASKED_PHONE_RE = /^[0-9]{3}-\*{4}-[0-9]{4}$/
export const SMS_OUTBOX_MESSAGE_MAX_CHARS = 2000

/**
 * 엣지 함수가 대기열에 넣을 1행. 형식이 맞지 않으면 null(잘못된 번호·빈 문구는 절대 넣지 않는다).
 * recipient_to 는 pending 동안만 보관하고, 마감(finish_sms_outbox)이 NULL 로 지운다.
 */
export function buildSmsOutboxQueueRow(input: {
  staffId: string
  linkId?: string | null
  linkKind: string
  toPhone: string
  messageText: string
  msgType: string
}): SmsOutboxQueueRow | null {
  const staffId = String(input.staffId ?? '').trim()
  if (!UUID_RE.test(staffId)) return null
  if (!(HIRA_SMS_KINDS as readonly string[]).includes(String(input.linkKind))) return null
  if (!(SMS_MSG_TYPES as readonly string[]).includes(String(input.msgType))) return null
  const phone = normalizePhone(String(input.toPhone ?? ''))
  if (!/^010\d{8}$/.test(phone)) return null
  const masked = maskPhone(phone)
  if (!MASKED_PHONE_RE.test(masked)) return null
  const messageText = String(input.messageText ?? '').trim()
  if (!messageText || messageText.length > SMS_OUTBOX_MESSAGE_MAX_CHARS) return null
  const rawLinkId = input.linkId === undefined || input.linkId === null ? '' : String(input.linkId).trim()
  const linkId = rawLinkId && UUID_RE.test(rawLinkId) ? rawLinkId : null
  return {
    staff_id: staffId,
    link_id: linkId,
    link_kind: input.linkKind as SmsOutboxQueueRow['link_kind'],
    recipient_masked: masked,
    recipient_to: phone,
    message_text: messageText,
    msg_type: input.msgType as SmsMsgType,
    status: 'pending'
  }
}

/** 대기열 표가 아직 없거나(미적용 SQL) 스키마 캐시에 없는 오류인지. */
export function isSmsOutboxTableMissing(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null
  const code = String(e?.code ?? '')
  const msg = String(e?.message ?? '')
  return code === '42P01' || code === 'PGRST205' || /relation .* does not exist|could not find the table/i.test(msg)
}

/** 대기열 insert 실패 로그용 — 번호·토큰 없이 표 이름·코드만. */
export function smsOutboxWarning(error: unknown): Record<string, string | boolean> {
  const e = error as { code?: unknown } | null
  const code = String(e?.code ?? '').trim() || 'UNKNOWN'
  const missingTable = isSmsOutboxTableMissing(error)
  return {
    table: SMS_OUTBOX_TABLE,
    code,
    missingTable,
    note: missingTable
      ? `${SMS_OUTBOX_MIGRATION_FILE} 미적용 — PC 워커 문자 대기열에 넣지 못했습니다.`
      : 'PC 워커 문자 대기열에 넣지 못했습니다.'
  }
}
