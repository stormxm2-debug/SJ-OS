import {
  buildHiraLinkSmsMessage,
  maskPhone,
  normalizePhone,
  phoneProblem,
  smsHref,
  type HiraLinkSmsKind
} from '@shared/insurance/hiraLinkSms'
import { buildHyphenShareText } from '@shared/insurance/hyphenHealthLink'

/**
 * 건강기록 조회 — '번호만 넣고 1줄 발송'([⚡ 문자로 바로 보내기]) + [수동 모드] 대안 규칙(순수 함수 · 테스트 대상).
 *
 * 이름(①)을 비워 두어도 번호만으로 한 번에 보낸다:
 *   1) 하이픈 간편인증 링크 발급(hyphen-health-public invite) — customerName 이 빈 값이면 서버가 400 이라
 *      표시 이름 자리(health_record_requests.customer_name)에 '고객'을 넣는다.
 *   2) 솔라피 문자 발송(send-hira-link-sms) — 이름을 안 적었으면 문자 문구의 이름 자리를 비운다
 *      ('고객'을 그대로 넘기면 가운데 가리기로 '고○님'이 되므로 빈 문자열을 넘긴다).
 *
 * 실패하면 이유를 그대로 돌려주고, 수동 모드(카톡 복사 · 문자 앱 열기 · 0원 PDF 업로드 링크)를
 * 펼치도록 suggestManual 을 세운다. 링크가 이미 만들어졌으면 linkUrl·shareText 를 함께 돌려줘
 * 수동 모드가 같은 링크를 다시 만들지 않고 재사용한다(요청 행·문자 링크 중복 방지).
 */

/** ① 고객 이름이 비었을 때 링크 행에 남기는 표시 이름 — 서버 invite 검증(빈 이름 400)을 통과한다. */
export const QUICK_SEND_PLACEHOLDER_NAME = '고객'

/** 링크 행(health_record_requests.customer_name)에 저장할 이름 — 비면 '고객'. */
export function quickLinkName(customerName: string): string {
  return String(customerName ?? '').trim() || QUICK_SEND_PLACEHOLDER_NAME
}

/** 문자 문구·안내 문구에 넣을 이름 — 비어 있으면 이름 자리를 비운다. */
export function quickSmsName(customerName: string): string {
  return String(customerName ?? '').trim()
}

export interface QuickSendDeps {
  createLink: (input: {
    customerId?: string
    customerName: string
    appOrigin: string
  }) => Promise<{ ok: boolean; url?: string; error?: string }>
  sendSms: (input: {
    toPhone: string
    url: string
    customerName: string
    kind: HiraLinkSmsKind
  }) => Promise<{
    ok: boolean
    code?: string
    error?: string
    missing?: string[]
    maskedPhone?: string
    /** PC 워커 대기열에 들어감(아직 발송 완료 아님) */
    queued?: boolean
    queueId?: string
    recipientMasked?: string
  }>
}

export interface QuickSendInput {
  /** 입력 칸의 번호(하이픈·공백 포함 가능) */
  phone: string
  /** ①에서 고르거나 입력한 고객 이름 — 비어도 된다 */
  customerName: string
  customerId?: string
  appOrigin: string
  brandName: string
}

export interface QuickSendOutcome {
  ok: boolean
  /** true = PC 워커 대기열에 들어가 발송 중 — 화면은 queueId 로 상태를 확인(폴링)한 뒤 완료/ 오류로 넘긴다. */
  queued?: boolean
  queueId?: string
  /** 화면 표시용 — 끝 4자리만 (010-****-5678). 번호 원문은 화면·로그에 남기지 않는다. */
  maskedPhone: string
  /** 링크가 만들어졌으면 수동 모드에서 같은 링크를 재사용한다 */
  linkUrl?: string
  /** 카톡에 붙여넣을 안내 문구(링크 포함) */
  shareText?: string
  error?: string
  code?: string
  /** SOLAPI_NOT_CONFIGURED 일 때 빠진 시크릿 "이름"만 */
  missing?: string[]
  /** 수동 모드(카톡 복사 · 문자 앱 · 0원 PDF)를 펼쳐 보여 줄지 */
  suggestManual: boolean
}

