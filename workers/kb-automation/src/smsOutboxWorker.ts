import { createHmac, randomUUID } from 'node:crypto'
import {
  buildSolapiAuthHeader,
  buildSolapiSmsPayload,
  digitsOnly,
  HIRA_AUTH_SMS_SUBJECT,
  maskPhone,
  missingSolapiSecrets,
  normalizePhone,
  safeProviderError
} from '../../../src/shared/insurance/hiraLinkSms'
import {
  isSolapiIpError,
  SMS_OUTBOX_ACTIVE_STATUSES,
  type SmsOutboxStatus
} from '../../../src/shared/insurance/smsOutbox'
import {
  parseSmsUnitCost,
  SMS_UNIT_COST_DEFAULT,
  SMS_UNIT_COST_ENV_KEYS
} from '../../../src/shared/insurance/smsUsage'
import { maskSensitive, type Logger } from './logger'

/**
 * PC 워커 경유 솔라피 문자 릴레이 — `sms_outbox_queue` 의 pending 건을 3초마다 집어 대신 보낸다.
 *
 *  - 왜: 솔라피 SMS API 키는 발신 IP 화이트리스트를 요구한다. Supabase Edge Function egress IP 가
 *    바뀌면 "허용되지 않은 IP" 로 거절되는데, 이 PC(이미 화이트리스트에 등록된 IP)가 대신 보낸다.
 *  - 선점은 DB 함수 `claim_next_sms_outbox` 가 FOR UPDATE SKIP LOCKED 로 원자적으로 처리한다 —
 *    두 워커가 동시에 돌아도 같은 문자를 두 번 보내지 않는다. 로그인한 직원 계정의 행만
 *    가져오고, 대표(owner) 계정이면 전 직원의 행을 가져온다(20261228_sms_outbox_owner_relay.sql).
 *  - 발송 성공: finish_sms_outbox(id, 'sent', providerMessageId) — 서버가 recipient_to 를 NULL 로 지우고
 *    staff_sms_usage_logs 에 정확히 1행을 남긴다(워커는 표를 직접 쓰지 않는다 · 같은 트랜잭션 = 중복 집계 없음).
 *  - 발송 실패: finish_sms_outbox(id, 'failed', null, 안전한 오류 문구) — recipient_to NULL.
 *      · 일시적 네트워크 오류(fetch 예외)만 1초 뒤 한 번 더 시도한다.
 *      · 솔라피가 응답한 영구 오류(IP 거절 · 키/발신번호 오류 · 4xx/5xx)는 바로 failed.
 *  - 설정: workers/kb-automation/.env 의 SOLAPI_API_KEY · SOLAPI_API_SECRET · SOLAPI_SENDER_PHONE
 *    3개가 모두 있을 때만 동작한다(없으면 시작할 때 안내 한 줄만 남기고 건너뛴다 — 다른 기능은 그대로).
 *  - 로그·error_message 에 번호 원문·키·토큰을 남기지 않는다(가린 번호 010-****-5678 만).
 */

export const SMS_OUTBOX_POLL_INTERVAL_MS = 3000
export const SMS_OUTBOX_BATCH_LIMIT = 10
export const SMS_OUTBOX_RETRY_DELAY_MS = 1000
export const SMS_OUTBOX_ERROR_MAX = 280
export const SOLAPI_SEND_URL = 'https://api.solapi.com/messages/v4/send'

export interface SmsOutboxItem {
  id: string
  staffId: string
  linkId: string | null
  linkKind: 'hyphen_auth' | 'pdf_upload'
  recipientMasked: string
  recipientTo: string | null
  messageText: string
  msgType: 'SMS' | 'LMS'
  status: SmsOutboxStatus
  attempts: number
  createdAt: string | null
  claimedAt: string | null
  completedAt: string | null
  expiresAt: string | null
}

export interface SmsOutboxFinishInput {
  id: string
  status: 'sent' | 'failed'
  providerMessageId?: string | null
  errorMessage?: string | null
  smsUnitCost?: number
  lmsUnitCost?: number
}

/** 대기열 접근 추상화 — 실제 구현은 sjClient(Supabase RPC), 테스트는 가짜 객체를 넣는다. */
export interface SmsOutboxGateway {
  /** pending 1건을 원자적으로 sending 선점. 없으면 null. */
  claimNext: (workerName: string) => Promise<SmsOutboxItem | null>
  /** sending 행을 sent/failed 로 마감(원문 번호 삭제 + sent 면 사용량 원장 1행). 실제로 바뀌면 true. */
  finish: (input: SmsOutboxFinishInput) => Promise<boolean>
}

export interface SmsOutboxRelayConfig {
  apiKey: string
  apiSecret: string
  /** 숫자만 (예: 0212345678) */
  senderPhone: string
  workerName: string
  smsUnitCost: number
  lmsUnitCost: number
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s ? s : null
}

