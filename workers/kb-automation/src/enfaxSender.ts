import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { DEFAULT_ENFAX_SENDER_NUMBER, type EnfaxConfig } from './config'
import { maskSensitive, type Logger } from './logger'
import { ENFAX_OTP_MAX_ATTEMPTS, tryRelayedEnfaxOtp, type EnfaxOtpRelay } from './enfaxOtpRelay'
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
 *  - confirmBeforeSend=true(기본)이면 #btnSendFax 를 자동으로 누르지 않는다 — 사람이
 *    화면에서 확인한 뒤 직접 [팩스보내기]를 누를 때까지 기다리고 완료 여부만 지켜본다.
 *    confirmBeforeSend=false 일 때만 #btnSendFax 를 클릭한다.
 *  - 발송 완료는 [팩스보내기]를 실제로 누른 뒤의 신호로만 판단한다. 확인하지 못하면 '발송 완료'로
 *    처리하지 않는다 — 완료로 처리하면 저장된 고객 서명이 지워지기 때문이다.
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

/** [팩스보내기]를 누른 뒤 이 시간 안에 화면이 넘어가야 발송 때문에 넘어간 것으로 본다. */
const ENFAX_MOVE_AFTER_CLICK_MS = 60000

/**
 * 엔팩스 창에서 무엇을 눌렀는지만 워커에 알린다(누른 내용·입력값은 보내지 않는다).
 * send = [팩스보내기] · confirm = 이어서 뜨는 확인 버튼 · other = 그 밖의 모든 클릭
 */
const ENFAX_CLICK_WATCHER = `document.addEventListener('click', (e) => {
  const t = e.target && e.target.closest ? e.target : null
  if (!t || typeof window.__sjFaxClick !== 'function') return
  const b = t.closest('button,a,input,[role=button]') || t
  const label = String(b.value || b.textContent || '').replace(/\\s+/g, '')
  const kind = t.closest('#btnSendFax') ? 'send'
    : /^(확인|예|네|발송|발송하기|보내기|팩스보내기|전송)$/.test(label) ? 'confirm' : 'other'
  window.__sjFaxClick(kind)
}, true)`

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
 * [팩스보내기]를 누른 **뒤에** 뜬 알림이 '확실히 보내지 않았다'는 뜻인지.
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
  return /인증\s*번호|휴대폰\s*본인\s*인증|보안\s*로그인|간편\s*인증/.test(s)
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
  /**
   * [팩스보내기]를 누르기 직전(자동) 또는 사람이 누른 순간(확인 모드)에 한 번 부른다 — '보내는 중' 기록용.
   * 자동 모드에서 false 를 돌려주거나 실패하면 누르지 않는다(기록 없이 보내면 재시작 때 또 보낼 수 있다).
   */
  onSending?: () => Promise<boolean>
  /** 테스트·조정용 대기 시간 */
  conversionTimeoutMs?: number
  loginTimeoutMs?: number
  manualTimeoutMs?: number
  sendTimeoutMs?: number
}

export interface EnfaxSendResult {
  ok: boolean
  detail: string
  /** [팩스보내기]는 눌렀지만 완료를 확인하지 못함 — 이미 나갔을 수 있어 다시 보내기 전에 확인이 필요하다 */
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

