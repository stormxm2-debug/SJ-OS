import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright'
import { DEFAULT_ENFAX_SENDER_NUMBER, type EnfaxConfig } from './config'
import { maskSensitive, type Logger } from './logger'
import {
  clearEnfaxOtpField,
  closeEnfaxOtpAlert,
  describeEnfaxAuthScreen,
  ENFAX_OTP_INPUT_SELECTORS,
  ENFAX_OTP_MAX_ATTEMPTS,
  ENFAX_OTP_MAX_REQUESTS,
  ENFAX_OTP_REQUEST_GAP_MS,
  hasEnfaxOtpField,
  isEnfaxSecureLoginUrl,
  requestEnfaxOtp,
  tryRelayedEnfaxOtp,
  type EnfaxOtpRelay
} from './enfaxOtpRelay'
import { createScreenAgent, privateWordsFromFileName, type ScreenHelper, type ScreenPlan } from './screenAgent'
import { ENFAX_OTP_RELAY_OFF_NOTICE, ENFAX_OTP_RELAY_ON_NOTICE } from '../../../src/shared/insurance/enfaxOtpRelay'

/**
 * 엔팩스(EnFax) 웹 발송 — Playwright 로 www.enfax.com 화면을 사람 대신 채운다.
 *
 *  - ActiveX 없음(일반 HTML) → PC의 크롬(Playwright)으로 로그인 → 팩스 보내기 화면을 채운다.
 *  - 전용 영구 크롬 프로필(.chrome-profile-enfax)로 세션을 유지한다. 로그인 화면이면
 *    ENFAX_LOGIN_ID / ENFAX_LOGIN_PASSWORD 로 로그인한다.
 *  - 보안로그인(휴대폰 인증번호) — 기본은 콘솔 안내 후 사람이 열린 크롬 창에서 직접 입력할 때까지
 *    기다린다. **OTP 릴레이**(otpRelay, 기본 ON)가 있으면 폰 문자로 온 엔팩스 인증번호를 열린 창에
 *    자동 입력하고, 오지 않거나 실패하면 예전처럼 사람이 직접 입력할 때까지 그대로 기다린다
 *    (사람이 직접 입력할 수 있는 동작은 100% 그대로 — 자동 입력은 덤이다).
 *  - confirmBeforeSend=true(기본)이면 #faxSend 를 자동으로 누르지 않는다 — 사람이
 *    화면에서 확인한 뒤 직접 [팩스발송]을 누를 때까지 기다리고 완료 여부만 지켜본다.
 *    confirmBeforeSend=false 일 때만 #faxSend 를 클릭한다.
 *  - 발송 완료는 [팩스발송]을 실제로 누른 뒤의 신호로만 판단한다. 확인하지 못하면 '발송 완료'로
 *    처리하지 않는다 — 완료로 처리하면 저장된 고객 서명이 지워지기 때문이다.
 *  - 정해진 순서로 풀리지 않는 화면(모르는 안내창, 로그인에서 멈춤)은 AI 화면 도우미(screenHelper)에게 묻는다.
 *    [팩스발송]과 [로그인]은 AI 가 누르지 않으며, 발송을 누른 뒤에는 AI 를 부르지 않는다.
 *  - 비밀번호·OTP·고객 개인정보는 로그에 절대 남기지 않는다. 실패 시 스크린샷은 logs/ 에 저장.
 */

export const ENFAX_ORIGIN = 'https://www.enfax.com'
export const ENFAX_LOGIN_PATH = '/common/login'
export const ENFAX_SEND_PATH = '/fax/view/send'

const ENFAX_DEFAULT_SENDER_NUMBER = DEFAULT_ENFAX_SENDER_NUMBER

/** 엔팩스 문서 제목 제한 — 30자 이내. */
export function clipEnfaxTitle(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30)
}

/** 숫자만 남긴다 (팩스번호·발신번호 비교용). */
export function digitsOnly(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '')
}

/** 수신 팩스번호 표시용 — 숫자만 남기고 보기 좋게 하이픈 없이 그대로 보관. */
export function normalizeFaxNumber(raw: unknown): string {
  return digitsOnly(raw)
}

export function isEnfaxLoginUrl(url: string): boolean {
  return String(url ?? '').includes(ENFAX_LOGIN_PATH)
}

export function isEnfaxSendUrl(url: string): boolean {
  return String(url ?? '').includes(ENFAX_SEND_PATH)
}

/** 팩스 보내기 화면 '바로 그 주소'인지 — /fax/view/sendResult 같은 결과 화면과 구분한다. */
function isExactSendPage(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/+$/, '') === ENFAX_SEND_PATH
  } catch {
    return false
  }
}

/** [팩스발송]을 누른 뒤 이 시간 안에 화면이 넘어가야 발송 때문에 넘어간 것으로 본다. */
const ENFAX_MOVE_AFTER_CLICK_MS = 60000

/** 보냈을 수 있는 상태에서 이만큼 아무 움직임이 없으면 창을 닫고 '발송 확인 필요'로 끝낸다 */
const ENFAX_AFTER_SEND_IDLE_MS = 60000
/** 기다리는 동안 앱에서 발송 결과를 정했는지 보는 간격 */
const ENFAX_SETTLED_POLL_MS = 10000
/** 엔팩스 창에서 누른 버튼·바뀐 화면을 로그에 남기는 최대 줄 수 */
const ENFAX_TRACE_MAX = 40

/**
 * 발송 화면 맨 아래 [팩스발송] 단추. #btnSendFax([팩스보내기])는 '내문서함'에 숨어 있는 다른 단추다.
 * (2026-12-29: 그 단추를 누르려다 멈춰 팩스를 못 보내던 문제)
 */
const ENFAX_SEND_BUTTON = '#faxSend'
/** 발송이 끝나면 나오는 화면 — "신청하신 팩스가 발송완료/예약 되었습니다." 평소에는 숨어 있다. */
const ENFAX_SEND_DONE = '.faxSendComplete:visible'
/** 실제로 발송을 신청하는 주소 — 확인창에서 [확인]을 눌러야 부른다. */
const ENFAX_SEND_REQUEST_PATH = '/fax/send/request'

/** 보내는 데 문제가 없다는 안내인지 — 받는 사람 추가, 문서 변환(실패 0건). 이런 안내창만 워커가 닫는다. */
export function isEnfaxInfoMessage(text: unknown): boolean {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (/^변환결과/.test(s)) return /성공\s*:\s*[1-9]\d*\s*건/.test(s) && /실패\s*:\s*0\s*건/.test(s)
  return /추가\s*되었습니다\.?$/.test(s)
}

/** 로그인 화면이 이만큼 그대로면 막힌 것으로 보고 AI 에게 묻는다 */
const ENFAX_STUCK_MS = 10_000
/** 인증번호 문자를 기다리는 동안은 이만큼 더 두고 본다 */
const ENFAX_SMS_WAIT_MS = 90_000
/** AI 가 누른 직후 뜬 확인창(confirm)은 이 시간 동안 자동으로 승낙하지 않는다 */
const ENFAX_AI_CONFIRM_GUARD_MS = 5_000

/** 발송 준비 중 AI 가 닫으면 안 되는 안내창 — 실패 안내와 발송 확인창 */
function isEnfaxPersonOnlyBox(text: string): boolean {
  const s = text.replace(/\s+/g, ' ').trim()
  return isEnfaxSendQuestion(s) || isEnfaxFailureMessage(s) || (/변환결과/.test(s) && !isEnfaxInfoMessage(s))
}

/** 안내 문구를 메모·로그에 남길 때 전화번호 같은 긴 숫자는 가린다. */
function hideNumbers(text: string): string {
  return text.replace(/\d[\d-]{6,}/g, '***').slice(0, 100)
}

/** [팩스발송] 뒤에 뜨는 "… 발송 하시겠습니까?" 확인창인지. 부족·실패 같은 말이 섞여 있으면 아니다. */
export function isEnfaxSendQuestion(text: unknown): boolean {
  const s = String(text ?? '').replace(/\s+/g, ' ')
  return /발송\s*하시겠습니까/.test(s) && !/부족|실패|오류|초과|충전|취소/.test(s)
}

/**
 * 엔팩스 창에서 무엇을 눌렀는지만 워커에 알린다(누른 내용·입력값은 보내지 않는다).
 * 글자는 아래 목록에 있는 버튼 이름일 때만 보낸다 — 고객 이름·번호가 로그에 섞이지 않게.
 * send = [팩스발송] · confirm = 이어서 뜨는 확인 버튼 · other = 그 밖의 모든 클릭
 */