/** DB 행(snake_case) → 워커 모델. 이미 camelCase 로 온 값도 받아 준다. */
export function mapSmsOutboxRow(row: Record<string, unknown>): SmsOutboxItem {
  const pick = (snake: string, camel: string): unknown => (row[snake] !== undefined ? row[snake] : row[camel])
  const statusRaw = str(pick('status', 'status')) ?? 'pending'
  const linkKindRaw = str(pick('link_kind', 'linkKind')) ?? 'hyphen_auth'
  const msgTypeRaw = str(pick('msg_type', 'msgType')) ?? 'LMS'
  return {
    id: String(pick('id', 'id') ?? ''),
    staffId: String(pick('staff_id', 'staffId') ?? ''),
    linkId: str(pick('link_id', 'linkId')),
    linkKind: linkKindRaw === 'pdf_upload' ? 'pdf_upload' : 'hyphen_auth',
    recipientMasked: String(pick('recipient_masked', 'recipientMasked') ?? ''),
    recipientTo: str(pick('recipient_to', 'recipientTo')),
    messageText: String(pick('message_text', 'messageText') ?? ''),
    msgType: msgTypeRaw === 'SMS' ? 'SMS' : 'LMS',
    status: statusRaw as SmsOutboxStatus,
    attempts: Number(pick('attempts', 'attempts') ?? 0) || 0,
    createdAt: str(pick('created_at', 'createdAt')),
    claimedAt: str(pick('claimed_at', 'claimedAt')),
    completedAt: str(pick('completed_at', 'completedAt')),
    expiresAt: str(pick('expires_at', 'expiresAt'))
  }
}

/**
 * .env 에서 릴레이 설정을 읽는다 — SOLAPI_API_KEY · SOLAPI_API_SECRET · SOLAPI_SENDER_PHONE 이
 * 모두 있어야 동작한다. 하나라도 없으면 null(워커는 시작할 때 안내 한 줄만 남기고 건너뛴다).
 */
export function smsOutboxRelayConfigFromEnv(
  env: Record<string, string | undefined>,
  workerName: string
): SmsOutboxRelayConfig | null {
  const apiKey = String(env.SOLAPI_API_KEY ?? '').trim()
  const apiSecret = String(env.SOLAPI_API_SECRET ?? '').trim()
  const senderPhone = digitsOnly(String(env.SOLAPI_SENDER_PHONE ?? ''))
  if (missingSolapiSecrets({ apiKey, apiSecret, senderPhone }).length > 0) return null
  return {
    apiKey,
    apiSecret,
    senderPhone,
    workerName: String(workerName ?? '').trim() || 'worker',
    smsUnitCost: parseSmsUnitCost(env[SMS_UNIT_COST_ENV_KEYS.SMS], SMS_UNIT_COST_DEFAULT.SMS),
    lmsUnitCost: parseSmsUnitCost(env[SMS_UNIT_COST_ENV_KEYS.LMS], SMS_UNIT_COST_DEFAULT.LMS)
  }
}

// ── 솔라피 발송 (node:crypto HMAC — 엣지 함수 WebCrypto 와 같은 헤더 형식) ─────────────

export interface SolapiSmsRequest {
  to: string
  from: string
  text: string
  type: 'SMS' | 'LMS'
  subject?: string
}

export interface SolapiSmsResult {
  ok: boolean
  providerMessageId?: string
  httpStatus?: number
  /** 솔라피 원문 오류(또는 예외 메시지) — 저장·로그 전 반드시 sanitizeSmsError 를 거친다. */
  errorText?: string
  /** fetch 자체가 실패(네트워크 오류) — 이 경우에만 한 번 재시도한다. */
  networkError?: boolean
}

export type SolapiSmsSender = (req: SolapiSmsRequest, cfg: SmsOutboxRelayConfig) => Promise<SolapiSmsResult>

/** 솔라피 HMAC-SHA256 인증 헤더 — date·salt 서명, 헤더 형식은 공용 buildSolapiAuthHeader. */
export function solapiAuthHeaderNode(
  apiKey: string,
  apiSecret: string,
  date: string = new Date().toISOString(),
  salt: string = randomUUID().replaceAll('-', '')
): string {
  const signature = createHmac('sha256', apiSecret).update(date + salt).digest('hex')
  return buildSolapiAuthHeader({ apiKey, date, salt, signature })
}