  // 발송 추적 — 사람이(또는 워커가) 실제로 [팩스보내기]를 누른 뒤의 신호만 완료로 본다.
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
    alerts: [] as Array<{ index: number; message: string }>
  }
  /** '보내는 중' 기록 — 한 번만 남기고, 끝나기 전에 다 저장됐는지 기다린다. */
  let sendingRecord: Promise<boolean> | null = null
  const recordSending = (): Promise<boolean> => {
    if (!args.onSending) return Promise.resolve(true)
    sendingRecord ??= args.onSending().catch(() => false)
    return sendingRecord
  }
  const noteClick = (kind: string): void => {
    if (!sending.tracking) return
    sending.lastClick = { kind, at: Date.now() }
    if (kind !== 'send' || sending.formGone) return
    sending.clicked = true
    sending.dialogMark = dialogs.length
    void recordSending()
  }
  const noteNavigation = (url: string): void => {
    if (!sending.tracking || sending.formGone) return
    sending.formGone = true
    const last = sending.lastClick
    const bySend =
      sending.clicked && !!last && last.kind !== 'other' && Date.now() - last.at <= ENFAX_MOVE_AFTER_CLICK_MS
    if (bySend && !isExactSendPage(url) && !isEnfaxLoginUrl(url)) {
      sending.movedTo = url
      return
    }
    if (!sending.clicked) {
      say(
        'warn',
        '발송 화면을 벗어나 준비한 내용이 사라졌습니다 — 이 건은 보내지 않은 것으로 처리합니다. 볼일을 마치면 엔팩스 창을 닫아 주세요.'
      )
    }
  }
  /** 완료를 확인하지 못하고 끝날 때 — 이미 눌렀다면 중복 발송을 막기 위해 확인부터 안내한다. */
  const notConfirmed = (reason: string, notSent: string): { detail: string; unconfirmed?: boolean } =>
    sending.clicked
      ? {
          detail: `[팩스보내기]를 눌렀지만 발송 완료를 확인하지 못했습니다. 다시 보내기 전에 엔팩스 발송결과에서 나갔는지 먼저 확인해 주세요. (${reason})`,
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

  const bodyText = async (): Promise<string> =>
    page && !page.isClosed()
      ? page
          .locator('body')
          .innerText({ timeout: 3000 })
          .catch(() => '')
      : ''

  /** 발송 완료 신호 — [팩스보내기]를 누른 뒤에 생긴 알림창 · 결과 화면 이동 · 새 완료 문구만 본다. */
  const detectComplete = async (screenBefore: ReadonlySet<string>): Promise<string | null> => {
    if (!sending.clicked) return null
    const alert = sending.alerts.find((a) => a.index >= sending.dialogMark && isEnfaxCompleteMessage(a.message))
    if (alert) return `발송 완료 안내: ${alert.message}`
    if (sending.movedTo) return `발송 결과 화면으로 이동: ${sending.movedTo}`
    const hit = findNewEnfaxCompleteText(screenBefore, await bodyText())
    return hit ? `완료 문구: ${hit}` : null
  }

  try {
    say('info', `접속 — ${ENFAX_ORIGIN}${ENFAX_SEND_PATH} (전용 프로필 ${basename(cfg.chromeProfileDir)})`)
    // 사람이 화면을 보고 [팩스보내기]를 눌러야 하므로 확인 게이트가 켜져 있으면 항상 창을 보여 준다.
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
    await context.exposeBinding('__sjFaxClick', (_source, kind: unknown) => noteClick(String(kind)))
    await context.addInitScript({ content: ENFAX_CLICK_WATCHER })
    page = context.pages()[0] ?? (await context.newPage())
    page.setDefaultTimeout(15000)
    // 새 화면이 열릴 때만 본다(화면 안의 # 링크는 이동으로 치지 않는다).
    page.on('domcontentloaded', (p) => noteNavigation(p.url()))

    // 사이트 알림창 — 문구를 기록하고, 발송 관련 확인창·일반 알림은 확인을 누른다.
    // (Playwright 는 처리기가 없으면 confirm 을 자동으로 취소해 버린다 — 발송 확인창을 살리기 위해 꼭 필요.)
    page.on('dialog', (dialog) => {
      const msg = dialog.message()
      if (dialog.type() === 'alert') {
        sending.alerts.push({ index: dialogs.length, message: msg })
        // 누른 뒤 "씨앗이 부족합니다" 같은 알림이 뜨면 아직 보내지 않은 것이다 — 다시 누를 때까지 기다린다.
        if (sending.clicked && isEnfaxNotSentMessage(msg)) sending.clicked = false
      }
      dialogs.push(msg)
      say('info', `알림창(${dialog.type()}): ${msg}`)
      const type = dialog.type()
      let accept = type === 'alert' || type === 'beforeunload'
      if (type === 'confirm') accept = /발송|신청|진행|확인/.test(msg)
      void (accept ? dialog.accept() : dialog.dismiss()).catch(() => undefined)
    })

    await page.goto(ENFAX_ORIGIN + ENFAX_SEND_PATH, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(800)

    // ── 1) 로그인 (저장된 세션이 없을 때만) ────────────────────────────────
    if (await isLoginScreen()) {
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

      const dialogMark = dialogs.length
      const deadline = Date.now() + loginTimeoutMs
      let securityNoticeShown = false
      // OTP 릴레이 — 로그인 화면에 있는 동안 2초(기본)마다 한 번씩 본다.
      //   · attempts: 자동 입력 성공 횟수 상한(ENFAX_OTP_MAX_ATTEMPTS) — 오작동·반복 문자로 코드를 다 써 버리지 않게
      //   · disabled: 함수 없음·입력 실패 등 → 이번 로그인에서는 수동 입력으로 돌아간다
      //   · 입력칸에 이미 값이 있으면(사람이 입력·앞선 코드) 꺼내지 않는다(헬퍼가 막는다)
      const otpRelay = args.otpRelay ?? null
      const relayPollMs = Math.max(500, Number(otpRelay?.pollMs) || 2000)
      const relayState = { attempts: 0, disabled: false, lastPollAt: 0, submitted: false }
      const waitLogin = async (): Promise<{ ok: boolean; detail?: string }> => {
        while (Date.now() < deadline) {
          if (!page || page.isClosed()) return { ok: false, detail: '로그인 중 엔팩스 창이 닫혀 발송하지 않았습니다.' }
          const failMsg = dialogs.slice(dialogMark).find((m) => isEnfaxFailureMessage(m))
          if (failMsg) return { ok: false, detail: `엔팩스 로그인 실패: ${failMsg}` }
          if (!(await isLoginScreen())) return { ok: true }
          if (!securityNoticeShown) {
            const bodyText = await page
              .locator('body')
              .innerText({ timeout: 2000 })
              .catch(() => '')
            if (isSecurityLoginPrompt(bodyText)) {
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
          await sleep(1000)
        }
        return {
          ok: false,
          detail:
            `엔팩스 로그인 대기 시간(${Math.round(loginTimeoutMs / 60000)}분)이 지났습니다. 보안로그인 인증번호 입력을 마친 뒤 다시 실행해 주세요.` +
            (relayState.attempts > 0 && !relayState.submitted ? ' (인증번호는 입력했지만 제출하지 못했습니다 — [확인]을 눌러 주세요)' : '')
        }
      }
      const gotoEnfaxSend = async (): Promise<void> => {
        await page!.goto(ENFAX_ORIGIN + ENFAX_SEND_PATH, { waitUntil: 'domcontentloaded', timeout: 60000 })
        await sleep(800)
      }

      let loginWait = await waitLogin()
      if (!loginWait.ok) return await captureFailure(loginWait.detail ?? '엔팩스 로그인에 실패했습니다.')
      await gotoEnfaxSend()
      // 로그인 뒤 추가 인증 단계를 거쳐 다시 로그인 화면이 열리는 경우 — 남은 시간 동안 한 번 더 기다린다.
      if (await isLoginScreen()) {
        loginWait = await waitLogin()
        if (!loginWait.ok) return await captureFailure(loginWait.detail ?? '엔팩스 로그인에 실패했습니다.')
        await gotoEnfaxSend()
        if (await isLoginScreen()) {
          return await captureFailure('로그인했지만 엔팩스 팩스 보내기 화면으로 들어가지 못했습니다(세션이 유지되지 않음).')
        }
      }
      say('info', '엔팩스 로그인 완료.')
    }

    // ── 2) 팩스 보내기 화면 ────────────────────────────────────────────────
    if (!isEnfaxSendUrl(page.url())) {
      await page.goto(ENFAX_ORIGIN + ENFAX_SEND_PATH, { waitUntil: 'domcontentloaded', timeout: 60000 })
      await sleep(800)
    }
    if (await isLoginScreen()) {
      return await captureFailure('엔팩스 세션이 만료되어 발송 화면 대신 로그인 화면이 열렸습니다. 다시 실행해 주세요.')
    }
    try {
      await page.locator('#faxReceiverNumber').first().waitFor({ state: 'visible', timeout: 20000 })
    } catch {
      return await captureFailure('엔팩스 팩스 보내기 화면(#faxReceiverNumber)을 찾지 못했습니다. 사이트가 바뀌었을 수 있습니다.')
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
    let count = await receiverCount()
    if (count < 1) {
      const addBtn = page.locator('#addFaxReceiverBtn').first()
      if ((await addBtn.count()) > 0 && (await addBtn.isVisible().catch(() => false))) {
        await addBtn.click().catch(() => undefined)
        await sleep(700)
        count = await receiverCount()
      }
    }
    if (count < 1) {
      const alertMsg = dialogs[dialogs.length - 1]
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
          return await captureFailure(
            `발신번호 ${senderNumber} 가 엔팩스 발신번호 목록에 없습니다 — 엔팩스에서 발신번호 인증을 먼저 해 주세요(또는 ENFAX_SENDER_NUMBER 를 비워 기본 번호 사용).`
          )
        }
      }
    } else {
      say('warn', `발신번호 선택 칸(#sendCallerSelectBox)을 찾지 못해 기본 발신번호(${senderNumber})로 진행합니다.`)
    }

    // ── 8) 발송 — 기본은 사람 확인 게이트 ON ───────────────────────────────
    if (!sending.clicked) for (const line of screenLines(await bodyText())) screenBefore.add(line)

    if (cfg.confirmBeforeSend) {
      // 버튼을 찾지 못하면 사람이 눌렀는지도 알 수 없다 — 여기서는 있는지만 보고 누르지 않는다.
      if ((await page.locator('#btnSendFax').count()) === 0) {
        return await captureFailure('엔팩스 [팩스보내기] 버튼(#btnSendFax)을 찾지 못했습니다. 사이트가 바뀌었을 수 있습니다.')
      }
      say('info', '──────────────────────────────────────────────────────────')
      say('info', `발송 준비 완료 — 받는 곳 ${args.receiverName || '보험사'}(${receiverNumber}) · 제목 "${documentTitle}" · ${pages}매 · 발신번호 ${senderNumber}`)
      say('info', '열린 엔팩스 크롬 창에서 받는 곳·문서·제목을 확인한 뒤 [팩스보내기] 버튼을 직접 눌러 주세요.')
      say('info', `보내지 않으려면 이 워커 창에서 Ctrl+C 를 누르세요(발송하지 않고 취소). 최대 ${Math.round(manualTimeoutMs / 60000)}분 기다립니다.`)

      let cancelled = false
      const onSigint = (): void => {
        cancelled = true
      }
      process.once('SIGINT', onSigint)
      const waitStart = Date.now()
      let completeDetail: string | null = null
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
          await sleep(1000)
        }
      } finally {
        process.removeListener('SIGINT', onSigint)
      }
      if (!completeDetail) {
        const late = notConfirmed(
          `${Math.round(manualTimeoutMs / 60000)}분 안에 완료 안내가 없음`,
          `사람 확인 대기 시간(${Math.round(manualTimeoutMs / 60000)}분)이 지나 발송하지 않았습니다. 보내려면 다시 실행해 주세요.`
        )
        return await captureFailure(late.detail, late.unconfirmed)
      }
      say('info', `엔팩스 발송 확인(사람이 [팩스보내기] 클릭) — ${completeDetail}`)
      return { ok: true, detail: completeDetail, via: 'manual' }
    }

    // 자동 클릭 모드 (ENFAX_CONFIRM_BEFORE_SEND=false)
    const sendBtn = page.locator('#btnSendFax').first()
    if ((await sendBtn.count()) === 0) {
      return await captureFailure('엔팩스 [팩스보내기] 버튼(#btnSendFax)을 찾지 못했습니다. 사이트가 바뀌었을 수 있습니다.')
    }
    if (!(await recordSending())) {
      return await captureFailure(
        "'보내는 중' 기록을 저장하지 못해 [팩스보내기]를 누르지 않았습니다(중복 발송 방지). 인터넷 연결을 확인한 뒤 다시 실행해 주세요."
      )
    }
    const dialogBeforeSend = dialogs.length
    /** 누른 뒤 뜬 알림 중 '확실히 안 나감' — 확인을 누르고 이어지는 발송 확인창(confirm)은 보지 않는다. */
    const notSentAlert = (): string | undefined =>
      sending.alerts.find((a) => a.index >= dialogBeforeSend && isEnfaxNotSentMessage(a.message))?.message
    await sendBtn.click()
    // 화면 쪽 신호가 늦어도 워커가 누른 것은 확실하다.
    if (!sending.clicked && !notSentAlert()) {
      noteClick('send')
      sending.dialogMark = dialogBeforeSend
    }
    say('info', '[팩스보내기] 클릭 — 발송 결과를 확인합니다.')

    const sendStart = Date.now()
    let autoComplete: string | null = null
    while (Date.now() - sendStart < sendTimeoutMs) {
      if (page.isClosed()) {
        const closed = notConfirmed('엔팩스 창이 닫힘', '발송 직후 엔팩스 창이 닫혀 발송 결과를 확인하지 못했습니다.')
        return await captureFailure(closed.detail, closed.unconfirmed)
      }
      const failMsg = notSentAlert()
      if (failMsg) return await captureFailure(`엔팩스 발송 실패: ${failMsg}`)
      autoComplete = await detectComplete(screenBefore)
      if (autoComplete) break
      await sleep(1000)
    }
    if (!autoComplete) {
      const late = notConfirmed(
        `${Math.round(sendTimeoutMs / 1000)}초 안에 완료 안내가 없음`,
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