const ENFAX_CLICK_WATCHER = `window.removeEventListener('click', window.__sjFaxWatch, true)
window.__sjFaxWatch = (e) => {
  const t = e.target && e.target.closest ? e.target : null
  if (!t || typeof window.__sjFaxClick !== 'function') return
  const b = t.closest('button,a,input,[role=button]') || t
  const label = String(b.value || b.textContent || '').replace(/\\s+/g, '')
  const kind = t.closest('${ENFAX_SEND_BUTTON}') ? 'send'
    : /^(확인|예|네|발송|발송하기|보내기|팩스보내기|팩스발송|전송)$/.test(label) ? 'confirm' : 'other'
  const name = /^(확인|예|네|아니오|취소|닫기|발송|발송하기|보내기|팩스발송|전송|미리보기|발송결과|결과보기|보낸팩스|로그인|로그아웃)$/.test(label) ? label : ''
  window.__sjFaxClick({ kind, name, id: /^[\\w-]{1,40}$/.test(b.id || '') ? b.id : '' })
}
window.addEventListener('click', window.__sjFaxWatch, true)`

const ENFAX_FAILURE_RE = /다시\s*시도|입력해\s*(주세요|주십시오)|첨부해\s*(주세요|주십시오)|초과|실패|오류|잘못|맞지\s*않|부족|선택해|일치하지|확인해\s*(주세요|주십시오)|계정\s*정보|잠겼/

// "발송이 완료되었습니다"처럼 **이미 끝난 일**만 완료로 본다.
// "발송 완료 시 문자 알림"·"발송하시겠습니까?"·"발송이 완료된 문서는…" 같은 안내 문구는 완료가 아니다.
const ENFAX_DONE_RE =
  /(발송|전송|접수|신청)\s*(신청|요청)?\s*(이|가|을|를)?\s*(정상적으로|성공적으로|정상)?\s*((완료|접수|등록)\s*(되었|됐|됨|하였|했)|완료\s*(입니다)?\s*$|되었|됐|하였|했)/
const ENFAX_NOT_DONE_RE = /실패|오류|초과|부족|잘못|않|못|습니까|까요/
const ENFAX_PAST_TENSE_RE = /(되었|됐|하였|했)습니다/

function enfaxDoneSentences(text: unknown): string[] {
  return String(text ?? '')
    .split(/[.!?\r\n]+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => ENFAX_DONE_RE.test(l) && !ENFAX_NOT_DONE_RE.test(l))
}

/** 발송 완료를 알리는 문구인지 (알림창 문구). */
export function isEnfaxCompleteMessage(text: unknown): boolean {
  return enfaxDoneSentences(text).length > 0
}

/** 화면 비교용 — 숫자(건수·시각)만 바뀐 줄은 같은 줄로 본다. */
function screenLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/[\d\s]+/g, ''))
    .filter(Boolean)
}

/**
 * 보내기 전에는 없던 완료 문구를 화면에서 찾는다. 없으면 null.
 * 발송 목록의 '발송완료' 같은 짧은 상태 글자는 이전 발송 것일 수 있어 세지 않는다.
 */
export function findNewEnfaxCompleteText(before: ReadonlySet<string>, text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (before.has(line.replace(/[\d\s]+/g, ''))) continue
    const hit = enfaxDoneSentences(line).find((l) => ENFAX_PAST_TENSE_RE.test(l))
    if (hit) return hit
  }
  return null
}

/** 발송·변환이 막혔다는 알림 문구인지 (예: "발송문서를 첨부해주세요", "변환을 실패하였습니다"). */
export function isEnfaxFailureMessage(text: unknown): boolean {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return false
  if (isEnfaxCompleteMessage(s)) return false
  return ENFAX_FAILURE_RE.test(s)
}

/**
 * [팩스발송]을 누른 **뒤에** 뜬 알림이 '확실히 보내지 않았다'는 뜻인지.
 * "발송결과를 확인해 주세요"·"처리 중 오류"·"시간 초과"는 이미 나갔을 수도 있어 여기에 넣지 않는다 —
 * 미발송으로 보면 다음 실행 때 같은 팩스를 또 보내게 된다. 모르면 '발송 확인 필요'로 끝난다.
 */
export function isEnfaxNotSentMessage(text: unknown): boolean {
  if (!isEnfaxFailureMessage(text)) return false
  const s = String(text ?? '').replace(/\s+/g, ' ')
  if (
    /(발송|전송|접수|신청|변환)\s*(에|이|가|을|를)?\s*실패|부족|입력해|첨부해|선택해|잘못|맞지\s*않|일치하지|계정\s*정보|잠겼/.test(s)
  ) {
    return true
  }
  return !/오류|실패|시간|다시\s*시도|결과|내역|접수|요청|신청|되었|됐/.test(s)
}

/** 로그인 화면에서 휴대폰 인증(보안로그인)을 요구하는 문구가 보이는지. */
export function isSecurityLoginPrompt(text: unknown): boolean {
  const s = String(text ?? '').replace(/\s+/g, ' ')
  return /인증\s*번호|휴대폰\s*본인\s*인증|보안\s*로그인|간편\s*인증|2차\s*(인증|비밀번호)|추가\s*인증/.test(s)
}

/** 인증번호를 잘못 넣었다는 알림 — 로그인 실패가 아니라 다시 입력하면 되는 것이다. */
export function isEnfaxAuthRetryMessage(text: unknown): boolean {
  return /인증\s*번호|휴대폰\s*번호|재인증|인증에\s*실패|제한\s*시간/.test(String(text ?? ''))
}

export interface EnfaxSendArgs {
  /** 첨부할 동의서 PDF 경로 */
  pdfPath: string
  /** 보험사 공식 접수 팩스번호 (예: 0505-136-4943) */
  receiverNumber: string
  /** 받는사람 (예: KB손해보험) */
  receiverName: string
  /** 문서 제목 (#subject, 30자 제한) */
  subject: string
  /** 발송 관리용 제목 (#faxTitle, 30자 제한 — 생략 시 subject) */
  title?: string
  config: EnfaxConfig
  /** 실패 스크린샷 저장 폴더 (보통 logs/) */
  logDir: string
  /** 크롬 채널 (기본 chrome) */
  browserChannel?: string
  headless?: boolean
  logger?: Logger
  /**
   * OTP 릴레이 — 보안로그인 화면에서 폰 문자로 온 엔팩스 인증번호를 꺼내 입력한다.
   * 없으면 예전과 같이 사람이 직접 입력할 때까지 기다리기만 한다.
   */
  otpRelay?: EnfaxOtpRelay | null
  /** 막힌 화면을 AI 에게 물어보는 입구 — 없으면 정해진 순서로만 진행한다 */
  screenHelper?: ScreenHelper | null
  /** AI 에게 보내기 전에 가릴 말(고객 이름 등) */
  privateWords?: string[]
  /**
   * [팩스발송]을 누르기 직전(자동) 또는 사람이 누른 순간(확인 모드)에 한 번 부른다 — '보내는 중' 기록용.
   * 자동 모드에서 false 를 돌려주거나 실패하면 누르지 않는다(기록 없이 보내면 재시작 때 또 보낼 수 있다).
   */
  onSending?: () => Promise<boolean>
  /** 사람이 앱에서 발송 결과를 이미 정했는지 — 그러면 창을 닫고 바로 끝낸다(확인 모드) */
  isSettled?: () => Promise<boolean>
  /** 테스트·조정용 대기 시간 */
  conversionTimeoutMs?: number
  loginTimeoutMs?: number
  manualTimeoutMs?: number
  sendTimeoutMs?: number
  afterSendIdleMs?: number
  settledPollMs?: number
  stuckMs?: number
}

