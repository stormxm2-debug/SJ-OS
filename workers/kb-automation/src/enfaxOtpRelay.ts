import type { Logger } from './logger'
import { isEnfaxOtpCode } from '../../../src/shared/insurance/enfaxOtpRelay'

/**
 * 엔팩스 보안로그인(휴대폰 인증번호) 자동 입력 — 릴레이 OTP 를 열린 크롬 창에 넣는다.
 *
 *  - 흐름: 폰(MacroDroid) → ingest-enfax-otp 엣지 함수 → enfax_otp_inbox(3분) →
 *    PC 워커가 2초마다 claim_latest_enfax_otp 로 **1회만** 꺼내 인증번호 칸에 입력.
 *  - 인증번호는 한 번 꺼내면 DB 에서 사라진다. 그래서 **입력칸을 먼저 찾고, 있을 때만 꺼낸다** —
 *    화면이 아직 인증번호 단계가 아닐 때 꺼내 버리면 코드를 버리게 되기 때문이다.
 *  - 폰의 SJ OTP 앱이 보내는 문자(otp_codes)도 같은 방식으로 쓴다. 이때는 워커가 [인증번호 받기]까지 누른다.
 *  - 어느 단계에서 실패해도 예전과 똑같이 사람이 열린 창에서 직접 입력할 수 있다(자동 입력은 덤).
 *  - 인증번호·토큰은 로그에 남기지 않는다. 인증번호는 받는 즉시 Logger 에 비밀값으로 등록해
 *    다른 로그 줄에 섞여도 [엔팩스 인증번호] 로 가려지게 한다.
 */

/** 인증번호 입력칸 후보 — 엔팩스는 화면 개편이 잦아 여러 후보를 차례로 본다(첫 번째 보이는 칸). */
export const ENFAX_OTP_INPUT_SELECTORS = [
  '#smsAuthNo',
  '#authNo',
  '#otpNo',
  '#certNo',
  '#securityNo',
  'input[name="smsAuthNo"]',
  'input[name="authNo"]',
  'input[name="otpNo"]',
  'input[id*="authNo"]',
  'input[id*="AuthNo"]',
  'input[placeholder*="인증번호"]',
  'input[placeholder*="인증 번호"]'
] as const

/** 확인 버튼 후보 — id 로 확실한 것만 누른다(글자로 찾으면 다른 [확인]을 눌러 엉뚱한 제출을 할 수 있다). */
export const ENFAX_OTP_CONFIRM_SELECTORS = [
  '#btnAuthConfirm',
  '#btnOtpConfirm',
  '#btnSmsAuth',
  '#btnCertConfirm',
  '#btnLoginConfirm',
  '#btnConfirm'
] as const

/** 로그에 쓸 짧은 이름 — 셀렉터 원문 대신 순번만. */
function selectorLabel(selectors: readonly string[], index: number): string {
  return `${index + 1}번 후보`
}

type AnyLocator = {
  count(): Promise<number>
  isVisible(): Promise<boolean>
  fill(value: string): Promise<void>
  press(key: string): Promise<void>
  click(): Promise<void>
  innerText?(): Promise<string>
  first(): AnyLocator
  /** 입력칸의 지금 값 — 있으면 사람이 이미 넣었거나 앞서 넣은 코드가 남아 있다. */
  inputValue?(): Promise<string>
}

/** Playwright Page 중 이 모듈이 쓰는 부분만. */
export interface EnfaxOtpPage {
  locator(selector: string): AnyLocator
  url?(): string
  evaluate?(script: string): Promise<unknown>
}

/** 워커가 쓰는 인증번호 꺼내기 입구 — 실제 구현은 sjClient.claimLatestEnfaxOtp, 테스트는 가짜 함수. */
export interface EnfaxOtpRelay {
  /** 확인 간격(밀리초) — 기본 2000 */
  pollMs?: number
  /**
   * 지금까지 온 엔팩스 문자는 쓰지 않도록 표시한다. true 면 이 뒤에 새로 온 문자만 claim 으로 나오므로
   * 워커가 [인증번호 받기]를 눌러도 된다. 없거나 false 면 누르지 않는다(사람이 누른다).
   */
  prepare?(): Promise<boolean>
  claim(): Promise<EnfaxOtpClaim>
}

export interface EnfaxOtpClaim {
  ok: boolean
  code: string | null
  createdAt: string | null
  /** SQL(20261228_enfax_otp_relay.sql) 미적용 등으로 아예 쓸 수 없음 — 한 번만 경고하고 수동 대기로 돌아간다. */
  unavailable?: boolean
  error?: string
}