/** 기본 솔라피 발송기 — POST https://api.solapi.com/messages/v4/send */
export const sendSolapiSmsNode: SolapiSmsSender = async (req, cfg) => {
  let res: Response
  try {
    res = await fetch(SOLAPI_SEND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: solapiAuthHeaderNode(cfg.apiKey, cfg.apiSecret)
      },
      body: JSON.stringify(
        buildSolapiSmsPayload({
          to: req.to,
          from: cfg.senderPhone,
          text: req.text,
          type: req.type,
          subject: req.subject
        })
      )
    })
  } catch (e) {
    return { ok: false, networkError: true, errorText: e instanceof Error ? e.message : String(e) }
  }
  const data = (await res.json().catch(() => null)) as {
    messageId?: unknown
    groupId?: unknown
    errorMessage?: unknown
    message?: unknown
    errorCode?: unknown
    code?: unknown
  } | null
  if (!res.ok || !data) {
    const errorText = [data?.errorMessage, data?.message, data?.errorCode, data?.code]
      .filter((x) => typeof x === 'string' && x.trim() !== '')
      .map(String)
      .join(' ')
    return { ok: false, httpStatus: res.status, errorText: errorText || `HTTP ${res.status}` }
  }
  const providerMessageId =
    typeof data.messageId === 'string' ? data.messageId : typeof data.groupId === 'string' ? data.groupId : ''
  if (!providerMessageId) {
    return { ok: false, httpStatus: res.status, errorText: '문자 발송 결과를 확인하지 못했어요.' }
  }
  return { ok: true, providerMessageId, httpStatus: res.status }
}

/** LMS 제목 — 대기열에 제목 컬럼이 없어 링크 종류로만 정한다(선택 필드). 간편인증은 확정 제목 그대로. */
export function smsOutboxSubject(kind: SmsOutboxItem['linkKind']): string {
  return kind === 'pdf_upload' ? '심평원 PDF 업로드' : HIRA_AUTH_SMS_SUBJECT
}

/**
 * 오류 문구 정리 — 비밀값 치환 + 번호 원문 마스킹(safeProviderError) + 민감 패턴 마스킹 후 280자로 자른다.
 * DB error_message(<=300자)와 로그 어디에도 키·번호 원문이 남지 않게 한다.
 */
export function sanitizeSmsError(
  raw: unknown,
  toPhone: string,
  secrets: readonly (string | null | undefined)[] = []
): string {
  let out = String(raw ?? '')
  for (const s of secrets) {
    const v = String(s ?? '')
    if (v.length >= 4) out = out.split(v).join('[비밀값]')
  }
  out = safeProviderError(out, toPhone)
  out = maskSensitive(out)
  return out.replace(/\s+/g, ' ').trim().slice(0, SMS_OUTBOX_ERROR_MAX)
}

export interface SmsOutboxRunSummary {
  at: string
  claimed: number
  sent: number
  failed: number
  /** 네트워크 오류로 한 번 더 시도한 횟수 */
  retried: number
  items: Array<{ id: string; maskedPhone: string; outcome: 'sent' | 'failed'; providerMessageId?: string }>
  error?: string
}