export interface EnfaxSendResult {
  ok: boolean
  detail: string
  /** 눌렀거나 누른 것 같은데 완료를 확인하지 못함 — 이미 나갔을 수 있어 다시 보내기 전에 확인이 필요하다 */
  unconfirmed?: boolean
  /** 실패 시 저장한 스크린샷 경로 */
  screenshotPath?: string
  /** 발송이 사람 확인 후 이뤄졌는지(manual) / 자동 클릭(auto) */
  via?: 'manual' | 'auto'
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function timestampForFile(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/**
 * 엔팩스 웹으로 동의서 PDF 1건을 발송한다.
 * 반환 { ok, detail } — 실패 시 logs/ 에 스크린샷을 남긴다(비밀번호 칸은 비운 뒤 촬영).
 */
export async function sendEnfaxFax(args: EnfaxSendArgs): Promise<EnfaxSendResult> {
  const cfg = args.config
  const logDir = args.logDir || './logs'
  const say = (level: 'info' | 'warn' | 'error', msg: string): void => {
    const tagged = `[엔팩스] ${msg}`
    if (args.logger) args.logger[level](tagged)
    else if (level === 'info') console.log(tagged)
    else if (level === 'warn') console.warn(tagged)
    else console.error(tagged)
  }
  // 비밀번호는 Logger 에 비밀값으로 등록 — 설령 어딘가에 섞여도 로그에 평문으로 나가지 않는다.
  if (cfg.loginPassword) args.logger?.secret(cfg.loginPassword, '[엔팩스 비밀번호]')

  /** 릴레이 헬퍼에 넘길 Logger — args.logger 가 없으면 say() 로 보내면서 인증번호를 가린다. */
  const relayLogger: Logger = (() => {
    if (args.logger) return args.logger
    const secrets = new Map<string, string>()
    const send = (level: 'info' | 'warn' | 'error', message: string): void =>
      say(level, maskSensitive(message, secrets).replace(/^\[엔팩스\]\s*/, ''))
    return {
      info: (m) => send('info', m),
      warn: (m) => send('warn', m),
      error: (m) => send('error', m),
      debug: () => undefined,
      secret: (value, token) => {
        if (typeof value === 'string' && value.length >= 4) secrets.set(value, token ?? '[비밀값]')
      },
      get lines() {
        return []
      }
    }
  })()

  const receiverNumber = normalizeFaxNumber(args.receiverNumber)
  if (!existsSync(args.pdfPath)) {
    return { ok: false, detail: `첨부할 동의서 PDF 가 없습니다: ${basename(args.pdfPath)}` }
  }
  if (receiverNumber.length < 8) {
    return { ok: false, detail: '수신 팩스번호가 없거나 형식이 맞지 않아 엔팩스 발송을 시작하지 않았습니다.' }
  }

  const conversionTimeoutMs = args.conversionTimeoutMs ?? 30000
  const loginTimeoutMs = args.loginTimeoutMs ?? 300000
  const manualTimeoutMs = args.manualTimeoutMs ?? 600000
  const sendTimeoutMs = args.sendTimeoutMs ?? 60000
  const senderNumber = cfg.senderNumber || ENFAX_DEFAULT_SENDER_NUMBER
  const documentTitle = clipEnfaxTitle(args.title || args.subject) || '고객등록동의서'

  if (!existsSync(cfg.chromeProfileDir)) mkdirSync(cfg.chromeProfileDir, { recursive: true })
  if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true })

  let context: BrowserContext | null = null
  let page: Page | null = null

  const dialogs: string[] = []

  // 발송 추적 — 사람이(또는 워커가) 실제로 [팩스발송]을 누른 뒤의 신호만 완료로 본다.
  const sending = {
    /** 양식을 채우기 시작한 뒤부터 true */
    tracking: false,
    clicked: false,
    /** 누른 시점까지 쌓인 알림창 수 — 그 뒤에 뜬 알림만 본다 */
    dialogMark: 0,
    lastClick: null as { kind: string; at: number } | null,
    /** 발송 때문에 넘어간 결과 화면 주소 */
    movedTo: '',
    /** 준비한 발송 화면이 사라졌는지(다른 메뉴·새로고침) */
    formGone: false,
    /** 문서까지 준비돼 사람이 보낼 수 있는 상태 */
    ready: false,
    /** 누른 기록은 없지만 나갔을 수 있는 이유 — 있으면 '보내지 않음'으로 끝내지 않는다 */
    maybeSent: '',
    /** 누른 것이 확실히 막힌 뒤(씨앗 부족 등) 다시 누르지 않은 상태 */
    blocked: false,
    /** 발송 신청이 실제로 나갔는지 */
    requested: false,
    lastActivityAt: 0,
    alerts: [] as Array<{ index: number; message: string }>
  }
  /** '보내는 중' 기록 — 한 번만 남기고, 끝나기 전에 다 저장됐는지 기다린다. */
  let sendingRecord: Promise<boolean> | null = null
  const recordSending = (): Promise<boolean> => {
    if (!args.onSending) return Promise.resolve(true)
    sendingRecord ??= args.onSending().catch(() => false)
    return sendingRecord
  }
  let traced = 0
  /** 다음에 원인을 찾을 수 있게 누른 버튼·바뀐 화면만 남긴다(주소의 ? 뒤는 빼고). */
  const trace = (msg: string): void => {
    if (sending.ready && traced++ < ENFAX_TRACE_MAX) say('info', `엔팩스 창 — ${msg}`)
  }
  const pathOf = (url: string): string => {
    try {
      return new URL(url).pathname
    } catch {
      return '알 수 없는 주소'
    }
  }
  const noteMaybeSent = (reason: string): void => {
    if (!sending.ready || sending.clicked || sending.maybeSent) return
    sending.maybeSent = reason
    say('warn', `${reason} 팩스가 나갔을 수 있습니다 — 엔팩스 [발송결과]에서 확인이 필요합니다.`)
    void recordSending()
  }
  const noteClick = (kind: string): void => {
    if (!sending.tracking) return
    sending.lastClick = { kind, at: Date.now() }
    sending.lastActivityAt = Date.now()
    if (kind !== 'send') return
    if (sending.formGone) return noteMaybeSent('발송 화면을 다시 연 뒤 [팩스발송]을 눌러')
    sending.blocked = false
    if (sending.clicked) return
    sending.clicked = true
    sending.dialogMark = dialogs.length
    void recordSending()
  }
  const noteNavigation = (url: string): void => {
    trace(`화면 이동: ${pathOf(url)}`)
    sending.lastActivityAt = Date.now()
    if (!sending.tracking || sending.formGone) return
    sending.formGone = true
    const last = sending.lastClick
    const bySend =
      sending.clicked && !!last && last.kind !== 'other' && Date.now() - last.at <= ENFAX_MOVE_AFTER_CLICK_MS
    if (bySend && !isExactSendPage(url) && !isEnfaxLoginUrl(url)) {
      sending.movedTo = url
      return
    }
    // 누른 기록이 없어도 발송 때문에 바뀐 화면일 수 있다 — '보내지 않음'으로 끝내면 같은 팩스를 또 보내게 된다.
    if (!sending.blocked) noteMaybeSent('발송 화면이 바뀌어')
    if (!sending.clicked && !sending.maybeSent) {
      say(
        'warn',
        '발송 화면을 벗어나 준비한 내용이 사라졌습니다 — 이 건은 보내지 않은 것으로 처리합니다. 볼일을 마치면 엔팩스 창을 닫아 주세요.'
      )
    }
  }
  /** 완료를 확인하지 못하고 끝날 때 — 이미 눌렀거나 나갔을 수 있으면 중복 발송을 막기 위해 확인부터 안내한다. */
  const notConfirmed = (reason: string, notSent: string): { detail: string; unconfirmed?: boolean } =>
    sending.clicked || sending.maybeSent
      ? {
          detail: `${sending.clicked ? '[팩스발송]을 눌렀지만' : sending.maybeSent} 발송 완료를 확인하지 못했습니다. 다시 보내기 전에 엔팩스 발송결과에서 나갔는지 먼저 확인해 주세요. (${reason})`,
          unconfirmed: true
        }
      : { detail: notSent }

  const captureFailure = async (detail: string, unconfirmed?: boolean): Promise<EnfaxSendResult> => {
    let screenshotPath: string | undefined
    try {
      if (page && !page.isClosed()) {
        // 로그인 화면에 비밀번호가 남아 있으면 지우고 찍는다(비밀번호 노출 금지).
        if (isEnfaxLoginUrl(page.url())) {
          await page
            .locator('#userPwd')
            .fill('')
            .catch(() => undefined)
        }
        // 2차 인증 화면이면 인증번호도 지우고 찍는다.
        if (isEnfaxSecureLoginUrl(page.url())) await clearEnfaxOtpField(page)
        const file = join(logDir, `enfax-failure-${timestampForFile()}.png`)
        await page.screenshot({ path: file, fullPage: false, timeout: 10000 })
        screenshotPath = file
        say('warn', `실패 화면 저장 — ${file}`)
      }
    } catch {
      /* 스크린샷 실패는 무시하고 원래 오류를 돌려준다 */
    }
    return { ok: false, detail, screenshotPath, ...(unconfirmed ? { unconfirmed } : {}) }
  }

