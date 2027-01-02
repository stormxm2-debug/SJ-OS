import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium, type BrowserContext, type Dialog, type Download, type Frame, type Locator, type Page } from 'playwright'
import type { WorkerConfig } from './config'
import type { InsurerRuntimeConfig } from './insurerConfig'
import {
  birthShown,
  buildCustomerValues,
  customerNameShown,
  KB_FIELD_LABEL,
  type KbCustomerSource,
  type KbFieldKey
} from './customerValues'
import { splitBuildingAddress, splitSearchAddress } from '../../../src/shared/insurance/kbRegisterInfo'
import { fillKbAddress, fillKbChoices, fillKbJob, press, KbFormStopError } from './kbAddressJob'
import { describeScreen } from './screenReport'
import { maskScreenText, readScreen } from './screenAgent'
import {
  dryRunOnlyMessage,
  isLiveRunBlocked,
  isRegisterOnlyRun,
  KB_PORTAL_URL,
  shouldClickSubmit,
  type KbFlow,
  type KbScreenStep,
  type RegistrationFlow,
  type Selector
} from './kbFlow'
import { briefScreenError, clickWhenLoaded, LOADING_OVERLAY_SELECTORS, LOADING_WAIT_MS } from './kbClick'
import { fillNameIfEmpty, findNameField, typeAndVerify } from './kbInput'
import {
  classifySubmitMessage,
  isConsentPendingMessage,
  KbConsentPendingError,
  KbOtpTimeoutError,
  KbSubmitUnconfirmedError,
  PortalNotOpenedError,
  WrongCustomerError
} from './autoRegister'
import type { Logger } from './logger'
import { createKbScreenHelp, asksToContactCustomer, declineContactButton, saveQuestionConfirm, type KbScreenHelp } from './kbScreenHelp'
import { checkRegisterForm, readRegisterForm, solveRegisterForm, type FormHelper } from './formAgent'
import type { ScreenHelper } from './screenAgent'
import { startOzAutoSave } from './ozAutoSave'

/**
 * 보험사 고객등록 포털 화면 실행기 — Playwright Chromium(설치된 Chrome 채널).
 *
 * 흐름: login → otp → openCustomerRegister → fillCustomer → downloadConsentPdf → submit
 *  - downloadConsentPdf.beforeRegister=true 면 동의서까지만 받고 끝낸다 — 보험사가 팩스를 승인해야 고객등록을 할 수 있다.
 *  - 셀렉터는 열려 있는 모든 창(인증 팝업 포함)에서 찾는다.
 *  - 셀렉터는 전부 보험사별 flow JSON 에서 온다 (추측 셀렉터 없음).
 *  - DRY_RUN=true 이면 submit 단계(최종 등록/제출 클릭)를 절대 실행하지 않는다.
 *  - 비밀번호·OTP·주민번호는 입력칸에만 넣고 로그에 남기지 않는다 (Logger 가 한 번 더 마스킹).
 */

export interface KbRunCustomer extends KbCustomerSource {
  name: string
  job?: string | null
  /** 관리자가 SJ 에 골라 둔 이 보험사의 직업 이름 */
  insurerJob?: string | null
}

export interface KbSessionInput {
  flow: KbFlow
  config: WorkerConfig
  customer: KbRunCustomer
  /** sinceIso 이후 새 OTP 를 기다린다. 값은 로그 금지. */
  otpProvider: (sinceIso: string) => Promise<string | null>
  logger: Logger
  /** 동의서 PDF 가 내려받아진 직후 · 최종 제출 전에 호출. false 면 제출하지 않는다. */
  beforeSubmit?: (rawPdfPath: string) => Promise<boolean>
  /** true 면 팩스 승인 후 고객등록만(동의서 PDF·팩스 생략) */
  registerOnly?: boolean
  /** 제출 직전 사람 확인 — 기본은 '확인 후 Enter (취소: Ctrl+C)' 대기. 테스트에서 바꿔 끼운다. */
  confirmSubmit?: () => Promise<boolean>
}

/** 멀티 보험사 공통 세션 입력. */
export interface RegistrationSessionInput {
  insurer: Pick<
    InsurerRuntimeConfig,
    | 'key'
    | 'slug'
    | 'name'
    | 'loginId'
    | 'loginPassword'
    | 'loginBirth'
    | 'loginIdEnv'
    | 'loginPasswordEnv'
    | 'loginBirthEnv'
    | 'portalUrl'
    | 'flowPath'
  >
  flow: RegistrationFlow
  /** 오류 안내에 쓰는 flow 파일 이름 (기본: flowPath 의 파일명) */
  flowFileName?: string
  config: WorkerConfig
  customer: KbRunCustomer
  otpProvider: (sinceIso: string) => Promise<string | null>
  logger: Logger
  beforeSubmit?: (rawPdfPath: string) => Promise<boolean>
  /** true 면 팩스 승인 후 고객등록만(동의서 PDF·팩스 생략, flow.registerOnly 와 같은 효과) */
  registerOnly?: boolean
  /** 제출 직전 사람 확인 게이트 — 기본은 cmd 창에서 Enter 를 기다린다. */
  confirmSubmit?: () => Promise<boolean>
  /** 모르는 화면에서 물어볼 AI — 없으면 정해진 순서로만 진행한다 */
  screenHelper?: ScreenHelper | null
  /** 고객등록 창이 막히면 빈칸을 채워 주는 AI */
  formHelper?: FormHelper | null
  /** 연습 — 저장만 빼고 끝까지 해 본 뒤 결과를 알린다(config.dryRun 과 함께 쓴다) */
  /** 서약서를 사람이 마치기를 기다리는 시간(시험용) */
  personWaitMs?: number
  practice?: (report: string) => void
}

export interface KbSessionResult {
  /** true 면 동의서까지만 진행했다(고객등록은 팩스 승인 뒤). */
  consentOnly: boolean
  /** true 면 팩스 승인 후 고객등록만 실행했다(동의서 PDF·팩스 생략). */
  registerOnly: boolean
  rawPdfPath: string
  submitted: boolean
  submitSkipped: boolean
  filledFields: KbFieldKey[]
  missingValueFields: KbFieldKey[]
  notFoundSelectors: KbFieldKey[]
  otpReceived: boolean
  stepsDone: string[]
}

function selectorList(sel: Selector | undefined | null): string[] {
  if (!sel) return []
  return Array.isArray(sel) ? sel.filter((s) => typeof s === 'string' && s.trim()) : [sel]
}

/** 보험사 첫 화면 접속 — 한 번에 기다리는 시간과 다시 접속하는 횟수 */
const PORTAL_OPEN_TIMEOUT_MS = 60_000
const PORTAL_OPEN_ATTEMPTS = 3

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** 열려 있는 모든 창의 프레임 — 인증 팝업처럼 나중에 열린 창을 먼저 본다. */
function candidateFrames(page: Page, frameUrlIncludes?: string): Frame[] {
  const frames = [...page.context().pages()].reverse().flatMap((p) => p.frames())
  if (!frameUrlIncludes) return frames
  return frames.filter((f) => {
    try {
      return f.name() === frameUrlIncludes || f.url().includes(frameUrlIncludes)
    } catch {
      return false
    }
  })
}

/** 보험사 화면이 로딩 막으로 덮여 있는지 */
async function isScreenLoading(page: Page): Promise<boolean> {
  for (const frame of candidateFrames(page)) {
    for (const s of LOADING_OVERLAY_SELECTORS) {
      try {
        const loc = frame.locator(s).first()
        if ((await loc.count()) > 0 && (await loc.isVisible())) return true
      } catch {
        /* 프레임이 사라졌을 수 있음 — 다음 후보 */
      }
    }
  }
  return false
}

/** waitLoading 이면 화면이 로딩 중인 동안은 timeoutMs 가 지나도 더 기다린다(처음부터 최대 LOADING_WAIT_MS). */
async function findVisible(
  page: Page,
  sel: Selector | undefined,
  opts: { frameUrlIncludes?: string; timeoutMs?: number; waitLoading?: boolean } = {}
): Promise<{ locator: Locator; frameUrl: string } | null> {
  const selectors = selectorList(sel)
  if (selectors.length === 0) return null
  const startedAt = Date.now()
  let deadline = startedAt + (opts.timeoutMs ?? 10000)
  do {
    for (const frame of candidateFrames(page, opts.frameUrlIncludes)) {
      for (const s of selectors) {
        try {
          const loc = frame.locator(s).first()
          if ((await loc.count()) > 0 && (await loc.isVisible())) {
            return { locator: loc, frameUrl: frame.url() }
          }
        } catch {
          /* 프레임이 사라졌을 수 있음 — 다음 후보 */
        }
      }
    }
    // 로딩이 막 끝난 직후에도 화면이 그려질 시간을 5초 준다.
    if (opts.waitLoading && (await isScreenLoading(page))) {
      deadline = Math.max(deadline, Math.min(Date.now() + 5000, startedAt + LOADING_WAIT_MS))
    }
    await sleep(250)
  } while (Date.now() < deadline)
  return null
}

async function waitForAnySelector(
  page: Page,
  sel: Selector | undefined,
  opts: { frameUrlIncludes?: string; timeoutMs?: number; waitLoading?: boolean } = {}
): Promise<boolean> {
  if (selectorList(sel).length === 0) return true
  const found = await findVisible(page, sel, opts)
  return Boolean(found)
}

/** 셀렉터를 적힌 순서대로 하나씩 누른다. optional 이면 안 보이는 것은 건너뛴다. */
async function clickSequence(
  page: Page,
  sequence: Selector[] | undefined,
  label: string,
  opts: {
    frameUrlIncludes?: string
    timeoutMs?: number
    optional?: boolean
    flowFileName?: string
    onWaiting?: () => void
  } = {}
): Promise<void> {
  const flowFileName = opts.flowFileName ?? 'kb-flow.json'
  for (const [i, sel] of (sequence ?? []).entries()) {
    const found = await findVisible(page, sel, { ...opts, waitLoading: !opts.optional })
    if (!found) {
      if (opts.optional) continue
      throw new Error(`${i + 1}번째 클릭 대상을 찾지 못했습니다 — ${flowFileName} 의 ${label} 을 확인해 주세요.`)
    }
    if (opts.optional) await found.locator.click({ timeout: 3000 }).catch(() => undefined)
    else await clickWhenLoaded(found.locator, { onWaiting: opts.onWaiting })
  }
}

/** 화면 동작 한 줄이 찾는 자리 */
export function screenStepTarget(step: KbScreenStep | undefined): Selector | undefined {
  return step?.click ?? step?.into ?? step?.waitFor ?? step?.verifyCustomer ?? step?.pickCustomer ?? step?.check ?? step?.uncheck
}

/** 조회 결과에서 이름과 생년월일이 모두 같은 줄 하나를 골라 누른다. */
async function pickCustomerRow(
  page: Page,
  step: KbScreenStep,
  find: { frameUrlIncludes?: string; timeoutMs: number },
  customer: { name: string; rrn: string },
  where: string
): Promise<void> {
  const deadline = Date.now() + find.timeoutMs
  let matched: Locator[] = []
  let rows = 0
  do {
    matched = []
    rows = 0
    for (const frame of candidateFrames(page, find.frameUrlIncludes)) {
      for (const s of selectorList(step.pickCustomer)) {
        try {
          for (const row of await frame.locator(s).all()) {
            if (!(await row.isVisible())) continue
            const cells = await row.evaluate((el) =>
              Array.from((el as HTMLTableRowElement).cells ?? []).map((c) => (c.innerText || c.textContent || '').trim())
            )
            rows += 1
            if (cells.some((c) => customerNameShown(c, customer.name)) && cells.some((c) => birthShown(c, customer.rrn))) matched.push(row)
          }
        } catch {
          /* 조회 중에 표가 다시 그려질 수 있음 — 다시 읽는다 */
        }
        if (matched.length > 0) break
      }
      if (matched.length > 0) break
    }
    if (matched.length > 0) break
    await sleep(300)
  } while (Date.now() < deadline)
  if (matched.length !== 1) {
    throw new WrongCustomerError(
      matched.length > 1
        ? '이름과 생년월일이 같은 고객이 둘 이상이라 고르지 않았습니다.'
        : rows > 0
          ? '조회 결과에 이름과 생년월일이 모두 같은 고객이 없어 받지 않았습니다.'
          : `조회 결과에서 고객을 찾지 못했습니다 — 보험사에 등록된 고객인지, ${where}가 맞는지 확인해 주세요.`
    )
  }
  const row = matched[0]
  await clickWhenLoaded(step.choose ? row.locator(step.choose).first() : row)
  const radio = row.locator('input[type="radio"]').first()
  if ((await radio.count()) > 0 && !(await radio.isChecked())) {
    await radio.check({ force: true, timeout: 3000 }).catch(() => undefined)
    if (!(await radio.isChecked())) throw new Error(`조회한 고객을 선택하지 못했습니다 — ${where}를 확인해 주세요.`)
  }
}