export type EnfaxOtpRelayOutcome =
  /** 아직 입력칸이 없거나(프롬프트 전) 온 인증번호가 없다 — 다음 차례에 다시 본다 */
  | { kind: 'idle' }
  /** 입력칸에 넣었다. submitted=true 면 확인까지 눌렀다 */
  | { kind: 'filled'; submitted: boolean }
  /** 꺼낸 인증번호가 형식에 맞지 않거나 입력에 실패 — 사람이 직접 입력해야 한다 */
  | { kind: 'failed'; detail: string }
  /** 릴레이 자체를 쓸 수 없다(함수 없음 등) — 이번 로그인에서는 더 시도하지 않는다 */
  | { kind: 'unavailable'; detail: string }

async function firstVisible(page: EnfaxOtpPage, selectors: readonly string[]): Promise<{ field: AnyLocator; index: number } | null> {
  for (let i = 0; i < selectors.length; i += 1) {
    const field = page.locator(selectors[i]).first()
    const count = await field.count().catch(() => 0)
    if (count < 1) continue
    const visible = await field.isVisible().catch(() => false)
    if (!visible) continue
    return { field, index: i }
  }
  return null
}

/** 입력칸에 이미 값이 있는지 — 있으면 새 코드를 꺼내지 않는다(사람이 입력한 값을 덮어쓰지 않게). */
async function hasValue(field: AnyLocator): Promise<boolean> {
  if (typeof field.inputValue !== 'function') return false
  const value = await field.inputValue().catch(() => '')
  return String(value ?? '').trim().length > 0
}

/** 2차 인증(휴대폰 인증번호) 화면 주소 — /common/secure/login */
export const ENFAX_SECURE_LOGIN_PATH = '/common/secure'

export function isEnfaxSecureLoginUrl(url: unknown): boolean {
  try {
    return new URL(String(url ?? '')).pathname.startsWith(ENFAX_SECURE_LOGIN_PATH)
  } catch {
    return false
  }
}

/**
 * 후보 이름으로 못 찾았을 때 — 2차 인증 화면에서 글자를 넣을 수 있는 칸이 하나뿐이면 그 칸을 쓴다.
 * 칸이 여러 개면 어느 칸인지 알 수 없으므로 쓰지 않는다.
 */
const AUTH_FIELD_SELECTOR = ['text', 'tel', 'number', 'password']
  .map((t) => `input[type="${t}"]`)
  .concat('input:not([type])')
  .map((s) => `${s}:visible:not([readonly]):not([disabled])`)
  .join(', ')

async function onlyAuthField(page: EnfaxOtpPage): Promise<{ field: AnyLocator; index: number } | null> {
  if (!isEnfaxSecureLoginUrl(page.url?.())) return null
  const fields = page.locator(AUTH_FIELD_SELECTOR)
  if ((await fields.count().catch(() => 0)) !== 1) return null
  return { field: fields.first(), index: -1 }
}

/** 이름을 모를 때 — 2차 인증 화면에서 글자가 정확히 확인·인증인 단추가 하나뿐이면 그 단추를 쓴다. */
const AUTH_CONFIRM_SELECTOR = ['확인', '인증', '인증하기', '인증확인', '인증 확인', '인증번호 확인']
  .flatMap((t) => [`button:visible:text-is("${t}")`, `a:visible:text-is("${t}")`, `input[type="button"][value="${t}"]:visible`])
  .join(', ')

async function onlyConfirmButton(page: EnfaxOtpPage): Promise<{ field: AnyLocator; index: number } | null> {
  if (!isEnfaxSecureLoginUrl(page.url?.())) return null
  const buttons = page.locator(AUTH_CONFIRM_SELECTOR)
  if ((await buttons.count().catch(() => 0)) !== 1) return null
  return { field: buttons.first(), index: -1 }
}

/** 인증번호를 넣을 칸이 지금 보이는지 */
export async function hasEnfaxOtpField(page: EnfaxOtpPage): Promise<boolean> {
  return ((await firstVisible(page, ENFAX_OTP_INPUT_SELECTORS)) ?? (await onlyAuthField(page))) !== null
}

/** 틀렸다고 나온 번호를 지운다 — 칸에 값이 남아 있으면 새 번호를 넣지 않기 때문이다. */
export async function clearEnfaxOtpField(page: EnfaxOtpPage): Promise<void> {
  const target = (await firstVisible(page, ENFAX_OTP_INPUT_SELECTORS)) ?? (await onlyAuthField(page))
  await target?.field.fill('').catch(() => undefined)
}

/** [인증번호 받기] — 보안로그인 화면에 보이는 글자 그대로(2026-12-29 화면 확인) */
export const ENFAX_OTP_REQUEST_SELECTOR = ['인증번호 받기', '인증번호받기']
  .flatMap((t) => [`button:visible:has-text("${t}")`, `a:visible:has-text("${t}")`, `input[type="button"][value="${t}"]:visible`])
  .join(', ')

