import type { Logger } from './logger'
import { isEnfaxOtpCode } from '../../../src/shared/insurance/enfaxOtpRelay'

/**
 * 엔팩스 보안로그인(휴대폰 인증번호) 자동 입력 — 릴레이 OTP 를 열린 크롬 창에 넣는다.
 *
 *  - 흐름: 폰(MacroDroid) → ingest-enfax-otp 엣지 함수 → enfax_otp_inbox(3분) →
 *    PC 워커가 2초마다 claim_latest_enfax_otp 로 **1회만** 꺼내 인증번호 칸에 입력.
 *  - 인증번호는 한 번 꺼내면 DB 에서 사라진다. 그래서 **입력칸을 먼저 찾고, 있을 때만 꺼낸다** —
 *    화면이 아직 인증번호 단계가 아닐 때 꺼내 버리면 코드를 버리게 되기 때문이다.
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
  first(): AnyLocator
  /** 입력칸의 지금 값 — 있으면 사람이 이미 넣었거나 앞서 넣은 코드가 남아 있다. */
  inputValue?(): Promise<string>
}

/** Playwright Page 중 이 모듈이 쓰는 부분만. */
export interface EnfaxOtpPage {
  locator(selector: string): AnyLocator
}

/** 워커가 쓰는 인증번호 꺼내기 입구 — 실제 구현은 sjClient.claimLatestEnfaxOtp, 테스트는 가짜 함수. */
export interface EnfaxOtpRelay {
  /** 확인 간격(밀리초) — 기본 2000 */
  pollMs?: number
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

  const target = await firstVisible(page, ENFAX_OTP_INPUT_SELECTORS)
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
    `[엔팩스] 문자로 받은 인증번호를 보안로그인 화면(${selectorLabel(ENFAX_OTP_INPUT_SELECTORS, target.index)})에 입력했습니다(값은 로그에 남기지 않음).`
  )

  const confirm = await firstVisible(page, ENFAX_OTP_CONFIRM_SELECTORS)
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