  const isLoginScreen = async (): Promise<boolean> => {
    if (!page || page.isClosed()) return false
    if (isEnfaxLoginUrl(page.url())) return true
    return page
      .locator('#userId')
      .isVisible()
      .catch(() => false)
  }

  const isOnScreen = async (selector: string): Promise<boolean> =>
    !!page && !page.isClosed() && (await page.locator(selector).first().isVisible().catch(() => false))

  /**
   * 로그인이 어디까지 됐는지. 아이디 화면이 사라졌다고 로그인이 끝난 것은 아니다 —
   * 그 뒤에 2차 인증(보안로그인) 화면이 따로 뜬다. (2026-12-29: 끝난 줄 알고 넘어가 창을 닫던 문제)
   *   in: 로그인됨 · login: 아이디 화면 · auth: 2차 인증 화면 · unknown: 처음 보는 화면
   */
  const loginState = async (): Promise<'in' | 'login' | 'auth' | 'unknown'> => {
    if (!page || page.isClosed()) return 'unknown'
    if (await isLoginScreen()) return 'login'
    if (isExactSendPage(page.url()) && (await isOnScreen('#faxReceiverNumber'))) return 'in'
    if (isEnfaxSecureLoginUrl(page.url())) return 'auth'
    for (const selector of ENFAX_OTP_INPUT_SELECTORS) if (await isOnScreen(selector)) return 'auth'
    // 로그인 여부는 엔팩스가 화면마다 넣어 두는 값으로 본다. 로그인한 뒤의 화면에도 '보안로그인' 글자가 있어
    // 글자만 보면 인증이 끝난 것을 알아채지 못한다. (2026-12-29: 인증했는데도 5분을 다 기다리고 멈추던 문제)
    if (await page.evaluate("typeof IS_AUTHENTICATED !== 'undefined' && String(IS_AUTHENTICATED) === 'true'").catch(() => false)) return 'in'
    if ((await page.locator('#btnLogout, #btnMainLogout').count().catch(() => 0)) > 0) return 'in'
    if (isSecurityLoginPrompt(await bodyText())) return 'auth'
    return pathOf(page.url()) === '/' ? 'in' : 'unknown'
  }

  const bodyText = async (): Promise<string> =>
    page && !page.isClosed()
      ? page
          .locator('body')
          .innerText({ timeout: 3000 })
          .catch(() => '')
      : ''

  /** 발송 완료 신호 — [팩스발송]을 누른 뒤에 생긴 알림창 · 결과 화면 이동 · 새 완료 문구만 본다. */
  const detectComplete = async (screenBefore: ReadonlySet<string>): Promise<string | null> => {
    if (!sending.clicked) return null
    const alert = sending.alerts.find((a) => a.index >= sending.dialogMark && isEnfaxCompleteMessage(a.message))
    if (alert) return `발송 완료 안내: ${alert.message}`
    if (sending.movedTo) return `발송 결과 화면으로 이동: ${sending.movedTo}`
    if (page && !page.isClosed() && (await page.locator(ENFAX_SEND_DONE).count().catch(() => 0)) > 0) return '발송 완료 화면 확인'
    const hit = findNewEnfaxCompleteText(screenBefore, await bodyText())
    return hit ? `완료 문구: ${hit}` : null
  }

  /** 엔팩스가 화면 안에 띄우는 안내창(브라우저 알림창이 아님). ok 는 [확인] 단추가 하나일 때만. */
  const readEnfaxBox = async (p: Page): Promise<{ text: string; ok: Locator | null } | null> => {
    // 겹쳐 뜨면 맨 위(마지막) 창부터 본다.
    const box = p.locator('.jconfirm:visible')
    if ((await box.count().catch(() => 0)) < 1) return null
    const top = box.last()
    const text = (await top.locator('.jconfirm-content').first().innerText({ timeout: 2000 }).catch(() => '')).replace(/\s+/g, ' ').trim()
    if (!text) return null
    const ok = top.locator('.jconfirm-buttons button').filter({ hasText: /^\s*확인\s*$/ })
    return { text, ok: (await ok.count().catch(() => 0)) === 1 ? ok.first() : null }
  }

  /**
   * "받는 사람이 추가되었습니다" 같은 안내창이 단추를 가리지 않게 닫는다.
   * 아는 안내만 닫고, 모르는 안내가 떠 있으면 그 문구를 돌려준다. (2026-12-29: 안내창에 가려 [팩스발송]을 못 누르던 문제)
   */
  const closeInfoBoxes = async (p: Page): Promise<string | null> => {
    const until = Date.now() + 10000
    let text = ''
    while (Date.now() < until) {
      const box = await readEnfaxBox(p)
      if (!box) return null
      text = box.text
      if (!isEnfaxInfoMessage(text) || !box.ok) break
      await box.ok.click({ timeout: 2000 }).catch(() => undefined)
      await sleep(500)
    }
    return hideNumbers(text)
  }

  const agent = createScreenAgent({
    helper: args.screenHelper,
    goal: '엔팩스 웹사이트에 로그인해 보험사로 동의서 팩스 1건을 보낼 준비를 마친다.',
    privateWords: [...(args.privateWords ?? []), ...privateWordsFromFileName(basename(args.pdfPath)), cfg.loginId],
    say: (level, message) => say(level, message)
  })
  let aiClickAt = 0
  /** 발송 준비 중에 AI 가 안내창을 닫은 적이 있는지 — 보내기 전에 준비한 내용을 다시 확인한다 */
  let aiTouchedForm = false

  /** 안내창을 닫는다. 아는 안내는 규칙대로, 모르는 안내는 AI 에게 물어 닫는다. 남아 있으면 그 문구를 돌려준다. */
  const clearNotice = async (p: Page): Promise<string | null> => {
    let left = await closeInfoBoxes(p)
    for (let tries = 0; left && tries < 4; tries += 1) {
      if (sending.clicked || sending.requested || sending.maybeSent || isEnfaxPersonOnlyBox(left)) break
      const result = await agent.step(p, {
        situation: '팩스 보낼 내용을 채우는 중에 처음 보는 안내창이 떴습니다. 보내도 문제가 없는 단순 안내면 닫고, 아니면 사람을 부르세요.',
        popupOnly: true,
        personOnly: isEnfaxPersonOnlyBox,
        alerts: dialogs
      })
      if (result.kind === 'clicked') {
        aiClickAt = Date.now()
        aiTouchedForm = true
      } else if (result.kind === 'person') return `${left} (AI 판단: ${result.reason})`
      else if (result.kind === 'none') break
      await sleep(result.kind === 'wait' ? 3000 : 700)
      left = await closeInfoBoxes(p)
    }
    return left
  }