/** 엔팩스 알림창(jquery-confirm) — 문구와 [확인] 단추 */
export const ENFAX_ALERT_TEXT_SELECTOR = '.jconfirm .jconfirm-content:visible'
export const ENFAX_ALERT_OK_SELECTOR = '.jconfirm .jconfirm-buttons button:visible'

/** 엔팩스는 인증번호를 1분에 한 번만 보내 준다 — 넉넉히 기다렸다가 다시 누른다. */
export const ENFAX_OTP_REQUEST_GAP_MS = 75_000
/** 한 번 로그인하는 동안 [인증번호 받기]를 누르는 최대 횟수 */
export const ENFAX_OTP_MAX_REQUESTS = 3

/** 알림창을 닫는다. 보냈다는 안내·잠시 뒤 다시 하라는 안내만 닫고, 모르는 문구는 사람이 보게 그대로 둔다. */
export async function closeEnfaxOtpAlert(page: EnfaxOtpPage): Promise<'none' | 'sent' | 'wait' | 'wrong' | 'unknown'> {
  const box = page.locator(ENFAX_ALERT_TEXT_SELECTOR).first()
  if ((await box.count().catch(() => 0)) < 1) return 'none'
  const text = String((await box.innerText?.().catch(() => '')) ?? '').replace(/\s+/g, ' ')
  const kind = /발송\s*(되었|했|하였|완료)/.test(text)
    ? 'sent'
    : /1\s*분|잠시\s*(후|뒤)/.test(text)
      ? 'wait'
      : /인증\s*번호.*(일치|틀|잘못|확인|올바)|제한\s*시간|만료/.test(text)
        ? 'wrong'
        : 'unknown'
  if (kind === 'unknown') return kind
  const buttons = page.locator(ENFAX_ALERT_OK_SELECTOR)
  // 단추가 하나인 알림창만 닫는다 — 둘 이상이면 무엇을 고를지 사람이 정한다.
  if ((await buttons.count().catch(() => 0)) !== 1) return 'unknown'
  await buttons.first().click().catch(() => undefined)
  return kind
}

/** [인증번호 받기]를 누른다. 단추가 하나로 정해지지 않으면 누르지 않는다. */
export async function requestEnfaxOtp(page: EnfaxOtpPage): Promise<boolean> {
  if (!isEnfaxSecureLoginUrl(page.url?.())) return false
  const button = page.locator(ENFAX_OTP_REQUEST_SELECTOR)
  if ((await button.count().catch(() => 0)) !== 1) return false
  return button
    .first()
    .click()
    .then(() => true)
    .catch(() => false)
}

/** 인증 화면의 칸·단추 이름만 짧게 — 값·번호는 넣지 않는다. 자동 입력이 안 될 때 고칠 곳을 알기 위한 것. */
export async function describeEnfaxAuthScreen(page: EnfaxOtpPage): Promise<string> {
  const script = `(() => {
    const seen = (e) => e.getClientRects().length > 0
    const name = (e) => (e.id ? '#' + e.id : e.name ? '[name=' + e.name + ']' : e.tagName.toLowerCase())
    const list = (sel, f) => [...document.querySelectorAll(sel)].filter(seen).slice(0, 12).map(f).join(', ')
    return '칸: ' + (list('input:not([type=hidden]), select', (e) => name(e) + ':' + (e.type || '')) || '없음') +
      ' / 단추: ' + (list('button, input[type=button], input[type=submit], a[id]', (e) => name(e) + '(' + (e.innerText || e.value || '').trim().slice(0, 14) + ')') || '없음')
  })()`
  const text = await page.evaluate?.(script).catch(() => '')
  return String(text ?? '')
    .replace(/[\d*][\d*-]{3,}/g, '***')
    .slice(0, 400)
}

/** 한 번 로그인하는 동안 자동 입력을 시도하는 최대 횟수 — 오작동·반복 문자로 코드를 다 써 버리지 않게. */
export const ENFAX_OTP_MAX_ATTEMPTS = 5

/**
 * 인증번호를 화면에 넣는다 — 입력칸을 찾지 못하면 아무것도 꺼내지 않는다(코드 낭비 방지).
 * 실패해도 예외를 던지지 않고 결과로 알려 준다(로그인 대기는 계속된다).
 */
