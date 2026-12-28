import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { checkHiraLinkUrl, type HiraLinkSmsKind } from '@shared/insurance/hiraLinkSms'
import { SMS_OUTBOX_TABLE } from '@shared/insurance/smsOutbox'

/**
 * 건강기록 조회 고객 링크 — 솔라피 자동 문자 발송(send-hira-link-sms 엣지 함수) 클라이언트.
 *
 * 설계사(로그인 · 활성 직원)가 고객 링크(url)와 받는 번호(toPhone)를 보내면 서버가 솔라피로
 * 문자(LMS)를 보낸다. 응답에는 번호 원문이 없고, 끝 4자리만 가린 maskedPhone 만 온다.
 * 잘못된 주소(다른 사이트·다른 링크 형식)는 서버로 보내기 전에 여기서 먼저 막는다.
 *
 * PC 워커 릴레이: 솔라피가 발신 IP 를 거절하면 엣지가 sms_outbox_queue 에 넣고
 * 202 { ok:true, queued:true, queueId, recipientMasked } 를 돌려준다. 화면은 1.5초마다
 * 그 행의 status 를 읽어(sent / failed / expired) 발송 완료를 확인한다(RLS: 본인 행만 SELECT 가능).
 */

export interface SendHiraLinkSmsResult {
  ok: boolean
  code?: string
  error?: string
  /** SOLAPI_NOT_CONFIGURED 일 때 빠진 시크릿 "이름"만 */
  missing?: string[]
  maskedPhone?: string
  messageId?: string
  kind?: HiraLinkSmsKind
  /** true = 보내졌을 수도 있는데 응답을 확인하지 못함 */
  uncertain?: boolean
  /** true = PC 워커 대기열에 들어감(아직 발송 완료 아님) — queueId 로 상태를 확인한다 */
  queued?: boolean
  queueId?: string
  /** 대기열 응답의 가린 번호 (010-****-5678) */
  recipientMasked?: string
}

async function staffBearer(): Promise<string | undefined> {
  const anon = getSupabaseAnonKey()
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as { auth?: { getSession: () => Promise<{ data?: { session?: { access_token?: string } } }> } } | null
    const { data } = (await client?.auth?.getSession()) ?? {}
    return data?.session?.access_token ?? anon
  } catch {
    return anon
  }
}

export async function sendHiraLinkSms(input: {
  toPhone: string
  url: string
  customerName?: string
  kind?: HiraLinkSmsKind
}): Promise<SendHiraLinkSmsResult> {
  // 오픈 릴레이 방지 — 우리 사이트의 고객 링크 형식만 서버로 보낸다.
  const urlCheck = checkHiraLinkUrl(input.url ?? '', { kind: input.kind })
  if (!urlCheck.ok) return { ok: false, code: urlCheck.code, error: urlCheck.error }

  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있어요.' }
  try {
    const token = (await staffBearer()) ?? anon
    const res = await fetch(`${base}/send-hira-link-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        toPhone: input.toPhone,
        url: input.url,
        customerName: input.customerName ?? '',
        kind: input.kind ?? urlCheck.kind
      })
    })
    if (res.status === 404) {
      return { ok: false, code: 'EDGE_NOT_DEPLOYED', error: '문자 발송 서버(엣지함수)가 아직 배포되지 않았어요.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return {
      ok: Boolean(data.ok),
      code: typeof data.code === 'string' ? data.code : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
      missing: Array.isArray(data.missing) ? data.missing.map((x) => String(x)) : undefined,
      maskedPhone: typeof data.maskedPhone === 'string' ? data.maskedPhone : undefined,
      messageId: typeof data.messageId === 'string' ? data.messageId : undefined,
      kind: data.kind === 'hyphen_auth' || data.kind === 'pdf_upload' ? data.kind : undefined,
      uncertain: data.uncertain === true,
      queued: data.queued === true,
      queueId: typeof data.queueId === 'string' ? data.queueId : undefined,
      recipientMasked: typeof data.recipientMasked === 'string' ? data.recipientMasked : undefined
    }
  } catch {
    return { ok: false, error: '서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.' }
  }
}

// ── PC 워커 대기열 상태 읽기 (RLS: 로그인한 직원은 자기 행만 SELECT) ───────────────

export interface SmsOutboxRowStatus {
  ok: boolean
  status?: string
  recipientMasked?: string
  errorMessage?: string
  completedAt?: string
  error?: string
}

/** 대기열 행 1건의 현재 상태를 읽는다 — 응답에는 가린 번호만 들어 있다. */
export async function getSmsOutboxRow(queueId: string): Promise<SmsOutboxRowStatus> {
  const id = String(queueId ?? '').trim()
  if (!id) return { ok: false, error: '대기열 번호가 없어요.' }
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as {
      from?: (table: string) => {
        select: (cols: string) => {
          eq: (col: string, val: string) => { maybeSingle: () => Promise<{ data?: Record<string, unknown> | null; error?: { message?: string } | null }> }
        }
      }
    } | null
    if (!client?.from) return { ok: false, error: '서버 연결 후 사용할 수 있어요.' }
    const { data, error } = await client
      .from(SMS_OUTBOX_TABLE)
      .select('id, status, recipient_masked, error_message, completed_at')
      .eq('id', id)
      .maybeSingle()
    if (error) return { ok: false, error: '문자 발송 상태를 확인하지 못했어요.' }
    if (!data) return { ok: false, error: '대기열에서 문자를 찾지 못했어요.' }
    return {
      ok: true,
      status: typeof data.status === 'string' ? data.status : undefined,
      recipientMasked: typeof data.recipient_masked === 'string' ? data.recipient_masked : undefined,
      errorMessage: typeof data.error_message === 'string' ? data.error_message : undefined,
      completedAt: typeof data.completed_at === 'string' ? data.completed_at : undefined
    }
  } catch {
    return { ok: false, error: '문자 발송 상태를 확인하지 못했어요.' }
  }
}