/** [⚡ 문자로 바로 보내기] 한 번 — 링크 발급 + 솔라피 문자 발송을 한 번에. */
export async function quickSendHyphenLink(deps: QuickSendDeps, input: QuickSendInput): Promise<QuickSendOutcome> {
  const toPhone = normalizePhone(input.phone)
  const phoneErr = phoneProblem(input.phone)
  if (phoneErr) {
    return { ok: false, maskedPhone: '', code: 'PHONE_INVALID', error: phoneErr, suggestManual: false }
  }
  const masked = maskPhone(toPhone)
  const smsName = quickSmsName(input.customerName)

  let link: { ok: boolean; url?: string; error?: string }
  try {
    link = await deps.createLink({
      customerId: input.customerId || undefined,
      customerName: quickLinkName(input.customerName),
      appOrigin: input.appOrigin
    })
  } catch {
    link = { ok: false, error: '링크를 만들지 못했어요. 아래 수동 모드에서 다시 시도해 주세요.' }
  }
  if (!link.ok || !link.url) {
    return {
      ok: false,
      maskedPhone: masked,
      code: 'LINK_FAILED',
      error: link.error ?? '링크를 만들지 못했어요. 아래 수동 모드에서 다시 시도해 주세요.',
      suggestManual: true
    }
  }
  const shareText = buildHyphenShareText({ customerName: smsName, brandName: input.brandName, url: link.url })

  let sms: {
    ok: boolean
    code?: string
    error?: string
    missing?: string[]
    maskedPhone?: string
    queued?: boolean
    queueId?: string
    recipientMasked?: string
  }
  try {
    sms = await deps.sendSms({ toPhone, url: link.url, customerName: smsName, kind: 'hyphen_auth' })
  } catch {
    sms = { ok: false, error: '문자를 보내지 못했어요. 아래 수동 모드에서 보내 주세요.' }
  }
  if (!sms.ok) {
    return {
      ok: false,
      maskedPhone: masked,
      linkUrl: link.url,
      shareText,
      code: sms.code ?? 'SMS_FAILED',
      error: sms.error ?? '문자를 보내지 못했어요. 아래 수동 모드에서 보내 주세요.',
      missing: sms.missing,
      suggestManual: true
    }
  }
  // 발신 IP 거절로 PC 워커 대기열에 들어간 경우 — 아직 '발송 완료'가 아니다.
  // 화면이 queueId 로 1.5초마다 상태를 확인(최대 18초)한 뒤 완료/오류로 넘긴다.
  if (sms.queued && sms.queueId) {
    return {
      ok: true,
      queued: true,
      queueId: sms.queueId,
      maskedPhone: sms.recipientMasked ?? sms.maskedPhone ?? masked,
      linkUrl: link.url,
      shareText,
      suggestManual: false
    }
  }
  return {
    ok: true,
    maskedPhone: sms.maskedPhone ?? masked,
    linkUrl: link.url,
    shareText,
    suggestManual: false
  }
}

/**
 * 수동 모드 [문자 앱으로 열기 (sms:)] 주소 — 화면에 입력된 번호 + 같은 링크의 문자 문구를 미리 채운다.
 * (서버가 실제로 보내는 문구와 같은 함수 — buildHiraLinkSmsMessage)
 */
export function quickSmsHref(input: { phone: string; url: string; customerName: string; brandName: string }): string {
  const text = buildHiraLinkSmsMessage({
    kind: 'hyphen_auth',
    url: input.url,
    customerName: quickSmsName(input.customerName),
    brandName: input.brandName
  }).text
  return smsHref(input.phone, text)
}