  try {
    say('info', `접속 — ${ENFAX_ORIGIN}${ENFAX_SEND_PATH} (전용 프로필 ${basename(cfg.chromeProfileDir)})`)
    // 사람이 화면을 보고 [팩스발송]을 눌러야 하므로 확인 게이트가 켜져 있으면 항상 창을 보여 준다.
    const headless = args.headless === true && !cfg.confirmBeforeSend
    context = await chromium.launchPersistentContext(cfg.chromeProfileDir, {
      channel: args.browserChannel || 'chrome',
      headless,
      acceptDownloads: false,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      locale: 'ko-KR',
      viewport: { width: 1440, height: 900 }
    })
    await context.exposeBinding('__sjFaxClick', (_source, raw: unknown) => {
      const click = (raw && typeof raw === 'object' ? raw : { kind: raw }) as { kind?: unknown; name?: unknown; id?: unknown }
      const kind = String(click.kind ?? '')
      trace(`누름: ${kind === 'send' ? '[팩스발송]' : click.name ? `[${String(click.name)}]` : '다른 곳'}${click.id ? ` (#${String(click.id)})` : ''}`)
      noteClick(kind)
    })
    await context.addInitScript({ content: ENFAX_CLICK_WATCHER })
    page = context.pages()[0] ?? (await context.newPage())
    page.setDefaultTimeout(15000)
    // 새 화면이 열릴 때만 본다(화면 안의 # 링크는 이동으로 치지 않는다).
    page.on('domcontentloaded', (p) => noteNavigation(p.url()))
    // 발송 요청이 어느 주소로 가는지 — 다음에 발송 여부를 더 정확히 알아보기 위한 기록(내용은 남기지 않는다).
    const posted = new Set<string>()
    page.on('request', (r) => {
      if (!sending.ready || r.method() !== 'POST' || !r.url().startsWith(ENFAX_ORIGIN)) return
      const path = pathOf(r.url())
      if (path === ENFAX_SEND_REQUEST_PATH) {
        sending.requested = true
        noteMaybeSent('발송 신청이 나가')
      }
      if (posted.has(path)) return
      posted.add(path)
      trace(`요청: ${path}`)
    })

    // 사이트 알림창 — 문구를 기록하고, 발송 관련 확인창·일반 알림은 확인을 누른다.
    // (Playwright 는 처리기가 없으면 confirm 을 자동으로 취소해 버린다 — 발송 확인창을 살리기 위해 꼭 필요.)
    page.on('dialog', (dialog) => {
      const msg = dialog.message()
      if (dialog.type() === 'alert') {
        sending.alerts.push({ index: dialogs.length, message: msg })
        // 누른 뒤 "씨앗이 부족합니다" 같은 알림이 뜨면 아직 보내지 않은 것이다 — 다시 누를 때까지 기다린다.
        if ((sending.clicked || (sending.maybeSent && !sending.formGone)) && isEnfaxNotSentMessage(msg)) {
          sending.clicked = false
          sending.maybeSent = ''
          sending.blocked = true
        } else if (isEnfaxCompleteMessage(msg)) {
          noteMaybeSent('발송 완료 안내가 떠')
        }
      }
      sending.lastActivityAt = Date.now()
      dialogs.push(msg)
      say('info', `알림창(${dialog.type()}): ${msg}`)
      const type = dialog.type()
      let accept = type === 'alert' || type === 'beforeunload'
      if (type === 'confirm') accept = /발송|신청|진행|확인/.test(msg) && Date.now() - aiClickAt > ENFAX_AI_CONFIRM_GUARD_MS
      if (type === 'confirm' && accept && /발송|전송|신청/.test(msg)) noteMaybeSent('발송 확인창이 떠')
      void (accept ? dialog.accept() : dialog.dismiss()).catch(() => undefined)
    })

    await page.goto(ENFAX_ORIGIN + ENFAX_SEND_PATH, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(800)

    // ── 1) 로그인 (저장된 세션이 없을 때만) · 2차 인증 기다리기 ─────────────
    const dialogMark = dialogs.length
    const deadline = Date.now() + loginTimeoutMs
    let securityNoticeShown = false
    let unknownNoticeShown = false
    let unknownSince = 0
    // OTP 릴레이 — 로그인 화면에 있는 동안 2초(기본)마다 한 번씩 본다.
    //   · attempts: 자동 입력 성공 횟수 상한(ENFAX_OTP_MAX_ATTEMPTS) — 오작동·반복 문자로 코드를 다 써 버리지 않게
    //   · disabled: 함수 없음·입력 실패 등 → 이번 로그인에서는 수동 입력으로 돌아간다
    //   · 입력칸에 이미 값이 있으면(사람이 입력·앞선 코드) 꺼내지 않는다(헬퍼가 막는다)
    const otpRelay = args.otpRelay ?? null
    const relayPollMs = Math.max(500, Number(otpRelay?.pollMs) || 2000)
    const relayState = { attempts: 0, disabled: false, lastPollAt: 0, submitted: false }
    // [인증번호 받기]를 대신 누른다 — 새로 온 문자만 골라낼 수 있을 때(relay.prepare)만.
    const ask = { ready: null as boolean | null, count: 0, nextAt: 0, waitingSince: 0, quietUntil: 0, described: '' }
    const askOtp = async (): Promise<void> => {
      if (!page || !otpRelay?.prepare || ask.ready === false) return
      if (ask.ready === null) {
        ask.ready = await otpRelay.prepare().catch(() => false)
        if (!ask.ready) {
          say('warn', '인증번호 문자를 확인할 수 없습니다 — 열린 엔팩스 창에서 [인증번호 받기]를 누르고 직접 입력해 주세요.')
          return
        }
        // 이미 번호 칸이 떠 있으면 사람이 먼저 요청한 것이므로 문자를 기다려 본다.
        if (await hasEnfaxOtpField(page)) ask.nextAt = Date.now() + ENFAX_OTP_REQUEST_GAP_MS
      }
      const alert = await closeEnfaxOtpAlert(page)
      if (alert === 'sent') {
        say('info', '엔팩스가 인증번호 문자를 보냈습니다 — 휴대폰 문자가 오면 자동으로 넣습니다.')
        ask.waitingSince = Date.now()
        ask.quietUntil = Date.now() + ENFAX_SMS_WAIT_MS
      } else if (alert === 'wait') {
        say('info', '엔팩스가 인증번호를 1분에 한 번만 보내 줍니다 — 잠시 뒤 다시 요청합니다.')
        ask.nextAt = Date.now() + ENFAX_OTP_REQUEST_GAP_MS
        ask.quietUntil = ask.nextAt + ENFAX_STUCK_MS
      } else if (alert === 'wrong') {
        say('warn', '엔팩스가 인증번호를 받아 주지 않았습니다 — 새 번호를 다시 요청합니다.')
        await clearEnfaxOtpField(page)
      } else if (alert === 'unknown') {
        // 모르는 안내가 떠 있으면 건드리지 않고 사람이 보게 한다.
        return
      }
      // 문자를 보냈다는데 번호 칸을 못 찾으면, 고칠 수 있게 화면의 칸·단추 이름만 남긴다.
      if (!ask.described && ask.waitingSince && Date.now() - ask.waitingSince > 5000 && !(await hasEnfaxOtpField(page))) {
        ask.described = await describeEnfaxAuthScreen(page)
        say('warn', `인증번호를 넣을 칸을 찾지 못했습니다 — 열린 엔팩스 창에서 직접 입력해 주세요. (${ask.described})`)
      }
      if (ask.count >= ENFAX_OTP_MAX_REQUESTS || Date.now() < ask.nextAt) return
      if (!(await requestEnfaxOtp(page))) return
      ask.count += 1
      ask.nextAt = Date.now() + ENFAX_OTP_REQUEST_GAP_MS
      say('info', `[인증번호 받기]를 눌렀습니다(${ask.count}번째).`)
    }
    // 로그인이 한 자리에 멈춰 있으면 AI 에게 묻는다. 답을 기다리는 동안에도 문자 확인은 계속한다.
    const stuckMs = args.stuckMs ?? ENFAX_STUCK_MS
    const stuck = { key: '', since: 0, asking: false, plan: null as ScreenPlan | null, nextAt: 0 }
    const helpLogin = async (p: Page, state: string): Promise<void> => {
      const key = [state, pathOf(p.url()), ask.count, ask.waitingSince, relayState.attempts].join('|')
      if (key !== stuck.key) {
        stuck.key = key
        stuck.since = Date.now()
      }
      if (stuck.plan) {
        const result = await agent.act(p, stuck.plan)
        stuck.plan = null
        stuck.nextAt = Date.now() + (result.kind === 'wait' ? 15_000 : 3000)
        if (result.kind === 'clicked') {
          aiClickAt = Date.now()
          if (result.otpRequest) {
            ask.count += 1
            ask.nextAt = Date.now() + ENFAX_OTP_REQUEST_GAP_MS
          }
        }
        return
      }
      if (stuck.asking || Date.now() < Math.max(stuck.since + stuckMs, stuck.nextAt, ask.quietUntil)) return
      stuck.asking = true
      const situation =
        state === 'login'
          ? '아이디와 비밀번호를 넣고 [로그인]을 눌렀지만 로그인 화면에서 넘어가지 않습니다.'
          : state === 'auth'
            ? `휴대폰 인증(보안로그인) 화면입니다. [인증번호 받기]를 ${ask.count}번 눌렀고 인증번호를 ${relayState.attempts}번 넣었습니다. ` +
              (otpRelay && !relayState.disabled && ask.ready !== false ? '문자가 오면 워커가 자동으로 넣습니다.' : '인증번호는 사람이 직접 넣어야 합니다.')
            : '로그인하는 중에 처음 보는 화면이 떴습니다.'
      void agent
        .look(p, {
          situation,
          allowOtpRequest: ask.ready === true && !relayState.disabled && ask.count < ENFAX_OTP_MAX_REQUESTS && Date.now() >= ask.nextAt,
          alerts: dialogs.slice(dialogMark)
        })
        .then((plan) => {
          stuck.plan = plan
        })
        .catch(() => undefined)
        .finally(() => {
          stuck.asking = false
        })
    }
    let lastState = ''
    const waitLogin = async (): Promise<{ ok: boolean; detail?: string }> => {
      while (Date.now() < deadline) {
        if (!page || page.isClosed()) return { ok: false, detail: '로그인 중 엔팩스 창이 닫혀 발송하지 않았습니다.' }
        const failMsg = dialogs.slice(dialogMark).find((m) => isEnfaxFailureMessage(m) && !isEnfaxAuthRetryMessage(m))
        if (failMsg) return { ok: false, detail: `엔팩스 로그인 실패: ${failMsg}` }
        const state = await loginState()
        if (state === 'in') return { ok: true }
        lastState = state
        unknownSince = state === 'unknown' ? unknownSince || Date.now() : 0
        if (unknownSince && !unknownNoticeShown && Date.now() - unknownSince >= 5000) {
          unknownNoticeShown = true
          say(
            'warn',
            `엔팩스에 처음 보는 화면이 떠 있습니다(${pathOf(page.url())}) — 열린 엔팩스 크롬 창에서 인증이나 안내를 마쳐 주세요. ` +
              `마치면 워커가 이어서 진행합니다(최대 ${Math.round(loginTimeoutMs / 60000)}분 대기).`
          )
        }
        if (!securityNoticeShown) {
          if (state === 'auth' || isSecurityLoginPrompt(await bodyText())) {
            securityNoticeShown = true
            say(
              'warn',
              otpRelay
                ? `${ENFAX_OTP_RELAY_ON_NOTICE} 문자가 오지 않거나 입력에 실패하면 열린 엔팩스 크롬 창에서 직접 입력해 주세요` +
                  `(최대 ${Math.round(loginTimeoutMs / 60000)}분 대기). 인증번호 값은 로그에 남기지 않습니다.`
                : `${ENFAX_OTP_RELAY_OFF_NOTICE} ` +
                  `입력하시면 워커가 이어서 진행합니다(최대 ${Math.round(loginTimeoutMs / 60000)}분 대기). 인증번호는 워커에 입력하지 않습니다.`
            )
          }
        }
        if (otpRelay && !relayState.disabled && isEnfaxSecureLoginUrl(page.url())) await askOtp()
        if (otpRelay && !relayState.disabled && relayState.attempts < ENFAX_OTP_MAX_ATTEMPTS) {
          if (Date.now() - relayState.lastPollAt >= relayPollMs) {
            relayState.lastPollAt = Date.now()
            const outcome = await tryRelayedEnfaxOtp({ page, relay: otpRelay, logger: relayLogger })
            if (outcome.kind === 'filled') {
              relayState.attempts += 1
              relayState.submitted = relayState.submitted || outcome.submitted
              say(
                'info',
                outcome.submitted
                  ? '인증번호를 자동으로 넣고 확인했습니다 — 로그인 결과를 기다립니다.'
                  : '인증번호를 입력칸에 넣었습니다 — 열린 창에서 [확인]을 눌러 주세요.'
              )
            } else if (outcome.kind === 'failed') {
              relayState.disabled = true
              say('warn', '인증번호 자동 입력을 진행하지 못했습니다 — 열린 엔팩스 창에서 직접 입력해 주세요.')
            } else if (outcome.kind === 'unavailable') {
              relayState.disabled = true
              say(
                'warn',
                'OTP 릴레이를 쓸 수 없습니다' +
                  (outcome.detail ? ` (${outcome.detail})` : '') +
                  ' — 이번에는 열린 엔팩스 창에서 인증번호를 직접 입력해 주세요.'
              )
            }
          }
        }
        await helpLogin(page, state)
        await sleep(1000)
      }
      // 로그인 화면에 떠 있는 안내(비밀번호 오류 등)를 메모에 남겨야 무엇을 고칠지 알 수 있다.
      const box = page && !page.isClosed() ? await readEnfaxBox(page) : null
      const why = (box ? ` (엔팩스 안내: ${hideNumbers(box.text)})` : '') + (agent.lastReason ? ` (AI 판단: ${agent.lastReason})` : '')
      if (lastState === 'login') {
        return {
          ok: false,
          detail:
            `엔팩스 로그인 대기 시간(${Math.round(loginTimeoutMs / 60000)}분)이 지났습니다. 아이디·비밀번호 화면에서 넘어가지 못해 팩스를 보내지 않았습니다. ` +
            `이 PC 의 .env 에 적은 엔팩스 아이디와 비밀번호를 확인해 주세요.${why}`
        }
      }
      return {
        ok: false,
        detail:
          `엔팩스 로그인 대기 시간(${Math.round(loginTimeoutMs / 60000)}분)이 지났습니다. 2차 인증(휴대폰 인증번호)을 마치지 못해 팩스를 보내지 않았습니다. 인증번호를 넣을 수 있을 때 PC 워커를 다시 켜 주세요.` +
          (relayState.attempts > 0 && !relayState.submitted ? ' (인증번호는 입력했지만 제출하지 못했습니다 — [확인]을 눌러 주세요)' : '') +
          why +
          (ask.described ? ` (인증 화면 ${ask.described})` : '')
      }
    }
    const gotoEnfaxSend = async (): Promise<void> => {
      await page!.goto(ENFAX_ORIGIN + ENFAX_SEND_PATH, { waitUntil: 'domcontentloaded', timeout: 60000 })
      await sleep(800)
    }

    const firstState = await loginState()
    if (firstState === 'login') {
      if (!cfg.loginId || !cfg.loginPassword) {
        return await captureFailure(
          '엔팩스에 저장된 로그인 세션이 없고 ENFAX_LOGIN_ID / ENFAX_LOGIN_PASSWORD 도 비어 있습니다. .env 에 엔팩스 계정을 적어 주세요.'
        )
      }
      say('info', '저장된 엔팩스 세션이 없어 로그인합니다(아이디·비밀번호는 로그에 남기지 않음).')
      const idInput = page.locator('#userId').first()
      const pwInput = page.locator('#userPwd').first()
      if ((await idInput.count()) === 0 || (await pwInput.count()) === 0) {
        return await captureFailure('엔팩스 로그인 화면에서 아이디/비밀번호 칸(#userId/#userPwd)을 찾지 못했습니다.')
      }
      await idInput.fill(cfg.loginId)
      await pwInput.fill(cfg.loginPassword)
      const loginBtn = page.locator('#btnLogin').first()
      if ((await loginBtn.count()) > 0) await loginBtn.click().catch(() => undefined)
      else await pwInput.press('Enter').catch(() => undefined)
    }
    if (firstState === 'login' || firstState === 'auth') {
      // 2차 인증을 마친 뒤 다시 인증·로그인 화면이 열리는 경우가 있어 남은 시간 동안 한 번 더 기다린다.
      for (let round = 0; round < 2; round += 1) {
        const loginWait = await waitLogin()
        if (!loginWait.ok) return await captureFailure(loginWait.detail ?? '엔팩스 로그인에 실패했습니다.')
        if (!(isExactSendPage(page.url()) && (await isOnScreen('#faxReceiverNumber')))) await gotoEnfaxSend()
        const state = await loginState()
        if (state !== 'login' && state !== 'auth') break
        if (round === 1) {
          return await captureFailure('로그인했지만 엔팩스 팩스 보내기 화면으로 들어가지 못했습니다(세션이 유지되지 않음).')
        }
      }
      say('info', '엔팩스 로그인 완료.')
    }

    // ── 2) 팩스 보내기 화면 ────────────────────────────────────────────────
    if (!isEnfaxSendUrl(page.url())) await gotoEnfaxSend()
    if (await isLoginScreen()) {
      return await captureFailure('엔팩스 세션이 만료되어 발송 화면 대신 로그인 화면이 열렸습니다. 다시 실행해 주세요.')
    }
    const sendFormOpened = (): Promise<boolean> =>
      page!
        .locator('#faxReceiverNumber')
        .first()
        .waitFor({ state: 'visible', timeout: 20000 })
        .then(() => true)
        .catch(() => false)
    let formOpened = await sendFormOpened()
    if (!formOpened && !page.isClosed()) {
      // 인증·안내 화면이 대신 떠 있을 수 있다 — 바로 창을 닫지 않고 사람이 마칠 때까지 기다린다.
      const waited = await waitLogin()
      if (!waited.ok) return await captureFailure(waited.detail ?? '엔팩스 팩스 보내기 화면을 열지 못했습니다.')
      if (!(await isOnScreen('#faxReceiverNumber'))) await gotoEnfaxSend()
      formOpened = await sendFormOpened()
    }
    for (let tries = 0; !formOpened && tries < 3 && !page.isClosed(); tries += 1) {
      const result = await agent.step(page, {
        situation: '로그인은 됐지만 팩스 보내기 화면이 열리지 않습니다. 가리는 안내창이 있으면 닫으세요.',
        alerts: dialogs
      })
      if (result.kind === 'person' || result.kind === 'none') break
      if (result.kind === 'clicked') aiClickAt = Date.now()
      formOpened = await sendFormOpened()
    }
    if (!formOpened) {
      return await captureFailure(
        `엔팩스 팩스 보내기 화면(#faxReceiverNumber)을 찾지 못했습니다. 사이트가 바뀌었을 수 있습니다.${agent.lastReason ? ` (AI 판단: ${agent.lastReason})` : ''}`
      )
    }

    const screenBefore = new Set(screenLines(await bodyText()))
    sending.tracking = true

    // ── 3) 받는 사람: 수신번호 + 받는사람 이름 → 추가(Enter 또는 추가 버튼) ──
    const numberInput = page.locator('#faxReceiverNumber').first()
    await numberInput.click()
    await numberInput.fill(receiverNumber)
    const nameInput = page.locator('#faxReceiverName').first()
    if ((await nameInput.count()) > 0) await nameInput.fill(clipEnfaxTitle(args.receiverName) || '보험사')
    await numberInput.press('Enter')
    await sleep(700)

    const receiverCount = async (): Promise<number> => {
      const raw = await page!
        .locator('#receiverCount')
        .first()
        .innerText()
        .catch(() => '0')
      const n = Number(digitsOnly(raw))
      return Number.isFinite(n) ? n : 0
    }
    let blockedBy = await clearNotice(page)
    let count = await receiverCount()
    if (count < 1) {
      const addBtn = page.locator('#addFaxReceiverBtn').first()
      if ((await addBtn.count()) > 0 && (await addBtn.isVisible().catch(() => false))) {
        await addBtn.click().catch(() => undefined)
        await sleep(700)
        blockedBy = await clearNotice(page)
        count = await receiverCount()
      }
    }
    if (count < 1) {
      const alertMsg = blockedBy ?? dialogs[dialogs.length - 1]
      return await captureFailure(
        `수신 팩스번호(${receiverNumber})를 받는사람 목록에 추가하지 못했습니다.${alertMsg ? ` (알림: ${alertMsg})` : ''}`
      )
    }
    say('info', `받는 사람 등록 — ${args.receiverName || '보험사'} / ${receiverNumber}`)

    // ── 4) 제목 (#subject · #faxTitle 30자 이내) ───────────────────────────
    const titleInput = page.locator('#faxTitle').first()
    if ((await titleInput.count()) > 0) {
      await titleInput.fill(documentTitle).catch(() => undefined)
    }
    const subjectInput = page.locator('#subject').first()
    if ((await subjectInput.count()) > 0 && (await subjectInput.isVisible().catch(() => false))) {
      await subjectInput.fill(clipEnfaxTitle(args.subject)).catch(() => undefined)
    }

    // ── 5) 동의서 PDF 첨부 → 변환 완료 대기(최대 30초) ────────────────────
    // 발송 화면의 '발송문서 → 파일첨부' 칸(#fileUploadBtn)이 본선. 없으면 내문서함 업로드 칸(#faxSendBoxFileInfo)을 쓴다.
    let attached = false
    for (const selector of ['#fileUploadBtn', '#faxSendBoxFileInfo']) {
      const input = page.locator(selector).first()
      if ((await input.count()) === 0) continue
      await input.setInputFiles(args.pdfPath)
      attached = true
      break
    }
    if (!attached) {
      return await captureFailure('엔팩스 발송 화면에서 파일 첨부 칸(#fileUploadBtn / #faxSendBoxFileInfo)을 찾지 못했습니다.')
    }
    say('info', `동의서 PDF 첨부 — 변환을 기다립니다(최대 ${Math.round(conversionTimeoutMs / 1000)}초).`)

    const conversionMark = dialogs.length
    const convStart = Date.now()
    let pages = 0
    while (Date.now() - convStart < conversionTimeoutMs) {
      if (page.isClosed()) return await captureFailure('문서 변환 중 엔팩스 창이 닫혀 발송하지 않았습니다.')
      const failMsg = dialogs.slice(conversionMark).find((m) => isEnfaxFailureMessage(m))
      if (failMsg) return await captureFailure(`동의서 PDF 변환 실패: ${failMsg}`)
      const totalRaw = await page
        .locator('#totalPage')
        .first()
        .innerText()
        .catch(() => '0')
      pages = Number(digitsOnly(totalRaw)) || 0
      const items = await page.locator('#itemList > *').count().catch(() => 0)
      if (pages > 0 && items > 0) break
      await sleep(500)
    }
    if (pages < 1) {
      return await captureFailure(
        `동의서 PDF 변환 완료를 ${Math.round(conversionTimeoutMs / 1000)}초 안에 확인하지 못했습니다. 엔팩스 화면에서 변환 결과를 확인해 주세요.`
      )
    }
    say('info', `문서 변환 완료 — ${pages}매`)
    const notice = await clearNotice(page)
    if (notice) return await captureFailure(`엔팩스 안내가 떠서 팩스를 보내지 않았습니다: ${notice}`)
    sending.ready = true
    // 사이트가 화면을 다시 그리면 클릭 감시가 풀릴 수 있어 보내기 직전에 한 번 더 건다(두 번 걸리지는 않는다).
    await page.evaluate(ENFAX_CLICK_WATCHER).catch(() => undefined)

    // ── 6) 팩스 표지 사용 안함 · 즉시 발송 (기본값 확인) ──────────────────
    const ensureChecked = async (id: string, labelFor?: string): Promise<void> => {
      const radio = page!.locator(id).first()
      if ((await radio.count()) === 0) return
      if (await radio.isChecked().catch(() => true)) return
      const label = labelFor ? page!.locator(`label[for="${labelFor}"]`).first() : null
      if (label && (await label.isVisible().catch(() => false))) await label.click().catch(() => undefined)
      else await radio.check({ force: true }).catch(() => undefined)
    }
    await ensureChecked('#noneUseFaxCover', 'noneUseFaxCover')
    await ensureChecked('#sendModeImmediately', 'sendModeImmediately')

    // ── 7) 발신번호 선택 (기본 031-601-8448 — 다를 때만) ───────────────────
    const callerBox = page.locator('#sendCallerSelectBox').first()
    if ((await callerBox.count()) > 0) {
      const current = (await callerBox.locator('.select_txt').first().innerText().catch(() => '')).trim()
      if (digitsOnly(current) !== digitsOnly(senderNumber)) {
        await callerBox.click().catch(() => undefined)
        await sleep(400)
        const options = callerBox.locator('li')
        const optionCount = await options.count().catch(() => 0)
        let picked = false
        for (let i = 0; i < optionCount; i += 1) {
          const label = (await options.nth(i).innerText().catch(() => '')).trim()
          if (digitsOnly(label) === digitsOnly(senderNumber)) {
            await options.nth(i).click()
            picked = true
            break
          }
        }
        if (!picked) {
          const msg = `발신번호 ${senderNumber} 가 엔팩스 발신번호 목록에 없습니다 — 엔팩스에서 발신번호 인증을 먼저 해 주세요(또는 ENFAX_SENDER_NUMBER 를 비워 기본 번호 사용).`
          const missing = notConfirmed(msg, msg)
          return await captureFailure(missing.detail, missing.unconfirmed)
        }
      }
    } else {
      say('warn', `발신번호 선택 칸(#sendCallerSelectBox)을 찾지 못해 기본 발신번호(${senderNumber})로 진행합니다.`)
    }

    // ── 8) 발송 — 기본은 사람 확인 게이트 ON ───────────────────────────────
    if (!sending.clicked) for (const line of screenLines(await bodyText())) screenBefore.add(line)

    const noSendButton = '엔팩스 [팩스발송] 버튼(#faxSend)을 찾지 못했습니다. 사이트가 바뀌었을 수 있습니다.'
    if (cfg.confirmBeforeSend) {
      // 버튼을 찾지 못하면 사람이 눌렀는지도 알 수 없다 — 여기서는 있는지만 보고 누르지 않는다.
      // 그새 사람이 눌러 화면이 바뀐 것이면 아래에서 결과를 기다린다.
      if (!sending.clicked && !sending.maybeSent && (await page.locator(ENFAX_SEND_BUTTON).count()) === 0) {
        return await captureFailure(noSendButton)
      }
      say('info', '──────────────────────────────────────────────────────────')
      say('info', `발송 준비 완료 — 받는 곳 ${args.receiverName || '보험사'}(${receiverNumber}) · 제목 "${documentTitle}" · ${pages}매 · 발신번호 ${senderNumber}`)
      say('info', '열린 엔팩스 크롬 창에서 받는 곳·문서·제목을 확인한 뒤 [팩스발송] 버튼을 직접 눌러 주세요.')
      say('info', `보내지 않으려면 이 워커 창에서 Ctrl+C 를 누르세요(발송하지 않고 취소). 최대 ${Math.round(manualTimeoutMs / 60000)}분 기다립니다.`)

      let cancelled = false
      const onSigint = (): void => {
        cancelled = true
      }
      process.once('SIGINT', onSigint)
      const waitStart = Date.now()
      let completeDetail: string | null = null
      let idle = false
      let settledCheckedAt = Date.now()
      const idleMs = args.afterSendIdleMs ?? ENFAX_AFTER_SEND_IDLE_MS
      try {
        while (Date.now() - waitStart < manualTimeoutMs) {
          if (cancelled) {
            const stopped = notConfirmed('Ctrl+C 로 종료', '사용자가 취소(Ctrl+C)해 엔팩스로 발송하지 않았습니다.')
            say('warn', stopped.detail)
            return { ok: false, ...stopped }
          }
          if (!page || page.isClosed()) {
            const closed = notConfirmed('엔팩스 창이 닫힘', '엔팩스 창이 닫혀 발송하지 않았습니다.')
            return await captureFailure(closed.detail, closed.unconfirmed)
          }
          completeDetail = await detectComplete(screenBefore)
          if (completeDetail) break
          if (args.isSettled && Date.now() - settledCheckedAt >= (args.settledPollMs ?? ENFAX_SETTLED_POLL_MS)) {
            settledCheckedAt = Date.now()
            if (await args.isSettled().catch(() => false)) {
              say('info', 'SJ 앱에서 발송 결과를 정해 엔팩스 창을 닫습니다.')
              return { ok: false, unconfirmed: true, detail: 'SJ 앱에서 발송 결과를 정했습니다.' }
            }
          }
          idle = Boolean(sending.clicked || sending.maybeSent) && Date.now() - sending.lastActivityAt >= idleMs
          if (idle) break
          await sleep(1000)
        }
      } finally {
        process.removeListener('SIGINT', onSigint)
      }
      if (!completeDetail) {
        const late = notConfirmed(
          `${idle ? `${Math.round(idleMs / 60000)}분 동안` : `${Math.round(manualTimeoutMs / 60000)}분 안에`} 완료 안내가 없음`,
          `사람 확인 대기 시간(${Math.round(manualTimeoutMs / 60000)}분)이 지나 발송하지 않았습니다. 보내려면 다시 실행해 주세요.`
        )
        return await captureFailure(late.detail, late.unconfirmed)
      }
      say('info', `엔팩스 발송 확인(사람이 [팩스발송] 클릭) — ${completeDetail}`)
      return { ok: true, detail: completeDetail, via: 'manual' }
    }

    // 자동 클릭 모드 (ENFAX_CONFIRM_BEFORE_SEND=false)
    const sendBtn = page.locator(ENFAX_SEND_BUTTON).first()
    // 누르기 전에 사람이 창을 건드려 화면이 바뀌었으면 빈 화면에서 누르지 않는다.
    if (sending.maybeSent || !(await sendBtn.isVisible().catch(() => false))) {
      const missing = notConfirmed(noSendButton, noSendButton)
      return await captureFailure(missing.detail, missing.unconfirmed)
    }
    if (!(await recordSending())) {
      return await captureFailure(
        "'보내는 중' 기록을 저장하지 못해 [팩스발송]을 누르지 않았습니다(중복 발송 방지). 인터넷 연결을 확인한 뒤 다시 실행해 주세요."
      )
    }
    const dialogBeforeSend = dialogs.length
    /** 누른 뒤 뜬 알림 중 '확실히 안 나감' — 확인을 누르고 이어지는 발송 확인창(confirm)은 보지 않는다. */
    const notSentAlert = (): string | undefined =>
      sending.alerts.find((a) => a.index >= dialogBeforeSend && isEnfaxNotSentMessage(a.message))?.message
    /** AI 가 안내창을 닫은 뒤에도 받는 사람과 문서가 그대로인지 — 비어 있으면 보내지 않는다. */
    const formLost = async (): Promise<boolean> => {
      if (!aiTouchedForm) return false
      const total = await page!.locator('#totalPage').first().innerText().catch(() => '0')
      return (await receiverCount()) !== count || (Number(digitsOnly(total)) || 0) !== pages
    }
    const formLostText = '안내창을 닫은 뒤 받는 사람이나 문서가 달라져 팩스를 보내지 않았습니다. 다시 실행해 주세요.'
    if (await formLost()) return await captureFailure(formLostText)
    // 안내창이 늦게 떠 단추를 가리면 닫고 다시 누른다. 한 번이라도 눌렸으면 다시 누르지 않는다.
    for (let tries = 1; ; tries += 1) {
      try {
        await sendBtn.click({ timeout: 5000 })
        break
      } catch (e) {
        if (sending.clicked || sending.requested) break
        const late = await clearNotice(page)
        if (late) return await captureFailure(`엔팩스 안내가 떠서 팩스를 보내지 않았습니다: ${late}`)
        if (await formLost()) return await captureFailure(formLostText)
        if (tries >= 3) throw e
      }
    }
    // 화면 쪽 신호가 늦거나 화면이 먼저 바뀌어도 워커가 누른 것은 확실하다.
    if (!sending.clicked && !notSentAlert()) {
      sending.clicked = true
      sending.dialogMark = dialogBeforeSend
    }
    say('info', '[팩스발송] 클릭 — 발송 결과를 확인합니다.')

    const sendStart = Date.now()
    let autoComplete: string | null = null
    let answered = false
    let lastBox = ''
    while (Date.now() - sendStart < sendTimeoutMs) {
      if (page.isClosed()) {
        const closed = notConfirmed('엔팩스 창이 닫힘', '발송 직후 엔팩스 창이 닫혀 발송 결과를 확인하지 못했습니다.')
        return await captureFailure(closed.detail, closed.unconfirmed)
      }
      const failMsg = notSentAlert()
      if (failMsg) return await captureFailure(`엔팩스 발송 실패: ${failMsg}`)
      autoComplete = await detectComplete(screenBefore)
      if (autoComplete) break
      const box = await readEnfaxBox(page)
      if (box && isEnfaxSendQuestion(box.text)) {
        if (!answered && box.ok) {
          // 누르는 순간 나갈 수 있으므로 결과와 상관없이 다시 누르지 않는다.
          answered = true
          say('info', '발송 확인창에서 [확인]을 누릅니다.')
          await box.ok.click({ timeout: 5000 }).catch(() => undefined)
        }
      } else if (box) {
        lastBox = hideNumbers(box.text)
        // 확인을 누르기 전에 다른 안내가 떴거나(신청 전), 확실히 안 나갔다는 안내면 보내지 않은 것이다.
        if ((!answered && !sending.requested) || isEnfaxNotSentMessage(box.text)) {
          return await captureFailure(`엔팩스 안내가 떠서 팩스를 보내지 않았습니다: ${lastBox}`)
        }
      }
      await sleep(1000)
    }
    if (!autoComplete) {
      const late = notConfirmed(
        `${Math.round(sendTimeoutMs / 1000)}초 안에 완료 안내가 없음${lastBox ? ` · 안내: ${lastBox}` : ''}`,
        `엔팩스 발송 후 ${Math.round(sendTimeoutMs / 1000)}초 안에 완료 문구를 확인하지 못했습니다. 엔팩스 발송결과 메뉴에서 직접 확인해 주세요.`
      )
      return await captureFailure(late.detail, late.unconfirmed)
    }
    say('info', `엔팩스 발송 완료 — ${autoComplete}`)
    return { ok: true, detail: autoComplete, via: 'auto' }
  } catch (e) {
    const msg = `엔팩스 발송 처리 중 오류: ${e instanceof Error ? e.message : String(e)}`
    const failed = notConfirmed(msg, msg)
    return await captureFailure(failed.detail, failed.unconfirmed)
  } finally {
    // 뒤이어 쓰는 결과 메모가 '보내는 중' 기록에 덮이지 않게, 기록 저장을 먼저 마친다.
    await sendingRecord
    await context?.close().catch(() => undefined)
  }
}