/** 체크칸을 원하는 상태로 맞춘다. 켜짐·꺼짐을 읽지 못하면 누르지 않고 멈춘다(반대로 바꾸지 않기 위해서다). */
async function setChecked(target: Locator, want: boolean, where: string): Promise<void> {
  const box = target.locator('xpath=descendant-or-self::input[@type="checkbox"]').first()
  if ((await box.count()) === 0) throw new Error(`체크칸이 켜져 있는지 읽지 못했습니다 — ${where}를 확인해 주세요.`)
  if ((await box.isChecked()) === want) return
  const label = target.locator('label').first()
  await clickWhenLoaded((await label.count()) > 0 && (await label.isVisible()) ? label : target)
  for (let i = 0; i < 10; i += 1) {
    if ((await box.isChecked()) === want) return
    await sleep(200)
  }
  throw new Error(`체크칸을 ${want ? '켜지' : '끄지'} 못했습니다 — ${where}를 확인해 주세요.`)
}

/** 화면 동작을 적힌 순서대로 한다. 고객 값은 화면에만 넣고 로그에는 칸 이름만 남긴다. */
async function runScreenSteps(
  page: Page,
  steps: readonly KbScreenStep[],
  opts: {
    values: Partial<Record<KbFieldKey, string>>
    customerName: string
    frameUrlIncludes?: string
    flowFileName: string
    /** 막혔을 때 화면에 떠 있는 보험사 안내 문구 */
    screenMessage?: () => Promise<string>
    logger: Logger
    onWaiting?: () => void
  }
): Promise<void> {
  const { values, customerName, flowFileName, logger, onWaiting } = opts
  for (const [i, step] of steps.entries()) {
    const where = `${flowFileName} 의 steps ${i + 1}번째`
    const find = {
      frameUrlIncludes: step.frameUrlIncludes ?? opts.frameUrlIncludes,
      timeoutMs: step.timeoutMs ?? (step.optional ? 2000 : 15000),
      waitLoading: !step.optional
    }
    if (step.verifyCustomer) {
      // 조회 결과는 늦게 바뀔 수 있어 시간 안에 이 고객 이름이 보일 때까지 다시 읽는다.
      const deadline = Date.now() + find.timeoutMs
      let seen = false
      let ok = false
      do {
        const found = await findVisible(page, step.verifyCustomer, { ...find, timeoutMs: seen ? 0 : find.timeoutMs })
        if (found) {
          seen = true
          const text = await found.locator
            .evaluate((el) => (el as HTMLInputElement).value || (el as HTMLElement).innerText || el.textContent || '')
            .catch(() => '')
          ok = customerNameShown(String(text), customerName)
        }
        if (!ok) await sleep(300)
      } while (!ok && Date.now() < deadline)
      if (!ok) {
        throw new WrongCustomerError(
          seen
            ? '화면에 보이는 이름이 이 고객과 달라 받지 않았습니다.'
            : `화면에서 고객 이름을 확인하지 못해 받지 않았습니다 — ${where}를 확인해 주세요.`
        )
      }
      logger.info('화면의 이름이 이 고객과 같은지 확인했습니다.')
      if (step.waitAfterMs) await page.waitForTimeout(step.waitAfterMs)
      continue
    }
    if (step.pickCustomer) {
      await pickCustomerRow(page, step, find, { name: customerName, rrn: values.rrnFull ?? '' }, where)
      logger.info('조회 결과에서 이름과 생년월일이 같은 고객을 골랐습니다.')
      if (step.waitAfterMs) await page.waitForTimeout(step.waitAfterMs)
      continue
    }
    const value = step.fill ? values[step.fill] : ''
    if (step.fill && !value) throw new Error(`필요한 고객 정보가 SJ-OS 에 없습니다: ${KB_FIELD_LABEL[step.fill] ?? step.fill}`)
    const found = await findVisible(page, screenStepTarget(step), find)
    if (!found) {
      if (step.optional) continue
      throw new Error(`화면에서 누르거나 입력할 자리를 찾지 못했습니다 — ${where}를 확인해 주세요.${(await opts.screenMessage?.()) ?? ''}`)
    }
    if (step.fill) {
      const label = KB_FIELD_LABEL[step.fill] ?? step.fill
      if (!(await typeAndVerify(found.locator, value as string))) throw new Error(`${label} 칸에 값이 제대로 들어가지 않았습니다 — ${where}`)
      logger.info(`${label} 입력 완료`)
      if (step.pressEnter) await found.locator.press('Enter')
    } else if (step.check || step.uncheck) {
      await setChecked(found.locator, Boolean(step.check), where)
    } else if (step.click) {
      if (step.optional) await found.locator.click({ timeout: 3000 }).catch(() => undefined)
      else await clickWhenLoaded(found.locator, { onWaiting })
    }
    if (step.waitAfterMs) await page.waitForTimeout(step.waitAfterMs)
  }
}

/** 저장이 끝난 PDF 인지 — 크기가 그대로이고 %PDF 로 시작한다. */
async function isCompletePdf(path: string): Promise<boolean> {
  try {
    const before = statSync(path).size
    await sleep(700)
    if (before === 0 || statSync(path).size !== before) return false
    return readFileSync(path).subarray(0, 5).toString('latin1') === '%PDF-'
  } catch {
    return false
  }
}

async function findNewPdfInDir(
  dir: string,
  sinceMs: number,
  fileNameContains: string,
  timeoutMs: number
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  do {
    try {
      const entries = readdirSync(dir)
        .filter((name) => {
          const lower = name.toLowerCase()
          if (!lower.includes(fileNameContains.toLowerCase())) return false
          try {
            return statSync(join(dir, name)).mtimeMs >= sinceMs - 1000
          } catch {
            return false
          }
        })
        .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)
      if (entries.length > 0 && (await isCompletePdf(join(dir, entries[0].name)))) return join(dir, entries[0].name)
    } catch {
      /* 폴더가 아직 없을 수 있음 */
    }
    await sleep(500)
  } while (Date.now() < deadline)
  return null
}

function timestampForFile(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** KB 화면 안에 뜬 알림 상자의 문구와 확인 버튼. 없으면 null. */
async function readKbMessage(
  page: Page,
  confirmSelector: Selector | undefined,
  frameUrlIncludes?: string
): Promise<{ text: string; confirm: Locator } | null> {
  const found = await findVisible(page, confirmSelector, { frameUrlIncludes, timeoutMs: 0 })
  if (!found) return null
  let text = ''
  try {
    text = await found.locator.evaluate((el) => {
      const own = (el.textContent ?? '').trim().length
      let node = el.parentElement
      for (let i = 0; node && i < 6; i += 1, node = node.parentElement) {
        const t = (node.innerText ?? '').replace(/\s+/g, ' ').trim()
        if (t.length > own + 4) return t.slice(0, 200)
      }
      return ''
    })
  } catch {
    /* 문구를 못 읽어도 상자가 떠 있다는 것은 알린다 */
  }
  return { text, confirm: found.locator }
}

/** [예]/[아니오]를 묻는 안내 상자의 [예] — [확인] 상자와 단추 이름이 다르다. */
const ASK_BOX_YES = '[id*="layer_box_gr_"][id$="_btn_yes"]'

/** 안내 상자에 있는 단추 — only: [확인] 하나뿐, no: [아니오]도 있음(표시해 둔다), other: 그 밖 */
async function boxButtons(confirm: Locator): Promise<'only' | 'no' | 'other'> {
  const kind = await confirm
    .evaluate((el) => {
      document.querySelectorAll('[data-sj-box-no]').forEach((e) => e.removeAttribute('data-sj-box-no'))
      const own = (el.textContent ?? '').trim().length
      let node = el.parentElement
      for (let i = 0; node && i < 6; i += 1, node = node.parentElement) {
        if ((node.innerText ?? '').trim().length <= own + 4) continue
        const buttons = Array.from(node.querySelectorAll<HTMLElement>('input[type="button"], button, a')).filter((b) => b.getClientRects().length > 0)
        const label = (b: HTMLElement): string => ((b as HTMLInputElement).value || b.textContent || '').replace(/\s+/g, '')
        const no = buttons.find((b) => /^아니[오요]$/.test(label(b)))
        no?.setAttribute('data-sj-box-no', '1')
        // 글자 없는 창 닫기(×)는 세지 않는다.
        return no ? 'no' : buttons.filter((b) => label(b)).length === 1 ? 'only' : 'other'
      }
      return 'other'
    })
    .catch(() => 'other')
  return kind === 'only' || kind === 'no' ? kind : 'other'
}

/** KB 고객등록 창의 고객번호 칸에 값이 있는지 — 새 고객은 저장된 뒤에야 번호가 생긴다. 칸이 없으면 null */
async function hasKbCustomerNo(page: Page): Promise<boolean | null> {
  for (const frame of candidateFrames(page)) {
    try {
      const value = await frame.evaluate(() => {
        const e = Array.from(document.querySelectorAll<HTMLInputElement>('input[id*="POPUP_CU01_0005P"][id$="_custNo"]')).find((i) => i.getClientRects().length > 0)
        return e ? e.value.trim() : null
      })
      if (typeof value === 'string') return /\d{5,}/.test(value.replace(/\D/g, ''))
    } catch {
      /* 보조 확인이라 못 읽어도 저장을 막지 않는다 */
    }
  }
  return null
}

let sessionOpen = false
let openContext: BrowserContext | null = null

/** 보험사 화면(크롬)을 쓰는 중인지 */
export function isBrowserSessionOpen(): boolean {
  return sessionOpen
}

/** 워커를 끌 때 열려 있는 크롬을 닫는다. */
export async function closeBrowserSession(): Promise<void> {
  await openContext?.close().catch(() => undefined)
}

async function launchContext(config: WorkerConfig): Promise<BrowserContext> {
  if (!existsSync(config.profileDir)) mkdirSync(config.profileDir, { recursive: true })
  if (!existsSync(config.downloadDir)) mkdirSync(config.downloadDir, { recursive: true })
  return chromium.launchPersistentContext(config.profileDir, {
    channel: config.browserChannel,
    headless: config.headless,
    acceptDownloads: true,
    downloadsPath: config.downloadDir,
    // Ctrl+C·창 닫기는 index.ts 가 처리한다 — 겹침 방지 표시를 지운 뒤 크롬을 닫고 끝낸다.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    locale: 'ko-KR',
    viewport: { width: 1440, height: 900 }
  })
}

async function fillOtpValue(
  page: Page,
  sel: Selector,
  otp: string,
  frameUrlIncludes?: string,
  flowFileName = 'kb-flow.json'
): Promise<void> {
  if (Array.isArray(sel) && sel.length > 1 && sel.length === otp.length) {
    // 6칸 분할 입력: 한 칸당 한 자리
    for (let i = 0; i < sel.length; i += 1) {
      const found = await findVisible(page, sel[i], { frameUrlIncludes, timeoutMs: 8000 })
      if (!found) throw new Error(`OTP 입력칸(${i + 1}번째)을 찾지 못했습니다 — ${flowFileName} 의 otp.input 을 확인해 주세요.`)
      await found.locator.fill(otp[i])
    }
    return
  }
  const useSel = Array.isArray(sel) ? sel[0] : sel
  const found = await findVisible(page, useSel, { frameUrlIncludes, timeoutMs: 10000 })
  if (!found) throw new Error(`OTP 입력칸을 찾지 못했습니다 — ${flowFileName} 의 otp.input 을 확인해 주세요.`)
  await found.locator.fill(otp)
}

/** 제출 직전 사람 확인 문구 — KB 창과 cmd 창에 같은 문구를 보여 준다. */
export const REGISTER_CONFIRM_PROMPT = '확인 후 Enter (취소: Ctrl+C)'

/**
 * cmd 창에서 사람이 Enter 를 누를 때까지 기다린다.
 * Enter → true · 입력이 끝나거나 닫히면 false (제출하지 않는다 — 사람 확인 없이는 제출 금지).
 */
export function waitForEnterConfirmation(
  promptText: string = REGISTER_CONFIRM_PROMPT,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const rl = createInterface({ input, output })
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      try {
        rl.close()
      } catch {
        /* 이미 닫힘 */
      }
      resolve(ok)
    }
    rl.once('close', () => done(false))
    output.write(`\n${promptText}\n`)
    rl.question('', () => done(true))
  })
}