export interface SmsOutboxRunOptions {
  cfg: SmsOutboxRelayConfig
  gateway: SmsOutboxGateway
  logger: Logger
  /** 테스트용 솔라피 발송기 주입. 기본 sendSolapiSmsNode */
  sendSms?: SolapiSmsSender
  /** 한 번에 처리할 최대 건수 (기본 10) */
  maxItems?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 대기열 1회 확인 — pending 건을 하나씩 원자적으로 선점해 솔라피로 보내고 sent/failed 로 마감한다.
 * 대기가 없으면 아무것도 하지 않는다.
 */
export async function runSmsOutboxOnce(opts: SmsOutboxRunOptions): Promise<SmsOutboxRunSummary> {
  const { cfg, gateway, logger } = opts
  const sendSms = opts.sendSms ?? sendSolapiSmsNode
  const sleep = opts.sleep ?? defaultSleep
  const now = opts.now ?? (() => new Date())
  const limit = Math.max(1, opts.maxItems ?? SMS_OUTBOX_BATCH_LIMIT)
  const secrets = [cfg.apiKey, cfg.apiSecret]
  const summary: SmsOutboxRunSummary = {
    at: now().toISOString(),
    claimed: 0,
    sent: 0,
    failed: 0,
    retried: 0,
    items: []
  }

  const finishSafe = async (
    item: SmsOutboxItem,
    status: 'sent' | 'failed',
    providerMessageId: string | null,
    errorMessage: string | null
  ): Promise<boolean> => {
    try {
      const ok = await gateway.finish({
        id: item.id,
        status,
        providerMessageId,
        errorMessage,
        smsUnitCost: cfg.smsUnitCost,
        lmsUnitCost: cfg.lmsUnitCost
      })
      if (!ok) {
        logger.warn(
          `[문자 릴레이] 상태를 바꾸지 못했습니다 — 이미 마감됐거나(만료 포함) 선점 상태가 아닙니다: ${item.id.slice(0, 8)}…`
        )
      }
      return ok
    } catch (e) {
      logger.error(
        `[문자 릴레이] 상태 저장 실패 — ${maskSensitive(e instanceof Error ? e.message : String(e))}`
      )
      return false
    }
  }

  for (let i = 0; i < limit; i += 1) {
    let item: SmsOutboxItem | null
    try {
      item = await gateway.claimNext(cfg.workerName)
    } catch (e) {
      const msg = maskSensitive(e instanceof Error ? e.message : String(e))
      summary.error = msg
      logger.error(`[문자 릴레이] 대기열 선점 실패: ${msg}`)
      break
    }
    if (!item) break
    summary.claimed += 1

    const masked = item.recipientMasked || maskPhone(item.recipientTo ?? '')
    const label = `[문자 릴레이] ${masked} · ${item.linkKind} · ${item.msgType} · ${item.id.slice(0, 8)}…`

    const to = normalizePhone(item.recipientTo ?? '')
    if (!/^010\d{8}$/.test(to)) {
      const note = '받는 번호가 없거나 형식이 맞지 않아 보내지 못했어요.'
      logger.error(`${label} ${note}`)
      await finishSafe(item, 'failed', null, note)
      summary.failed += 1
      summary.items.push({ id: item.id, maskedPhone: masked, outcome: 'failed' })
      continue
    }
    if (!item.messageText.trim()) {
      const note = '보낼 문자 문구가 비어 있어 보내지 못했어요.'
      logger.error(`${label} ${note}`)
      await finishSafe(item, 'failed', null, note)
      summary.failed += 1
      summary.items.push({ id: item.id, maskedPhone: masked, outcome: 'failed' })
      continue
    }

    const req: SolapiSmsRequest = {
      to,
      from: cfg.senderPhone,
      text: item.messageText,
      type: item.msgType,
      subject: item.msgType === 'LMS' ? smsOutboxSubject(item.linkKind) : undefined
    }

    let result: SolapiSmsResult
    try {
      result = await sendSms(req, cfg)
    } catch (e) {
      result = { ok: false, networkError: true, errorText: e instanceof Error ? e.message : String(e) }
    }

    // 일시적 네트워크 오류만 한 번 더 시도한다. 영구 오류(IP·키·발신번호·수신번호)는 바로 실패.
    if (!result.ok && result.networkError) {
      summary.retried += 1
      const firstErr = sanitizeSmsError(result.errorText, to, secrets) || '네트워크 오류'
      logger.warn(`${label} 네트워크 오류 — ${Math.round(SMS_OUTBOX_RETRY_DELAY_MS / 1000)}초 뒤 한 번만 다시 시도: ${firstErr}`)
      await sleep(SMS_OUTBOX_RETRY_DELAY_MS)
      try {
        result = await sendSms(req, cfg)
      } catch (e) {
        result = { ok: false, networkError: true, errorText: e instanceof Error ? e.message : String(e) }
      }
    }

    if (result.ok && result.providerMessageId) {
      const finished = await finishSafe(item, 'sent', result.providerMessageId, null)
      summary.sent += 1
      summary.items.push({
        id: item.id,
        maskedPhone: masked,
        outcome: 'sent',
        providerMessageId: result.providerMessageId
      })
      logger.info(
        `${label} 솔라피 발송 완료 (접수ID ${result.providerMessageId.slice(0, 24)}${finished ? '' : ' · 상태 저장 실패'})`
      )
      continue
    }

    const raw = String(result.errorText ?? '')
    const clean = sanitizeSmsError(raw, to, secrets) || '문자를 보내지 못했어요.'
    const ipBlocked = isSolapiIpError(result.httpStatus, raw)
    const errorMessage = (
      ipBlocked
        ? `[IP 차단] 솔라피가 이 PC 발신 IP 를 허용하지 않았어요 — 솔라피 콘솔 발신 IP 화이트리스트를 확인해 주세요. (${clean})`
        : clean
    ).slice(0, SMS_OUTBOX_ERROR_MAX)
    logger.error(`${label} 솔라피 발송 실패${ipBlocked ? ' (IP 차단)' : ''}: ${errorMessage}`)
    await finishSafe(item, 'failed', null, errorMessage)
    summary.failed += 1
    summary.items.push({ id: item.id, maskedPhone: masked, outcome: 'failed' })
  }

  if (summary.claimed === 0 && !summary.error) {
    logger.debug('[문자 릴레이] 대기 중인 문자가 없습니다.')
  }
  return summary
}

/** 지금 대기열이 활성 상태(pending/sending)인지 — 테스트·디버그용. */
export function isActiveSmsOutboxStatus(status: unknown): boolean {
  return (SMS_OUTBOX_ACTIVE_STATUSES as readonly string[]).includes(String(status ?? '').trim())
}