export async function tryRelayedEnfaxOtp(args: {
  page: EnfaxOtpPage
  relay: EnfaxOtpRelay
  logger: Logger
}): Promise<EnfaxOtpRelayOutcome> {
  const { page, relay, logger } = args

  const target = (await firstVisible(page, ENFAX_OTP_INPUT_SELECTORS)) ?? (await onlyAuthField(page))
  if (!target) return { kind: 'idle' }
  // 칸에 이미 값이 있으면(사람이 입력했거나 앞서 넣은 코드) 새 코드를 꺼내지 않는다.
  if (await hasValue(target.field)) return { kind: 'idle' }

  let claim: EnfaxOtpClaim
  try {
    claim = await relay.claim()
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    return { kind: 'unavailable', detail }
  }
  if (claim.unavailable) return { kind: 'unavailable', detail: claim.error ?? 'OTP 릴레이를 쓸 수 없습니다.' }
  if (!claim.ok) return { kind: 'idle' }
  const code = String(claim.code ?? '').trim()
  if (!code) return { kind: 'idle' }
  if (!isEnfaxOtpCode(code)) {
    // 값은 남기지 않는다 — 형식이 맞지 않는다는 사실만.
    logger.warn('[엔팩스] 문자로 온 인증번호 형식이 맞지 않아 입력하지 않았습니다 — 열린 창에서 직접 입력해 주세요.')
    return { kind: 'failed', detail: '인증번호 형식 오류' }
  }

  // 지금부터 이 값은 어떤 로그에도 평문으로 나가지 않는다.
  logger.secret(code, '[엔팩스 인증번호]')

  try {
    await target.field.fill(code)
  } catch {
    return { kind: 'failed', detail: '인증번호 입력칸에 값을 넣지 못했습니다.' }
  }
  logger.info(
    `[엔팩스] 문자로 받은 인증번호를 보안로그인 화면(${target.index < 0 ? '하나뿐인 입력칸' : selectorLabel(ENFAX_OTP_INPUT_SELECTORS, target.index)})에 입력했습니다(값은 로그에 남기지 않음).`
  )

  const confirm = (await firstVisible(page, ENFAX_OTP_CONFIRM_SELECTORS)) ?? (await onlyConfirmButton(page))
  if (confirm) {
    try {
      await confirm.field.click()
      logger.info('[엔팩스] 인증번호 확인 버튼을 눌렀습니다.')
      return { kind: 'filled', submitted: true }
    } catch {
      /* 아래 Enter 시도로 넘어간다 */
    }
  }
  try {
    await target.field.press('Enter')
    logger.info('[엔팩스] 인증번호 확인 버튼을 찾지 못해 Enter 로 제출했습니다.')
    return { kind: 'filled', submitted: true }
  } catch {
    logger.warn(
      '[엔팩스] 인증번호는 입력했지만 제출하지 못했습니다 — 열린 엔팩스 창에서 [확인]을 눌러 주세요. (인증번호는 이미 입력칸에 들어 있습니다)'
    )
    return { kind: 'filled', submitted: false }
  }
}

/** 폰의 SJ OTP 앱이 보낸 엔팩스 문자(otp_codes) 중 가장 새것 */
export interface EnfaxOtpSms {
  code: string
  createdAt: string
}

/**
 * SJ OTP 앱 문자로 만든 인증번호 입구. prepare 때 이미 와 있던 문자는 쓰지 않고, 그 뒤에 온 것만 한 번씩 돌려준다.
 * 시각은 서버가 적은 문자 시각끼리만 비교한다 — PC 시계가 틀려도 지난 번호를 쓰지 않는다.
 * 문자가 없으면 예전 경로(claimInbox · MacroDroid)도 본다.
 */
export function createEnfaxSmsRelay(args: {
  pollMs?: number
  latestSms(): Promise<EnfaxOtpSms | null>
  claimInbox(): Promise<EnfaxOtpClaim>
}): EnfaxOtpRelay {
  let lastMs: number | null = null
  return {
    pollMs: args.pollMs,
    async prepare() {
      try {
        const sms = await args.latestSms()
        lastMs = sms ? Date.parse(sms.createdAt) : 0
        if (!Number.isFinite(lastMs)) lastMs = null
      } catch {
        lastMs = null
      }
      return lastMs !== null
    },
    async claim() {
      if (lastMs === null) return args.claimInbox()
      const sms = await args.latestSms().catch(() => null)
      const at = sms ? Date.parse(sms.createdAt) : NaN
      if (sms && Number.isFinite(at) && at > lastMs) {
        lastMs = at
        return { ok: true, code: sms.code, createdAt: sms.createdAt }
      }
      const inbox = await args.claimInbox()
      // 예전 경로가 준비되지 않았어도 앱 문자는 계속 기다린다.
      return inbox.unavailable ? { ok: true, code: null, createdAt: null } : inbox
    }
  }
}