const CONFIRM_BANNER_ID = '__sj_confirm_banner'

/** KB 화면 아래에 확인 안내 띠를 띄운다(클릭을 막지 않는 pointer-events:none). 실패해도 cmd 안내로 계속한다. */
async function showConfirmBanner(page: Page, text: string): Promise<void> {
  for (const p of page.context().pages()) {
    await p
      .evaluate(
        ({ id, msg }: { id: string; msg: string }) => {
          try {
            document.getElementById(id)?.remove()
            const el = document.createElement('div')
            el.id = id
            el.textContent = msg
            el.style.cssText =
              'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:14px 18px;background:#0e1e3a;color:#ffffff;font:700 20px/1.4 sans-serif;text-align:center;pointer-events:none;'
            document.body?.appendChild(el)
          } catch {
            /* 화면에 못 띄워도 cmd 창 안내로 계속 */
          }
        },
        { id: CONFIRM_BANNER_ID, msg: text }
      )
      .catch(() => undefined)
  }
}

async function clearConfirmBanner(page: Page): Promise<void> {
  for (const p of page.context().pages()) {
    await p
      .evaluate((id: string) => {
        try {
          document.getElementById(id)?.remove()
        } catch {
          /* 무시 */
        }
      }, CONFIRM_BANNER_ID)
      .catch(() => undefined)
  }
}

/** 등록 1건에 대해 보험사 포털 화면 단계를 실행하고 내려받은 동의서 원본 경로를 돌려준다. */
export async function runRegistrationSession(input: RegistrationSessionInput): Promise<KbSessionResult> {
  const { flow, config, customer, otpProvider, logger, beforeSubmit, insurer } = input
  const flowFileName = input.flowFileName || basename(insurer.flowPath) || 'flow.json'
  const insurerName = insurer.name
  // registerOnly — 팩스 승인 후 고객등록만. 동의서 PDF·팩스 발송(downloadConsentPdf)을 통째로 건너뛴다.
  const registerOnlyRun = isRegisterOnlyRun(flow, input.registerOnly === true)
  const consentBeforeRegister = !registerOnlyRun && flow.downloadConsentPdf?.beforeRegister === true
  if (isLiveRunBlocked(flow, config.dryRun)) throw new Error(dryRunOnlyMessage(flowFileName))
  const stepsDone: string[] = []
  const timeoutFor = (step: { timeoutMs?: number }, fallback = 15000): number => step.timeoutMs ?? fallback

  // 민감값을 로거에 먼저 등록 — 설령 어딘가에 섞여도 로그에 평문으로 못 나간다.
  const rrnDigits = String(customer.rrn ?? '').replace(/\D/g, '')
  if (rrnDigits.length === 13) {
    logger.secret(rrnDigits, '[주민번호]')
    logger.secret(rrnDigits.slice(6), '[주민번호]')
  }
  if (insurer.loginPassword) logger.secret(insurer.loginPassword, '[비밀번호]')
  if (insurer.loginBirth) logger.secret(insurer.loginBirth, '[생년월일]')

  sessionOpen = true
  const context = await launchContext(config).catch((e: unknown) => {
    sessionOpen = false
    throw e
  })
  openContext = context
  // 화면이 서버로 보내는 요청 — [저장]이 실제로 나갔는지, 조회가 끝났는지 판단하는 데 쓴다(내용은 보지 않는다).
  const net: NetWatch = { posts: 0, open: new Set() }
  context.on('request', (r) => {
    if (!/^(xhr|fetch)$/.test(r.resourceType())) return
    if (r.method() === 'POST') net.posts += 1
    net.open.add(r)
  })
  context.on('requestfinished', (r) => void net.open.delete(r))
  context.on('requestfailed', (r) => void net.open.delete(r))
  let help: KbScreenHelp | null = null
  // 붙여 적은 주소도 가릴 수 있게 길 이름과 아파트 이름을 따로 뽑아 둔다.
  const addressParts = splitSearchAddress(input.customer.address) ?? splitBuildingAddress(input.customer.address)
  const streetName = addressParts?.road.split(' ')[0] ?? ''
  /** 메모에 남길 글에서 고객 이름·주소·긴 숫자를 지운다. */
  const hidePrivate = (s: string): string =>
    [input.customer.name, ...String(input.customer.address ?? '').split(/[\s,()]+/), streetName, addressParts?.building ?? '']
      .filter((w) => w && w.length > 1)
      .reduce((t, w) => t.split(w).join('○'), s)
      .replace(/\d{4,}/g, '#')
  try {
    const page = context.pages()[0] ?? (await context.newPage())
    page.setDefaultTimeout(15000)
    const onWaiting = (): void => logger.info(`${insurerName} 화면이 로딩 중입니다 — 끝날 때까지 기다립니다.`)

    // 보험사 포털은 인증 단계에서 알림창(alert/confirm)을 띄운다. 인증이 끝난 뒤의 확인창은
    // 저장·제출일 수 있으므로 '확인'을 누르지 않는다.
    let authPhase = true
    // KB 문구에 고객 이름이 섞여 있어도 로그에는 남기지 않는다(주민번호는 Logger 가 가린다).
    const hideName = (s: string): string => (customer.name ? s.split(customer.name).join('[고객]') : s)
    // 알림창 문구를 모아 둔다 — registerOnly 실행에서 '동의 승인 대기' 문구가 뜨면 제출 실패가 아니라 승인 대기로 돌린다.
    const dialogs: string[] = []
    /** PDF 저장을 누른 뒤에만 켠다 — 흐름 파일에 적힌 문구의 확인창만 [확인]한다. */
    let acceptConfirm: RegExp | null = null
    context.on('dialog', (dialog: Dialog) => {
      const msg = hideName(dialog.message())
      dialogs.push(String(msg ?? ''))
      const accept = dialog.type() === 'alert' || dialog.type() === 'beforeunload' || authPhase || (dialog.type() === 'confirm' && acceptConfirm?.test(msg) === true)
      logger.info(`${insurerName} 알림창(${dialog.type()}) ${accept ? '확인' : '취소'} — ${msg}`)
      void (accept ? dialog.accept() : dialog.dismiss()).catch(() => undefined)
    })

    const screenHelp = createKbScreenHelp({
      frames: () => candidateFrames(page),
      helper: input.screenHelper,
      insurerName,
      privateWords: [customer.name, customer.address ?? '', ...String(customer.address ?? '').split(/[\s,()]+/), streetName, addressParts?.building ?? ''],
      say: (level, message) => logger[level](`${insurerName} ${message}`)
    })
    help = screenHelp
    let needsPerson = false
    /** 안내창이 가리고 있으면 AI 가 읽고 닫는다. 하나라도 닫았으면 true. 사람이 봐야 하면 needsPerson. */
    const clearNotices = async (situation: string): Promise<boolean> => {
      let closed = false
      needsPerson = false
      for (let i = 0; i < 4; i += 1) {
        const now = await screenHelp.top()
        if (!now || now.form || isConsentPendingMessage(now.text)) break
        const result = await screenHelp.step(situation)
        if (result.kind === 'person') needsPerson = true
        if (result.kind === 'person' || result.kind === 'none') break
        if (result.kind === 'clicked') closed = true
        await sleep(result.kind === 'wait' ? 3000 : 800)
      }
      return closed
    }

    const pendingTextRe = (() => {
      const raw = flow.autoRegister?.pendingTextPattern
      if (!raw || !String(raw).trim()) return null
      try {
        return new RegExp(String(raw))
      } catch {
        return null
      }
    })()
    /**
     * 팩스 후 자동 고객등록(registerOnly) — KB 동의 승인이 아직 안 됐으면 KbConsentPendingError 를 던진다.
     *  · 알림창(dialog) 또는 화면 안 안내 상자(submit.confirm) 문구가 승인 대기 패턴(승인 대기·승인 후 고객등록 등)에 맞을 때
     *  · flow.autoRegister.pendingSelector 요소가 화면에 보일 때
     * 승인 전이면 최종 제출을 누르지 않고 깔끔하게 '승인 대기'로 끝낸다(실패·완료 처리 안 함).
     */
    const checkPendingConsent = async (): Promise<void> => {
      if (!registerOnlyRun) return
      // KB 는 브라우저 알림창 대신 화면 안 상자로 안내한다 — 떠 있는 상자의 문구도 함께 본다.
      const box = await readKbMessage(page, flow.submit.confirm, flow.submit.frameUrlIncludes)
      for (const text of box?.text ? [...dialogs, hideName(box.text)] : dialogs) {
        if (isConsentPendingMessage(text) || (pendingTextRe && pendingTextRe.test(text))) {
          throw new KbConsentPendingError(`KB 동의 승인 대기 — ${text.replace(/\s+/g, ' ').trim().slice(0, 160)}`)
        }
      }
      const pendingSel = flow.autoRegister?.pendingSelector
      if (pendingSel) {
        const found = await findVisible(page, pendingSel, {
          frameUrlIncludes: flow.autoRegister?.frameUrlIncludes,
          timeoutMs: 0
        })
        if (found) {
          let text = ''
          try {
            const t = await found.locator.innerText?.()
            text = String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
          } catch {
            /* 문구를 못 읽어도 요소가 보이면 승인 대기로 본다 */
          }
          throw new KbConsentPendingError(`KB 동의 승인 대기 — 화면에 승인 대기 표시${text ? `(${text})` : ''}`)
        }
      }
    }

    const portalUrl = flow.portalUrl || insurer.portalUrl || (insurer.key === 'kb손해' ? KB_PORTAL_URL : '')
    if (!portalUrl) {
      throw new Error(
        `${flowFileName} 에 portalUrl 이 없습니다. ${insurerName} 포털 주소를 flow JSON 또는 insurers.config.json 에 넣어 주세요.`
      )
    }
    logger.info(`${insurerName} 포털 접속: ${portalUrl}`)
    // 접속이 끝까지 되지 않아도 로그인 칸이나 인증 화면이 보이면 진행한다(로그인 리다이렉트 등).
    // 둘 다 없으면 빈 화면이다 — '이미 로그인됨'으로 보지 않고 다시 접속한다.
    let idFound: Awaited<ReturnType<typeof findVisible>> = null
    for (let attempt = 1; ; attempt += 1) {
      const opened = await page.goto(portalUrl, { waitUntil: 'domcontentloaded', timeout: PORTAL_OPEN_TIMEOUT_MS }).then(
        () => true,
        () => false
      )
      if (!opened) logger.warn('포털 접속이 끝나지 않았습니다 — 화면이 떴는지 확인합니다.')
      await page.waitForTimeout(1500)
      idFound = await findVisible(page, flow.login.id, {
        frameUrlIncludes: flow.login.frameUrlIncludes,
        timeoutMs: flow.login.timeoutMs ?? 6000
      })
      if (idFound || opened) break
      const authScreen = [flow.otp.beforeClicks?.[0], flow.otp.requestButton, flow.otp.input].flatMap(selectorList)
      if (await findVisible(page, authScreen, { frameUrlIncludes: flow.otp.frameUrlIncludes, timeoutMs: 0 })) break
      if (attempt >= PORTAL_OPEN_ATTEMPTS) {
        throw new PortalNotOpenedError(
          `${insurerName} 화면이 열리지 않습니다(${PORTAL_OPEN_ATTEMPTS}번 접속). 인터넷과 ${insurerName} 사이트가 열리는지 확인해 주세요.`
        )
      }
      logger.warn(`${insurerName} 화면이 열리지 않아 다시 접속합니다(${attempt + 1}/${PORTAL_OPEN_ATTEMPTS}).`)
    }

    // ── 1) login ────────────────────────────────────────────────────────────
    if (idFound) {
      if (!insurer.loginId || !insurer.loginPassword) {
        throw new Error(
          `${insurer.loginIdEnv} / ${insurer.loginPasswordEnv} 가 .env 에 없습니다. ${insurerName} 포털 로그인 정보를 .env 에 넣어 주세요.`
        )
      }
      const pwFound = await findVisible(page, flow.login.password, {
        frameUrlIncludes: flow.login.frameUrlIncludes,
        timeoutMs: 8000
      })
      const submitFound = await findVisible(page, flow.login.submit, {
        frameUrlIncludes: flow.login.frameUrlIncludes,
        timeoutMs: 8000
      })
      if (!pwFound || !submitFound) {
        throw new Error(`${insurerName} 로그인 비밀번호/로그인 버튼을 찾지 못했습니다 — ${flowFileName} 의 login 셀렉터를 확인해 주세요.`)
      }
      await idFound.locator.fill(insurer.loginId)
      await pwFound.locator.fill(insurer.loginPassword)
      if (flow.login.birth) {
        if (!insurer.loginBirth) {
          throw new Error(
            `${insurer.loginBirthEnv} 가 .env 에 없습니다. ${insurerName} 로그인 화면의 생년월일 칸 값을 .env 에 넣어 주세요.`
          )
        }
        const birthFound = await findVisible(page, flow.login.birth, {
          frameUrlIncludes: flow.login.frameUrlIncludes,
          timeoutMs: 8000
        })
        if (!birthFound) {
          throw new Error(`${insurerName} 로그인 생년월일 칸을 찾지 못했습니다 — ${flowFileName} 의 login.birth 를 확인해 주세요.`)
        }
        await birthFound.locator.fill(insurer.loginBirth)
      }
      await clickWhenLoaded(submitFound.locator, { onWaiting })
      logger.info(`${insurerName} 로그인 정보 입력·제출 완료`)
      if (flow.login.waitAfterMs) await page.waitForTimeout(flow.login.waitAfterMs)
      if (flow.login.successWait) {
        const ok = await waitForAnySelector(page, flow.login.successWait, {
          frameUrlIncludes: flow.login.frameUrlIncludes,
          timeoutMs: 15000
        })
        if (!ok) logger.warn('로그인 성공 표시(login.successWait)가 보이지 않습니다 — 다음 OTP 단계로 계속 진행합니다.')
      }
    } else {
      logger.info('로그인 화면이 보이지 않습니다 — 저장된 Chrome 세션으로 이미 로그인된 것으로 보고 진행합니다.')
    }
    stepsDone.push('login')

    // ── 2) otp ──────────────────────────────────────────────────────────────
    // 로그인 칸도 인증 화면도 없으면 이미 로그인된 것이 아니라 화면이 덜 열린 것이다.
    if (!idFound && flow.otp.beforeClicks?.length) {
      const authReady = await findVisible(page, flow.otp.beforeClicks[0], {
        frameUrlIncludes: flow.otp.frameUrlIncludes,
        timeoutMs: timeoutFor(flow.otp),
        waitLoading: true
      })
      if (!authReady) {
        throw new PortalNotOpenedError(
          `${insurerName} 로그인 화면과 인증 화면이 모두 보이지 않습니다. 계속되면 ${flowFileName} 의 login.id · otp.beforeClicks 를 확인해 주세요.`
        )
      }
    }
    // OTP 는 3분 만료 — 요청 직전 시각 이후 수신분만 받는다(2초 여유).
    let sinceIso = new Date(Date.now() - 2000).toISOString()
    const openAuth = (): Promise<void> =>
      clickSequence(page, flow.otp.beforeClicks, 'otp.beforeClicks', {
        frameUrlIncludes: flow.otp.frameUrlIncludes,
        timeoutMs: timeoutFor(flow.otp),
        flowFileName,
        onWaiting
      })
    await openAuth().catch(async (e: unknown) => {
      if (page.isClosed?.()) throw e
      // 로그인 정보는 넣었는데 인증 화면이 안 나온 것 — 설정 문제가 아니라 보험사 안내(이용 시간·암호 만료 등)일 때가 많아 그 글을 남긴다.
      const stillLogin = Boolean(await findVisible(page, flow.login.id, { frameUrlIncludes: flow.login.frameUrlIncludes, timeoutMs: 0 }).catch(() => null))
      const shown = await screenHelp.top().catch(() => null)
      let plain = ''
      for (const frame of shown ? [] : candidateFrames(page)) plain ||= (await readScreen(frame).catch(() => null))?.text ?? ''
      const said = [...dialogs.slice(-2), shown?.text ?? maskScreenText(plain, [customer.name])].map((t) => hideName(t).replace(/\s+/g, ' ').trim()).filter(Boolean)
      // 본인 이름으로 하는 서약은 워커가 대신 하지 않는다 — 창을 열어 둔 채 사람이 마치기를 기다렸다가 이어서 한다.
      if (said.some((t) => /서약/.test(t))) {
        const waitMs = input.personWaitMs ?? PERSON_WAIT_MS
        logger.warn(`${insurerName} 서약서가 떴습니다 — 지금 열려 있는 크롬 창에서 직접 읽고 동의해 주세요(최대 ${Math.ceil(waitMs / 60_000)}분 기다립니다).`)
        for (const until = Date.now() + waitMs; Date.now() < until && !page.isClosed?.(); await sleep(2000)) {
          const look = (sel: Selector, frameUrlIncludes?: string): Promise<boolean> => findVisible(page, sel, { frameUrlIncludes, timeoutMs: 0 }).then(Boolean, () => false)
          if (await look(flow.otp.beforeClicks![0], flow.otp.frameUrlIncludes)) {
            logger.info(`${insurerName} 서약이 끝나 이어서 진행합니다.`)
            sinceIso = new Date(Date.now() - 2000).toISOString()
            return openAuth()
          }
          if (!stillLogin && (await look(flow.login.id, flow.login.frameUrlIncludes))) {
            throw new PortalNotOpenedError(`${insurerName} 서약 뒤 로그인 화면으로 돌아왔습니다. 처음부터 다시 로그인합니다.`)
          }
        }
        throw new Error(`${insurerName} 서약서에 아직 동의하지 않아 멈췄습니다. 워커가 여는 크롬 창에서 직접 동의해 주세요.`)
      }
      throw new Error(
        `${insurerName} 로그인 뒤 인증 화면이 나오지 않습니다${stillLogin ? '(로그인 화면 그대로)' : ''}. ` +
          (said.length ? `화면 글: ${[...new Set(said)].join(' / ').slice(0, 240)}` : `화면에 읽을 글이 없습니다. ${briefScreenError(e instanceof Error ? e.message : String(e))}`)
      )
    })
    if (flow.otp.requestButton) {
      const reqFound = await findVisible(page, flow.otp.requestButton, {
        frameUrlIncludes: flow.otp.frameUrlIncludes,
        timeoutMs: 8000
      })
      if (reqFound) {
        await clickWhenLoaded(reqFound.locator, { onWaiting })
        logger.info('인증번호(OTP) 요청 버튼 클릭')
      } else {
        logger.warn('otp.requestButton 셀렉터를 찾지 못했습니다 — 이미 요청된 인증번호를 기다립니다.')
      }
    }
    logger.info(`OTP 수신 대기 중 (최대 ${Math.round(config.otpTimeoutMs / 1000)}초, otp_codes 실시간 확인)…`)
    const otp = await otpProvider(sinceIso)
    if (!otp) {
      throw new KbOtpTimeoutError('시간 안에 새 OTP 가 수신되지 않았습니다. 폰 OTP 포워더 앱이 켜져 있는지 확인해 주세요.')
    }
    logger.secret(otp, '[OTP]')
    await fillOtpValue(page, flow.otp.input, otp, flow.otp.frameUrlIncludes, flowFileName)
    const otpSubmit = await findVisible(page, flow.otp.submit, {
      frameUrlIncludes: flow.otp.frameUrlIncludes,
      timeoutMs: 8000
    })
    if (!otpSubmit) throw new Error(`OTP 확인 버튼을 찾지 못했습니다 — ${flowFileName} 의 otp.submit 을 확인해 주세요.`)
    await clickWhenLoaded(otpSubmit.locator, { onWaiting })
    logger.info('OTP 입력·확인 완료')
    if (flow.otp.waitAfterMs) await page.waitForTimeout(flow.otp.waitAfterMs)
    if (flow.otp.successWait) {
      const ok = await waitForAnySelector(page, flow.otp.successWait, {
        frameUrlIncludes: flow.otp.frameUrlIncludes,
        timeoutMs: 15000
      })
      if (!ok) logger.warn('OTP 성공 표시(otp.successWait)가 보이지 않습니다 — 다음 단계로 계속 진행합니다.')
    }
    stepsDone.push('otp')

    const values = buildCustomerValues({
      name: customer.name,
      rrn: customer.rrn,
      phone: customer.phone,
      address: customer.address,
      email: customer.email,
      addressDetail: customer.addressDetail
    })

    // ── 동의서 출력·수집 (beforeRegister 면 고객등록 전에 실행하고 끝낸다) ─────
    // registerOnly 실행에서는 동의서 PDF·팩스 발송을 하지 않으므로 collectConsentPdf 를 부르지 않는다.
    let resolvedPdfPath = ''
    let proceed = true
    const collectConsentPdf = async (): Promise<void> => {
      if (!flow.downloadConsentPdf) throw new Error(`${flowFileName} 에 downloadConsentPdf 단계가 없습니다.`)
      const dlStep = flow.downloadConsentPdf
      const frameUrlIncludes = dlStep.frameUrlIncludes
      // 기본은 동의서 — 보장분석표를 받을 때만 이름표를 바꿔 쓴다.
      const docName = dlStep.document?.name ?? '동의서'
      const flowLabel = dlStep.document?.flowLabel ?? 'downloadConsentPdf'
      const screenMessage = async (): Promise<string> => {
        const box = await readKbMessage(page, flow.submit?.confirm, frameUrlIncludes)
        return box?.text ? ` ${insurerName} 안내: ${hideName(box.text)}` : ''
      }
      if (dlStep.steps?.length) {
        await runScreenSteps(page, dlStep.steps, { values, customerName: customer.name, frameUrlIncludes, flowFileName, logger, onWaiting, screenMessage })
      }
      await clickSequence(page, dlStep.beforeClicks, `${flowLabel}.beforeClicks`, {
        frameUrlIncludes,
        timeoutMs: timeoutFor(dlStep),
        flowFileName,
        onWaiting
      })
      // 이름은 주민번호를 넣어도 비어 있을 때만(보험사에 처음인 고객) 채운다. 못 채워도 사람이 이어서 넣을 수 있게 계속한다.
      const fillConsentName = async (rrnField: Locator | null): Promise<void> => {
        const askName = `▶ ${insurerName} 크롬 창의 이름 칸이 비어 있으면 직접 입력하고 [출력]을 눌러 주세요.`
        try {
          let sel = dlStep.fields?.name
          if (!selectorList(sel).length) {
            if (!rrnField || !values.name) return
            const search = await findNameField(rrnField)
            if (!search.id) {
              logger.warn(`${docName} 출력 화면에서 이름 칸을 찾지 못했습니다 — 보이는 칸: ${hideName(search.seen.join(', ')) || '없음'}. ${askName}`)
              return
            }
            sel = `[id=${JSON.stringify(search.id)}]`
          }
          if (!values.name) throw new Error('SJ-OS 에 고객 이름이 없습니다')
          const found = await findVisible(page, sel, { frameUrlIncludes, timeoutMs: 5000 })
          if (!found) throw new Error(`${flowFileName} 의 ${flowLabel}.fields.name 을 확인해 주세요`)
          const result = await fillNameIfEmpty(found.locator, values.name)
          if (result === 'kept') logger.info(`${docName} 출력 화면에 이름이 이미 들어 있어 그대로 둡니다.`)
          else if (result === 'typed') logger.info(`${docName} 출력 화면에 이름이 비어 있어 입력했습니다.`)
          else logger.warn(`${docName} 출력 화면에 이름을 넣지 못했습니다${result === 'locked' ? '(입력할 수 없는 칸)' : ''}. ${askName}`)
        } catch (e) {
          logger.warn(`${docName} 출력 화면에 이름을 넣지 못했습니다 — ${hideName(e instanceof Error ? e.message : String(e)).split('\n')[0]}. ${askName}`)
        }
      }
      const fillConsentFields = async (): Promise<void> => {
        let rrnField: Locator | null = null
        for (const [key, sel] of Object.entries(dlStep.fields ?? {}) as [KbFieldKey, Selector][]) {
          if (key === 'name') continue
          const label = KB_FIELD_LABEL[key] ?? key
          const value = values[key]
          if (!value) throw new Error(`${docName} 출력에 필요한 고객 정보가 SJ-OS 에 없습니다: ${label}`)
          const found = await findVisible(page, sel, { frameUrlIncludes, timeoutMs: timeoutFor(dlStep), waitLoading: true })
          if (!found) throw new Error(`${docName} 출력 화면의 입력칸을 찾지 못했습니다 — ${flowFileName} 의 ${flowLabel}.fields.${key} 를 확인해 주세요.`)
          if (await typeAndVerify(found.locator, value)) logger.info(`${docName} 출력 화면에 ${label} 입력 완료`)
          else logger.warn(`${docName} 출력 화면에 ${label}가 제대로 들어가지 않은 것 같습니다 — KB 화면을 확인해 주세요.`)
          if (key.startsWith('rrn')) rrnField = found.locator
        }
        await fillConsentName(rrnField)
      }
      await fillConsentFields()

      const dlTimeout = timeoutFor(dlStep, 30000)
      const fileNameContains = dlStep.fileNameContains || '.pdf'
      const rawPdfPath = join(config.downloadDir, `${insurer.slug}-${dlStep.document?.fileTag ?? 'consent'}-raw-${timestampForFile()}.pdf`)
      const manualWaitMs = dlStep.manualSaveTimeoutMs ?? 300000
      // [출력]을 누르기 전에 켜야 이번에 새로 뜬 동의서 창만 골라낼 수 있다.
      const autoSave =
        dlStep.manualSave && config.autoSavePdf
          ? await startOzAutoSave({ targetPath: rawPdfPath, waitMs: dlStep.document ? manualWaitMs : Math.min(manualWaitMs, CONSENT_WINDOW_WAIT_MS), logger, dialogOnly: dlStep.saveDialogOnly === true, docName })
          : null
      const dlStartMs = Date.now()
      const downloadPromise = dlStep.manualSave
        ? Promise.resolve(null)
        : page.waitForEvent('download', { timeout: dlTimeout }).catch(() => null as Download | null)
      const dlBtn = await findVisible(page, dlStep.click, { frameUrlIncludes, timeoutMs: timeoutFor(dlStep), waitLoading: true })
      if (!dlBtn) throw new Error(`${docName} 다운로드 버튼을 찾지 못했습니다 — ${flowFileName} 의 ${flowLabel}.click 을 확인해 주세요.`)
      const dialogsBefore = dialogs.length
      if (dlStep.acceptConfirm) acceptConfirm = new RegExp(dlStep.acceptConfirm)
      await clickWhenLoaded(dlBtn.locator, { onWaiting })
      if (dlStep.manualSave) {
        const askManualSave = `${docName}가 별도 프로그램에서 열리면 PDF 로 저장해 주세요 → 저장 폴더: ${config.downloadDir} (최대 ${Math.round(manualWaitMs / 1000)}초 대기)`
        logger.info(
          autoSave
            ? `▶ ${docName} 창이 열리면 자동으로 저장합니다 — 창이 닫힐 때까지 마우스·키보드를 잠시 쓰지 말아 주세요.`
            : `▶ ${askManualSave}`
        )
        let autoSaving = autoSave !== null
        let deadline = Date.now() + manualWaitMs
        let saved: string | null = null
        let lastMessage = ''
        let retried = false
        let guardianNotices = 0
        // 저장하지 못한 이유 — 앱 메모에도 남겨 PC 창을 보지 않아도 알 수 있게 한다.
        let failReason = ''
        let said = ''
        do {
          saved = await findNewPdfInDir(config.downloadDir, dlStartMs, fileNameContains, 1500)
          if (saved) break
          // 모르는 질문에는 답하지 않는다 — 답하기 전에는 창이 뜨지 않으므로 기다리지 않고 질문을 남기고 멈춘다.
          const ask = await readKbMessage(page, ASK_BOX_YES, frameUrlIncludes)
          if (ask) {
            await autoSave?.finish()
            const text = maskScreenText(ask.text, [customer.name]).replace(/\s+/g, ' ').trim()
            throw new Error(`[출력]을 누르자 ${insurerName}가 물어 멈췄습니다 — "${text || '문구를 읽지 못했습니다'}" [예]/[아니오]. 팩스는 보내지 않았습니다.`)
          }
          const autoSaveFailure = autoSaving ? autoSave?.failure() : null
          if (autoSaveFailure) {
            // 동의서 창이 아예 안 떴고 보험사 안내도 없으면 사람이 저장할 것도 없다 — 팩스 전이므로 처음부터 다시 한다.
            if (!dlStep.document && !said && !dialogs.slice(dialogsBefore).some(Boolean) && autoSave?.neverOpened() && !(await readKbMessage(page, flow.submit.confirm, frameUrlIncludes))) {
              await autoSave.finish()
              throw new PortalNotOpenedError(`[출력]을 눌렀지만 ${insurerName} ${docName} 창이 뜨지 않았습니다.`, `${docName} 창`)
            }
            failReason = autoSaveFailure
            // 창은 그대로 두었으므로 사람이 이어서 저장하면 된다. 기다리는 시간은 새로 센다.
            autoSaving = false
            deadline = Date.now() + manualWaitMs
            logger.warn(`자동 저장을 하지 못했습니다 — ${autoSaveFailure}. ▶ 창 안의 고객 이름을 확인하고 직접 저장해 주세요. ${askManualSave}`)
          }
          // [출력] 뒤 KB 가 안내 상자를 띄우면 그 문구를 cmd 창에 보여준다.
          const message = await readKbMessage(page, flow.submit.confirm, frameUrlIncludes)
          if (!message) {
            lastMessage = ''
            continue
          }
          if (message.text === lastMessage) continue
          lastMessage = message.text
          said = hideName(message.text) || '안내창이 떴지만 문구를 읽지 못했습니다'
          logger.warn(`${insurerName} 안내 — ${hideName(message.text) || '(문구를 읽지 못했습니다)'}`)
          // 만 14세 미만 안내 — 단추가 [확인] 하나뿐이면 닫아야 동의서 창이 이어서 뜬다. 되풀이되면 KB 가 막은 것이다.
          if (/법정\s*대리인/.test(message.text)) {
            if (guardianNotices < 2 && (await boxButtons(message.confirm)) === 'only') {
              guardianNotices += 1
              await clickWhenLoaded(message.confirm).catch(() => undefined)
              deadline = Date.now() + manualWaitMs
              logger.info(`${insurerName} 안내를 확인하고 이어서 진행합니다.`)
              lastMessage = ''
              continue
            }
            await autoSave?.finish()
            throw new Error(`${insurerName} 안내: ${said} [확인]을 눌러도 ${docName}가 나오지 않아 멈췄습니다. 팩스는 보내지 않았습니다.`)
          }
          // 고객 칸이 없는 화면(보장분석)은 다시 누르지 않는다.
          if (!dlStep.fields) continue
          if (!/주민\s*(등록)?\s*번호|고객\s*명|성\s*명|이름/.test(message.text)) continue
          if (!retried) {
            retried = true
            await clickWhenLoaded(message.confirm).catch(() => undefined)
            logger.info('주민등록번호와 이름을 다시 확인하고 [출력]을 한 번 더 누릅니다.')
            await fillConsentFields()
            await clickWhenLoaded(dlBtn.locator, { onWaiting })
            // 같은 안내가 다시 뜨면 이번에는 사람에게 알린다.
            lastMessage = ''
          } else {
            logger.warn(`▶ ${insurerName} 크롬 창에서 주민등록번호와 이름을 직접 확인·입력하고 [출력]을 눌러 주세요. PDF 를 저장하면 이어서 진행합니다.`)
          }
        } while (Date.now() < deadline)
        const viewerClosed = await autoSave?.finish()
        if (saved && autoSaving && viewerClosed === false) logger.warn(`${docName} 창이 남아 있으면 닫아 주세요.`)
        if (!saved) {
          const alerts = dialogs.slice(dialogsBefore).filter(Boolean).slice(-2).join(' / ')
          const why = [failReason, (said || alerts) && `${insurerName} 안내: ${said || alerts}`].filter(Boolean).join(' · ')
          throw new Error(`시간 안에 ${docName} PDF 가 저장되지 않았습니다${why ? ` — ${why}` : ''}. 저장 폴더를 확인해 주세요: ${config.downloadDir}`)
        }
        resolvedPdfPath = saved
        logger.info(`저장된 ${docName} PDF 를 찾았습니다.`)
      } else {
        const download = await downloadPromise
        if (download) {
          await download.saveAs(rawPdfPath)
          resolvedPdfPath = rawPdfPath
          logger.info(`${docName} PDF 다운로드 완료 (${hideName(download.suggestedFilename?.() ?? 'file.pdf')})`)
        } else {
          // 화면이 브라우저 다운로드 대신 폴더에 바로 저장하는 경우 — 감시 폴더에서 새 PDF 를 찾는다.
          const found = await findNewPdfInDir(config.downloadDir, dlStartMs, fileNameContains, 5000)
          if (!found) {
            const said = dialogs.slice(dialogsBefore).filter(Boolean).slice(-2).join(' / ')
            throw new Error(
              `${docName} PDF 다운로드를 받지 못했습니다. ${insurerName} 화면에서 PDF 가 열리는 방식이면 Chrome 설정 또는 ${flowFileName} 을 조정해 주세요.${said ? ` 알림창: ${said}` : ''}${await screenMessage()}`
            )
          }
          resolvedPdfPath = found
          logger.info(`감시 폴더에서 새 ${docName} PDF 를 찾았습니다.`)
        }
      }
      stepsDone.push('downloadConsentPdf')
      await clickSequence(page, dlStep.closeClicks, `${flowLabel}.closeClicks`, {
        frameUrlIncludes,
        timeoutMs: 2000,
        optional: true,
        flowFileName
      })
      // 로컬 채움·검증 (최종 제출 전)
      if (beforeSubmit) proceed = await beforeSubmit(resolvedPdfPath)
    }

    // 인증 알림창은 확인 버튼보다 늦게 뜰 수 있다 — 첫 업무 화면이 보인 뒤에 인증 단계를 끝낸다.
    const firstStep = registerOnlyRun
      ? flow.openCustomerRegister
      : consentBeforeRegister
        ? flow.downloadConsentPdf!
        : flow.openCustomerRegister
    const firstScreenStep = consentBeforeRegister ? flow.downloadConsentPdf!.steps?.find((x) => !x.optional) : undefined
    const firstTarget = registerOnlyRun
      ? flow.openCustomerRegister.click
      : consentBeforeRegister
        ? (screenStepTarget(firstScreenStep) ?? flow.downloadConsentPdf!.beforeClicks?.[0] ?? flow.downloadConsentPdf!.click)
        : flow.openCustomerRegister.click
    await findVisible(page, firstTarget, {
      frameUrlIncludes: firstScreenStep?.frameUrlIncludes ?? firstStep.frameUrlIncludes,
      timeoutMs: 60000,
      waitLoading: true
    })
    authPhase = false
    if (consentBeforeRegister) {
      await collectConsentPdf()
      return {
        consentOnly: true,
        registerOnly: false,
        rawPdfPath: resolvedPdfPath,
        submitted: false,
        submitSkipped: false,
        filledFields: [],
        missingValueFields: [],
        notFoundSelectors: [],
        otpReceived: true,
        stepsDone
      }
    }

    // ── 3) openCustomerRegister ─────────────────────────────────────────────
    const findMenu = (timeoutMs: number): ReturnType<typeof findVisible> =>
      findVisible(page, flow.openCustomerRegister.click, {
        frameUrlIncludes: flow.openCustomerRegister.frameUrlIncludes,
        timeoutMs,
        waitLoading: true
      })
    let menu = await findMenu(timeoutFor(flow.openCustomerRegister))
    if (!menu && (await clearNotices('로그인한 뒤 고객등록 메뉴가 보이지 않습니다.'))) menu = await findMenu(8000)
    if (!menu) {
      await checkPendingConsent()
      throw new Error(`고객등록 메뉴를 찾지 못했습니다 — ${flowFileName} 의 openCustomerRegister.click 을 확인해 주세요.`)
    }
    await clickWhenLoaded(menu.locator, { onWaiting })
    if (flow.openCustomerRegister.waitFor) {
      const ok = await waitForAnySelector(page, flow.openCustomerRegister.waitFor, {
        frameUrlIncludes: flow.openCustomerRegister.frameUrlIncludes,
        timeoutMs: timeoutFor(flow.openCustomerRegister, 20000),
        waitLoading: true
      })
      if (!ok) {
        logger.warn('고객등록 화면 표시 요소(openCustomerRegister.waitFor)가 보이지 않습니다.')
        await clearNotices('고객등록 메뉴를 눌렀지만 고객정보를 넣는 화면이 보이지 않습니다.')
      }
    }
    if (flow.openCustomerRegister.waitAfterMs) await page.waitForTimeout(flow.openCustomerRegister.waitAfterMs)
    stepsDone.push('openCustomerRegister')

    // ── 4) fillCustomer ─────────────────────────────────────────────────────
    await clickSequence(page, flow.fillCustomer.beforeClicks, 'fillCustomer.beforeClicks', {
      frameUrlIncludes: flow.fillCustomer.frameUrlIncludes,
      timeoutMs: timeoutFor(flow.fillCustomer),
      flowFileName,
      onWaiting
    })
    const filledFields: KbFieldKey[] = []
    const missingValueFields: KbFieldKey[] = []
    const notFoundSelectors: KbFieldKey[] = []
    const fields = (Object.entries(flow.fillCustomer.fields) as [KbFieldKey, Selector][]).filter(([, sel]) => selectorList(sel).length)
    // 휴대폰 앞자리 칸을 따로 고르지 않는 화면은 010 이 기본이다 — 다른 번호로 등록되지 않게 멈춘다.
    if (fields.some(([k]) => k === 'phone2') && !fields.some(([k]) => k === 'phone1') && values.phone1 && values.phone1 !== '010') {
      throw new Error(`${insurerName} 휴대폰 번호가 010 으로 시작하지 않아 자동으로 넣지 않았습니다. 직접 등록해 주세요.`)
    }
    const keptFields: KbFieldKey[] = []
    for (const [key, sel] of fields) {
      const value = values[key]
      if (!value) {
        missingValueFields.push(key)
        continue
      }
      const found = await findVisible(page, sel, {
        frameUrlIncludes: flow.fillCustomer.frameUrlIncludes,
        timeoutMs: 4000
      })
      if (!found) {
        notFoundSelectors.push(key)
        continue
      }
      if (!key.startsWith('rrn')) {
        // 보험사에 이미 있는 고객이면 조회된 값이 채워진다 — 있는 값은 덮어쓰지 않는다.
        const shown = await found.locator.inputValue?.().catch(() => '')
        if (String(shown ?? '').trim()) {
          keptFields.push(key)
          continue
        }
        if ((await found.locator.isEditable?.().catch(() => true)) === false) {
          notFoundSelectors.push(key)
          continue
        }
      }
      await found.locator.fill(value)
      // 칸을 벗어나야 보험사 화면이 고객을 조회한다 — 조회 전에 [저장]을 누르면 저장이 무시될 수 있다.
      await found.locator.blur?.().catch(() => undefined)
      filledFields.push(key)
      // 고객 조회가 끝나야 나머지 칸이 비워지거나 바뀌지 않는다.
      if (key === 'rrnFull' && fields.length > 1) await settle(page, net)
    }
    await settle(page, net)
    logger.info(
      `고객 정보 입력 완료 — 채움: ${filledFields.map((k) => KB_FIELD_LABEL[k]).join(', ') || '없음'}` +
        (keptFields.length ? ` · 이미 있던 값: ${keptFields.map((k) => KB_FIELD_LABEL[k]).join(', ')}` : '') +
        (missingValueFields.length ? ` · 값 없음: ${missingValueFields.map((k) => KB_FIELD_LABEL[k]).join(', ')}` : '') +
        (notFoundSelectors.length ? ` · 셀렉터 없음: ${notFoundSelectors.map((k) => KB_FIELD_LABEL[k]).join(', ')}` : '')
    )
    if (filledFields.length === 0) {
      throw new Error(
        `${insurerName} 고객등록 화면에서 채운 칸이 없습니다 — ${flowFileName} 의 fillCustomer.fields 셀렉터를 확인해 주세요.`
      )
    }
    if (flow.fillCustomer.waitAfterMs) await page.waitForTimeout(flow.fillCustomer.waitAfterMs)
    stepsDone.push('fillCustomer')

    // registerOnly — 동의서 PDF·팩스 발송을 생략하고 바로 최종 제출(사람 확인 게이트)로 간다.
    if (!registerOnlyRun) await collectConsentPdf()

    // 최종 제출 전 확인 — KB 동의 승인이 아직 전이면(승인 대기 문구·요소) 제출하지 않고 승인 대기로 끝낸다.
    const readyToSave = async (): Promise<void> => {
      if (config.dryRun) return
      const situation = '고객정보를 넣은 뒤 [저장]을 누르기 전에 안내창이 떴습니다.'
      if (await clearNotices(situation)) {
        // 안내창을 닫으면서 칸이 비워졌으면 한 번만 다시 넣는다.
        for (const key of [...filledFields, ...keptFields]) {
          const found = await findVisible(page, flow.fillCustomer.fields[key]!, {
            frameUrlIncludes: flow.fillCustomer.frameUrlIncludes,
            timeoutMs: 4000
          })
          if (!found || (await found.locator.inputValue().catch(() => 'x')) !== '') continue
          logger.warn(`${insurerName} 안내창을 닫은 뒤 ${KB_FIELD_LABEL[key]} 칸이 비어 다시 넣습니다.`)
          await found.locator.fill(values[key] ?? '')
          await found.locator.blur?.().catch(() => undefined)
          // 주민번호를 다시 넣으면 고객을 다시 조회하면서 나머지 칸이 비워질 수 있다.
          if (key === 'rrnFull') await settle(page, net)
        }
        await settle(page, net)
        await clearNotices(situation)
      }
      // 넣은 칸이 비어 있는 채로 저장하지 않는다.
      const emptied: string[] = []
      for (const key of [...filledFields, ...keptFields]) {
        const found = await findVisible(page, flow.fillCustomer.fields[key]!, {
          frameUrlIncludes: flow.fillCustomer.frameUrlIncludes,
          timeoutMs: 4000
        })
        const shown = await found?.locator.inputValue?.().catch(() => undefined)
        if (shown === '') emptied.push(KB_FIELD_LABEL[key])
      }
      if (emptied.length) throw new Error(`${insurerName} ${emptied.join(', ')} 칸이 비어 있어 [저장]을 누르지 않았습니다.`)
      const left = await screenHelp.top()
      if (left && !left.form && isConsentPendingMessage(left.text)) {
        throw new KbConsentPendingError(`KB 동의 승인 대기 — ${left.text.slice(0, 160)}`)
      }
      if (needsPerson) throw new Error(`${insurerName} 안내창 때문에 [저장]을 누르지 않았습니다 — ${screenHelp.lastReason}`)
    }
    /** 창을 닫지 않고 AI 가 그 자리에서 빈칸을 채운다. 고객 정보와 맞는 것까지 확인되면 true. */
    const aiTrail: string[] = []
    let addressChosen = false
    let toCheck: KbRunCustomer = customer
    const solveWithAi = async (situation: string): Promise<boolean> => {
      if ((config.dryRun && !input.practice) || !input.formHelper) return false
      logger.info(`${insurerName} 막힌 곳을 AI 가 이어서 채웁니다.`)
      const r = await solveRegisterForm({
        page,
        frames: () => candidateFrames(page, flow.fillCustomer.frameUrlIncludes),
        helper: input.formHelper,
        insurerName,
        customer: toCheck,
        privateWords: [customer.name, customer.address ?? '', ...String(customer.address ?? '').split(/[\s,()]+/), streetName, addressParts?.building ?? ''].filter((w): w is string => Boolean(w)),
        situation: hidePrivate(situation),
        addressChosen,
        settle: () => settle(page, net),
        say: (level, message) => logger[level](`${insurerName} ${hidePrivate(message)}`)
      })
      addressChosen = r.addressChosen
      aiTrail.push(...r.trail, r.ok ? 'AI: 다 채움' : `AI: 멈춤 — ${r.reason}`)
      return r.ok
    }
    /** 저장 전에 화면의 값이 이 고객 것인지 한 번 더 본다. 다르면 AI 가 고치고, 그래도 다르면 저장하지 않는다. */
    const verifyForm = async (): Promise<void> => {
      const read = async (): Promise<string[] | null> => {
        const items = await readRegisterForm(candidateFrames(page, flow.fillCustomer.frameUrlIncludes))
        return items && checkRegisterForm(items, toCheck, addressChosen).filter((w) => !w.startsWith('빈칸'))
      }
      const wrong = await read()
      if (!wrong) throw new KbFormStopError('저장하기 전에 고객 정보 창을 읽지 못했습니다')
      if (wrong.length === 0 || (await solveWithAi(`저장하기 전에 보니 고객 정보와 맞지 않습니다: ${wrong.join(', ')}`))) return
      throw new KbFormStopError(`화면의 칸(${wrong.join('·')})이 고객 정보와 달라 저장하지 않았습니다`, `${aiReport()}${await describeScreen(candidateFrames(page), { street: streetName, hide: hidePrivate }).catch(() => '')}`)
    }
    const aiReport = (): string => (aiTrail.length ? `# AI가 한 일\n${aiTrail.map(hidePrivate).join('\n')}\n` : '')
    await checkPendingConsent()
    await readyToSave()
    if (flow.fillCustomer.kbAddressJob) {
      const common = {
        page,
        frames: () => candidateFrames(page, flow.fillCustomer.frameUrlIncludes),
        settle: () => settle(page, net),
        clear: () => clearNotices('주소를 고른 뒤 안내창이 떴습니다.'),
        hide: hidePrivate
      }
      // 한 곳에서 막혀도 나머지까지 해 보고 한꺼번에 알린다. 하나라도 막히면 저장하지 않는다.
      const stops: string[] = []
      const reports: string[] = []
      const attempt = async (what: string, run: () => Promise<'filled' | 'kept'>): Promise<void> => {
        try {
          logger.info(`${insurerName} ${what} — ${(await run()) === 'filled' ? '넣었습니다' : '이미 있어 그대로 둡니다'}.`)
        } catch (e) {
          const why = e instanceof KbFormStopError ? e.screenReason : `${what} 단계 오류: ${briefScreenError(e instanceof Error ? e.message : String(e))}`
          logger.warn(`${insurerName} ${what} — ${hidePrivate(why)}`)
          stops.push(why)
          reports.push(`# ${what}\n${await describeScreen(candidateFrames(page), { street: streetName, hide: hidePrivate, main: reports.length === 0 })}${e instanceof KbFormStopError && e.screenReport ? `\n## 직업 창\n${e.screenReport}` : ''}`)
        }
      }
      const choices = (): Promise<'filled' | 'kept'> => fillKbChoices({ ...common, phonePrefix: values.phone1 ?? '' })
      await attempt('휴대폰 앞자리·취득경로', choices)
      await attempt('주소', async () => {
        const done = await fillKbAddress({ ...common, address: customer.address })
        // 이미 KB 에 있는 고객의 주소는 바꾸지 않으므로 저장 전에도 맞춰 보지 않는다.
        if (done === 'kept') toCheck = { ...customer, address: null }
        addressChosen = true
        return done
      })
      if (!stops.length) await readyToSave()
      await attempt('직업', () => fillKbJob({ ...common, job: customer.job, insurerJob: customer.insurerJob, onSimilar: (name) => logger.warn(`${insurerName} 직업 — 똑같은 이름이 없어 비슷한 '${name}'(으)로 넣습니다. 설계할 때 고쳐 주세요.`) }))
      // 주소·직업을 넣는 동안 다시 비워졌을 수 있다.
      if (!stops.length) await attempt('휴대폰 앞자리·취득경로', choices)
      if (stops.length) {
        const why = stops.map((s, i) => (stops.length > 1 ? `${i + 1}) ${s}` : s)).join(' ')
        if (!(await solveWithAi(why))) {
          const last = aiTrail.length ? `${why} · ${aiTrail[aiTrail.length - 1]}` : why
          throw new KbFormStopError(last, `${aiReport()}${reports.join('\n')}`)
        }
      }
      await readyToSave()
      await checkPendingConsent()
      if (!config.dryRun || input.practice) await verifyForm()
      input.practice?.(`[연습] 저장 직전까지 됐습니다. 이름·주민번호·휴대폰·주소·직업이 맞는 것을 확인했습니다.\n${aiReport()}${await describeScreen(candidateFrames(page), { street: streetName, hide: hidePrivate }).catch(() => '')}`)
    }

    // ── 6) submit (DRY_RUN 이면 절대 클릭하지 않음 · RegisterConfirm 이면 Enter 확인 뒤에만) ───
    const submitOnce = (): Promise<KbSessionResult> => finishSubmit({
      page,
      flow,
      config,
      logger,
      insurerName,
      flowFileName,
      registerOnly: registerOnlyRun,
      confirmSubmit: input.confirmSubmit,
      checkPending: checkPendingConsent,
      dialogs,
      hideName,
      help: screenHelp,
      net,
      stepsDone,
      rawPdfPath: resolvedPdfPath,
      proceed,
      submitted: false,
      submitSkipped: false,
      filledFields,
      missingValueFields,
      notFoundSelectors
    })
    for (let round = 1; ; round += 1) {
      try {
        return await submitOnce()
      } catch (e) {
        // 저장 요청이 서버로 나가지 않은 것이 분명할 때만 고쳐서 다시 저장한다 — 중복 등록이 생기지 않는다.
        const notSaved = (e as { notSaved?: string }).notSaved
        if (!notSaved || round >= 4 || !(await solveWithAi(`[저장]을 눌렀지만 저장되지 않았습니다. 화면 안내: ${notSaved}`))) {
          if (notSaved && aiTrail.length) Object.assign(e as Error, { screenReport: `${aiReport()}${await describeScreen(candidateFrames(page), { street: streetName, hide: hidePrivate }).catch(() => '')}` })
          throw e
        }
      }
    }
  } catch (e) {
    // 화면에 무엇이 떠 있었는지를 앱 메모에 남긴다.
    if (e instanceof Error && help) {
      const reason = (e as KbSubmitUnconfirmedError).screenReason || help.lastReason || (e instanceof KbSubmitUnconfirmedError ? '' : hidePrivate(briefScreenError(e.message)))
      const full = [reason, help.trail && `본 안내창: ${help.trail}`].filter(Boolean).join(' · ')
      const screenReport = (e as KbFormStopError).screenReport || (openContext && !(e instanceof KbConsentPendingError) ? await describeScreen(openContext.pages().flatMap((p) => p.frames()), { street: streetName, hide: hidePrivate }).catch(() => '') : '')
      Object.assign(e, { ...(full ? { screenReason: full } : {}), ...(screenReport ? { screenReport } : {}) })
    }
    throw e
  } finally {
    await context.close().catch(() => undefined)
    openContext = null
    sessionOpen = false
  }
}

interface NetWatch {
  /** 지금까지 서버로 보낸 요청(POST) 수 */
  posts: number
  /** 아직 답을 기다리는 요청 */
  open: Set<unknown>
}

/** 고객 조회처럼 화면이 하던 일이 끝날 때까지 기다린다(최대 30초). */
async function settle(page: Page, net: NetWatch): Promise<void> {
  const deadline = Date.now() + 30_000
  let quietSince = Date.now()
  while (Date.now() < deadline) {
    if (net.open.size > 0 || (await isScreenLoading(page))) quietSince = Date.now()
    else if (Date.now() - quietSince >= 1000) return
    await sleep(200)
  }
}

/** [저장] 뒤 아무 안내가 없을 때 AI 를 부르기까지 · 저장 요청이 안 나갔는지 확인하기까지 기다리는 시간 */
const SUBMIT_QUIET_MS = 6000
/** [출력] 뒤 동의서 창이 뜨기를 기다리는 시간 — 보통 몇 초면 뜬다. */
const CONSENT_WINDOW_WAIT_MS = 3 * 60_000

/** 보험사 서약서처럼 사람이 직접 해야 하는 화면을 기다리는 시간 */
const PERSON_WAIT_MS = 10 * 60_000
/** '정보를 변경하였습니다' 뒤에 다른 안내가 뜨는지 지켜보는 시간 */
const UPDATED_QUIET_MS = 4000
/** [저장] 뒤 결과를 기다리는 최대 시간(AI 판단 포함) */
const SUBMIT_MAX_MS = 100_000

/** 저장했더니 고칠 것이 없다는 답 — KB 고객번호가 이미 있던 고객에게만 쓴다 */
export function isAlreadyRegisteredMessage(text: string): boolean {
  return text.length <= 60 && /(수정|변경)된\s*(정보|내용|사항|데이터)(가|이)?\s*없습니다/.test(text)
}

/** 이미 있던 고객의 정보를 KB 가 바꿨다는 답 — 뒤에 '우편물 수령처를 확인하라'는 당부가 붙어도 저장된 것이다 */
export function isCustomerUpdatedMessage(text: string): boolean {
  return /^\s*(고객\s*|자택\s*|직장\s*)?(주소\s*)?(정보|주소)(를|가)?\s*(변경|수정)(하였|했|되었|됐)습니다/.test(text) && !/않|못|실패|오류|불가/.test(text)
}

async function finishSubmit(args: {
  page: Page
  flow: KbFlow
  config: WorkerConfig
  logger: Logger
  insurerName: string
  flowFileName: string
  registerOnly?: boolean
  confirmSubmit?: () => Promise<boolean>
  /** registerOnly — KB 승인 전이면 KbConsentPendingError 를 던지는 확인 함수 */
  checkPending?: () => Promise<void>
  /** 지금까지 뜬 알림창 문구 — 제출 뒤에 새로 뜬 것만 결과로 본다 */
  dialogs?: string[]
  hideName?: (s: string) => string
  help: KbScreenHelp
  net: NetWatch
  stepsDone: string[]
  rawPdfPath: string
  proceed: boolean
  submitted: boolean
  submitSkipped: boolean
  filledFields: KbFieldKey[]
  missingValueFields: KbFieldKey[]
  notFoundSelectors: KbFieldKey[]
}): Promise<KbSessionResult> {
  const {
    page,
    flow,
    config,
    logger,
    insurerName,
    flowFileName,
    registerOnly = false,
    confirmSubmit,
    checkPending,
    dialogs = [],
    hideName = (s) => s,
    help,
    net,
    stepsDone,
    rawPdfPath,
    proceed,
    filledFields,
    missingValueFields,
    notFoundSelectors
  } = args
  let submitted = args.submitted
  let submitSkipped = args.submitSkipped

  if (!shouldClickSubmit(config.dryRun)) {
    logger.info(`[DRY_RUN] ${insurerName} 최종 등록/제출 클릭을 생략했습니다 — 실제 제출하지 않았습니다.`)
    submitSkipped = true
  } else if (!proceed) {
    logger.warn(`동의서 채움·검증이 실패해 ${insurerName} 최종 제출을 건너뜁니다.`)
  } else {
    // 사람 확인 게이트(REGISTER_CONFIRM_BEFORE_SUBMIT, 기본 true) —
    // 고객정보를 KB 화면에 다 채운 뒤 KB 창과 cmd 창에 안내를 띄우고, Enter 를 눌렀을 때만 제출한다.
    if (config.registerConfirmBeforeSubmit) {
      try {
        await page.bringToFront?.()
      } catch {
        /* 창 앞으로 못 가져와도 계속 */
      }
      logger.info(`▶ ${insurerName} 고객정보를 모두 채웠습니다. KB 화면을 확인한 뒤 ${REGISTER_CONFIRM_PROMPT}`)
      await showConfirmBanner(page, REGISTER_CONFIRM_PROMPT)
      const confirmed = confirmSubmit ? await confirmSubmit() : await waitForEnterConfirmation(REGISTER_CONFIRM_PROMPT)
      await clearConfirmBanner(page)
      if (!confirmed) {
        throw new Error(`사람 확인이 취소되어 ${insurerName} 최종 등록/제출을 하지 않았습니다(상태 유지).`)
      }
      logger.info(`${insurerName} 사람 확인 완료 — 최종 등록/제출을 진행합니다.`)
    }
    const submitBtn = await findVisible(page, flow.submit.click, {
      frameUrlIncludes: flow.submit.frameUrlIncludes,
      timeoutMs: flow.submit.timeoutMs ?? 10000,
      waitLoading: true
    })
    if (!submitBtn) {
      await checkPending?.()
      throw new Error(`최종 등록/제출 버튼을 찾지 못했습니다 — ${flowFileName} 의 submit.click 을 확인해 주세요.`)
    }
    const dialogMark = dialogs.length
    let completed: string | null = null
    let lastMessage = ''
    let boxClicked = false
    let boxPresses = 0
    let saveAnswered = false
    /** 저장 뒤 뜬 안내를 순서대로 — 메모에 남겨 어디서 멈췄는지 알 수 있게 한다 */
    const story: string[] = []
    const tell = (text: string): void => {
      if (text && story[story.length - 1] !== text) story.push(text)
    }
    const numberBefore = await hasKbCustomerNo(page)
    const shown = new Set<string>()
    // 저장 전부터 떠 있던 창의 글자는 저장 결과로 보지 않는다.
    const before = await help.top()
    if (before && !before.form) shown.add(before.text)
    const postsBefore = net.posts
    await clickWhenLoaded(submitBtn.locator, { onWaiting: () => logger.info(`${insurerName} 화면이 로딩 중입니다 — 끝날 때까지 기다립니다.`) })
    if (flow.submit.confirm) {
      const c = await findVisible(page, flow.submit.confirm, {
        frameUrlIncludes: flow.submit.frameUrlIncludes,
        timeoutMs: 2000
      })
      if (c) {
        // [확인]을 누르면 문구가 사라지므로 먼저 읽는다 — 승인 전 거절이면 완료로 치지 않고 승인 대기로 끝낸다.
        await checkPending?.()
        const first = await readKbMessage(page, flow.submit.confirm, flow.submit.frameUrlIncludes)
        if (first?.text) {
          lastMessage = hideName(first.text)
          shown.add(lastMessage)
          tell(lastMessage)
          saveAnswered = classifySubmitMessage(first.text) === 'question'
          logger.info(`${insurerName} 안내 — ${lastMessage}`)
          if (classifySubmitMessage(first.text) === 'success') completed = lastMessage
        }
        // 이미 제출한 뒤라 상자를 못 닫아도 오류로 끝내지 않는다 — 완료 여부는 아래에서 따로 확인한다.
        if (!asksToContactCustomer(first?.text ?? '')) await clickWhenLoaded(c.locator).catch(() => undefined)
        boxClicked = true
      }
    }
    if (flow.submit.waitAfterMs) await page.waitForTimeout(flow.submit.waitAfterMs)
    if (flow.submit.successWait) {
      const ok = await waitForAnySelector(page, flow.submit.successWait, {
        frameUrlIncludes: flow.submit.frameUrlIncludes,
        timeoutMs: 20000
      })
      if (!ok) {
        await checkPending?.()
        throw new KbSubmitUnconfirmedError(
          `${insurerName} 최종 제출 뒤 완료 표시(submit.successWait)가 보이지 않습니다. ${insurerName} 화면에서 접수 여부를 직접 확인해 주세요.`
        )
      }
    } else {
      // 완료 표시(successWait) 설정이 없으면 보험사가 띄운 완료 안내 문구가 있어야만 완료로 본다.
      const startedAt = Date.now()
      let deadline = startedAt + (flow.submit.timeoutMs ?? 20000)
      let savedAgain = false
      let updatedAt = 0
      let nextAskAt = startedAt + SUBMIT_QUIET_MS
      for (;;) {
        if (completed) break
        await checkPending?.()
        const box = await readKbMessage(page, flow.submit.confirm, flow.submit.frameUrlIncludes)
        for (const text of [...dialogs.slice(dialogMark), box?.text ? hideName(box.text) : '']) {
          if (!text) continue
          if (!shown.has(text)) logger.info(`${insurerName} 안내 — ${text}`)
          shown.add(text)
          tell(text)
          lastMessage = text
          if (classifySubmitMessage(text) === 'success') completed = text
        }
        // KB 는 저장하면서 안내를 여러 번 띄운다. 첫 상자와 [확인] 하나뿐인 안내는 닫아야 다음으로 넘어간다.
        // 고르는 상자는 '저장할까요'만 한 번 [확인], 다른 화면으로 가자는 물음은 [아니오]. 나머지는 읽기만 한다.
        // 고객에게 연락이 가는 창은 어떤 경우에도 누르지 않는다.
        if (!completed && box && boxPresses < 8 && !asksToContactCustomer(box.text)) {
          const buttons = boxClicked ? await boxButtons(box.confirm) : 'only'
          const question = classifySubmitMessage(box.text) === 'question'
          const saveAsk = !saveAnswered && Boolean(saveQuestionConfirm({ form: false, text: box.text, items: [{ ref: 0, text: '확인', id: '', href: '' }] }))
          if (!boxClicked || (buttons === 'only' && !question) || saveAsk) {
            if (question) saveAnswered = true
            boxClicked = true
            boxPresses += 1
            await press(box.confirm)
            deadline = Math.max(deadline, Date.now() + (flow.submit.timeoutMs ?? 15_000))
            nextAskAt = Date.now() + SUBMIT_QUIET_MS
          } else if (buttons === 'no' && /이동/.test(box.text)) {
            boxPresses += 1
            for (const frame of candidateFrames(page)) {
              const no = frame.locator('[data-sj-box-no="1"]').first()
              if (await no.isVisible().catch(() => false)) await press(no)
            }
            deadline = Math.max(deadline, Date.now() + (flow.submit.timeoutMs ?? 15_000))
          }
        }
        // 저장 전에 화면 값이 고객 정보와 같은 것을 확인했으므로, 바뀐 것이 없다는 답은 이미 등록돼 있다는 뜻이다.
        const already = completed || numberBefore !== true ? undefined : [...shown].find(isAlreadyRegisteredMessage)
        if (already) {
          completed = already
          logger.info(`${insurerName} 이미 같은 내용으로 등록된 고객입니다 — 등록 완료로 봅니다.`)
        }
        // 정보를 바꿨다는 답 뒤로 다른 안내(거절 등)가 없을 때만 저장된 것으로 본다.
        if (!completed && !box && numberBefore === true && net.posts > postsBefore && isCustomerUpdatedMessage(lastMessage)) {
          updatedAt ||= Date.now()
          deadline = Math.max(deadline, updatedAt + UPDATED_QUIET_MS + 2000)
          if (Date.now() - updatedAt >= UPDATED_QUIET_MS && !(await readKbMessage(page, flow.submit.confirm, flow.submit.frameUrlIncludes))) {
            completed = lastMessage
            logger.info(`${insurerName} 기존 고객의 정보를 바꾼 것을 확인했습니다 — 등록 완료로 봅니다.`)
          }
        } else updatedAt = 0
        // 비어 있던 KB 고객번호가 저장 뒤에 생겼으면 등록된 것이다.
        if (!completed && numberBefore === false && net.posts > postsBefore && (await hasKbCustomerNo(page))) {
          completed = 'KB 고객번호가 생겼습니다'
          logger.info(`${insurerName} 고객번호가 새로 생겨 등록된 것을 확인했습니다.`)
        }
        // 워커가 아는 모양이 아닌 안내창 — 글자를 직접 읽어 같은 규칙으로 판단한다.
        const top = completed || box ? null : await help.top()
        if (top && !top.form && !shown.has(top.text)) {
          shown.add(top.text)
          tell(top.text)
          lastMessage = top.text
          logger.info(`${insurerName} 안내 — ${top.text.slice(0, 200)}`)
          const kind = classifySubmitMessage(top.text)
          if (kind === 'pending') throw new KbConsentPendingError(`KB 동의 승인 대기 — ${top.text.slice(0, 160)}`)
          if (kind === 'success' && top.text.length <= 200) completed = top.text
          const yes = completed || boxClicked ? null : saveQuestionConfirm(top)
          if (yes) {
            boxClicked = true
            await help.clickItem(top, yes)
            nextAskAt = Date.now() + SUBMIT_QUIET_MS
          }
          const no = completed ? null : declineContactButton(top)
          if (no && (await help.clickItem(top, no))) {
            tell('[아니오] 누름(고객에게 문자 안 보냄)')
            logger.info(`${insurerName} 고객에게 문자를 보낼지 묻는 창 — [아니오]를 눌렀습니다.`)
            deadline = Math.max(deadline, Date.now() + (flow.submit.timeoutMs ?? 15_000))
            nextAskAt = Date.now() + SUBMIT_QUIET_MS
          }
        }
        // [저장]을 눌렀는데 서버로 나간 요청이 하나도 없으면 저장되지 않은 것이다 — 이때만 한 번 더 누른다.
        const unsent = postsBefore > 0 && net.posts === postsBefore
        if (!completed && !box && top?.form && unsent && !savedAgain && dialogs.length === dialogMark && Date.now() - startedAt >= SUBMIT_QUIET_MS) {
          savedAgain = true
          saveAnswered = false
          logger.warn(`${insurerName} [저장]이 화면에서 처리되지 않아(나간 요청 없음) 한 번 더 누릅니다.`)
          await settle(page, net)
          if (net.posts === postsBefore) await clickWhenLoaded(submitBtn.locator).catch(() => undefined)
          deadline = Math.max(deadline, Date.now() + 15_000)
          nextAskAt = Date.now() + SUBMIT_QUIET_MS
        } else if (!completed && !box && top && Date.now() >= nextAskAt && Date.now() - startedAt < SUBMIT_MAX_MS) {
          const result = await help.step(
            top.form
              ? '[저장]을 눌렀지만 완료 안내가 없고 고객정보 화면이 그대로입니다. 비어 있거나 잘못된 칸이 있는지 읽고 알려 주세요.'
              : '[저장]을 누른 뒤 안내창이 떴습니다. 저장이 됐는지, 사람이 할 일이 있는지 읽어 주세요.'
          )
          nextAskAt = Date.now() + (result.kind === 'person' || result.kind === 'none' ? SUBMIT_MAX_MS : 4000)
          if (result.kind === 'clicked' || result.kind === 'wait') deadline = Math.max(deadline, Date.now() + 10_000)
          if (result.kind === 'person') deadline = Math.min(deadline, Date.now() + 5000)
        }
        if (completed || Date.now() >= deadline) break
        await new Promise((r) => setTimeout(r, 500))
      }
      if (!completed) {
        logger.warn(`${insurerName} [저장] 뒤 서버로 나간 요청 ${net.posts - postsBefore}건`)
        // 빈칸을 채우라는 안내만 뜨고 서버로 나간 것이 없으면 저장되지 않은 것이 분명하다.
        if (net.posts === postsBefore && /(선택|입력)\s*(을|를)?\s*(해|하)\s*(주|십|세)/.test(lastMessage) && numberBefore !== true) {
          throw Object.assign(new Error(`${insurerName} 저장되지 않았습니다 — ${lastMessage.slice(0, 160)}`), { screenReason: `저장되지 않았습니다. KB 안내: ${lastMessage.slice(0, 160)}`, notSaved: lastMessage.slice(0, 160) })
        }
        throw new KbSubmitUnconfirmedError(
          `${insurerName} 최종 제출 뒤 완료 안내를 확인하지 못했습니다${lastMessage ? `(마지막 안내: ${lastMessage.slice(0, 120)})` : ''}. ` +
            `${insurerName} 화면에서 등록 여부를 직접 확인해 주세요.`,
          story.length > 1 || numberBefore !== null
            ? [story.map((t) => t.slice(0, 160)).join(' → '), help.lastReason, `저장 전 고객번호 ${numberBefore === null ? '칸 없음' : numberBefore ? '있음' : '비어 있음'}`, `보낸 요청 ${net.posts - postsBefore}건`]
                .filter(Boolean)
                .join(' · ')
            : help.lastReason || lastMessage
        )
      }
    }
    submitted = true
    stepsDone.push('submit')
    logger.info(`${insurerName} 고객등록 최종 제출 완료`)
  }
  return {
    consentOnly: false,
    registerOnly,
    rawPdfPath,
    submitted,
    submitSkipped,
    filledFields,
    missingValueFields,
    notFoundSelectors,
    otpReceived: true,
    stepsDone
  }
}

/** 기존 KB 단일 보험사 호환 래퍼 — KB 기본 포털·env 이름으로 runRegistrationSession 을 호출한다. */
export async function runKbSession(input: KbSessionInput): Promise<KbSessionResult> {
  const { config } = input
  return runRegistrationSession({
    insurer: {
      key: 'kb손해',
      slug: 'kb',
      name: 'KB손해보험',
      loginId: config.loginId,
      loginPassword: config.loginPassword,
      loginBirth: config.loginBirth,
      loginIdEnv: 'KB_LOGIN_ID',
      loginPasswordEnv: 'KB_LOGIN_PASSWORD',
      loginBirthEnv: 'KB_LOGIN_BIRTH',
      portalUrl: '',
      flowPath: config.flowPath
    },
    flow: input.flow,
    flowFileName: 'kb-flow.json',
    config: input.config,
    customer: input.customer,
    otpProvider: input.otpProvider,
    logger: input.logger,
    beforeSubmit: input.beforeSubmit,
    registerOnly: input.registerOnly,
    confirmSubmit: input.confirmSubmit
  })
}
