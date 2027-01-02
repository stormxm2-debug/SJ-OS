/**
 * KB 동의서 팩스 접수 → 승인 대기 → 고객등록(전산입력) 원패스 자동화 테스트.
 * 실행: node --test test/kbAutoRegisterAfterFax.test.mjs
 *
 * 검증 범위:
 *  1) KB_AUTO_REGISTER_AFTER_FAX 기본 ON · 명시적 false 면 예전 수동 게이트 유지
 *  2) 팩스 성공 → 즉시(0초) 첫 확인 예약 → 승인 대기(재시도) 백오프 90초 → 2분 → 5분 … → registerOnly 스스로 완료
 *  3) 팩스 재발송 0 — 자동 시도는 동의서 출력(#dlBtn)·팩스 발송 함수를 절대 다시 부르지 않는다
 *  4) 최대 대기(KB_AUTO_REGISTER_MAX_WAIT_MIN) 만료 → 자동 재시도 종료 + 수동 재시도 안내 메모
 *  5) 되돌릴 수 없는 오류 → 종료 + 수동 재시도 안내 메모 (반복 없음)
 *  6) [KB 승인됨 · 고객등록 진행](register_requested_at) → 백오프를 건너뛰고 즉시 시도
 *  7) DRY_RUN=true → 예정 로그만, KB 포털·상태·메모 아무것도 건드리지 않음
 *  8) 승인 대기 감지 — 알림창 문구(dialog)·화면 요소(autoRegister.pendingSelector)
 *  9) 재시도 상태 파일 저장 · 재시작 이어서 세기 · 깨진 파일에 안전
 * 10) 제출 뒤 KB 안내 상자 문구 확인 — 승인 전 거절·모르는 문구를 완료로 표시하지 않음
 * 11) 인증번호 지연은 중단하지 않고 다시 시도 · 다시 서명하면 워커 재시작 없이 다시 처리
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, symlink, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const bundled = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/config.ts'
      export * from './workers/kb-automation/src/autoRegister.ts'
      export * from './workers/kb-automation/src/kbFlow.ts'
      export * from './workers/kb-automation/src/kbRunner.ts'
      export * from './workers/kb-automation/src/logger.ts'
      export { createSjClient } from './workers/kb-automation/src/sjClient.ts'
      export { isUnder14 } from './src/renderer/src/services/insurance-claim/registrationPreConsent.ts'
      export { parseCliArgs, processRegistration, runOnce, handleAutoRegisterRow } from './workers/kb-automation/src/index.ts'
      export { REGISTRATION_CONSENT_SLOTS } from './src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  },
  plugins: [
    {
      // Playwright 는 단위 테스트에서 브라우저를 띄우지 않는다 — fake chrome 으로 바꿔 끼운다.
      name: 'stub-playwright',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'playwright-stub', namespace: 'pwstub' }))
        b.onLoad({ filter: /.*/, namespace: 'pwstub' }, () => ({
          contents:
            'export const chromium = { launchPersistentContext: async (d, o) => { if (globalThis.__sjKbFakeChrome) return globalThis.__sjKbFakeChrome(d, o); throw new Error("playwright stub: 브라우저 실행 안 함") } }; export default {}',
          loader: 'js'
        }))
      }
    },
    {
      name: 'stub-pdffill',
      setup(b) {
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'pdfFill-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const fillPdf = async () => { throw new Error("stub fillPdf") }',
          loader: 'js'
        }))
      }
    }
  ]
})
const bundleDir = await mkdtemp(join(tmpdir(), 'sj-kb-autoreg-'))
// 아이 동의서 확인은 pdfjs-dist 를 실행할 때 불러온다
await symlink(resolve(import.meta.dirname, '../node_modules'), join(bundleDir, 'node_modules'), 'junction')
const bundleFile = join(bundleDir, 'mod.mjs')
await writeFile(bundleFile, bundled.outputFiles[0].text, 'utf8')
const mod = await import(bundleFile)

const {
  loadConfig,
  describeConfig,
  createLogger,
  createAutoRegisterTracker,
  autoRegisterDoneMemo,
  autoRegisterPendingMemo,
  autoRegisterExhaustedMemo,
  autoRegisterOtpRetryMemo,
  portalRetryMemo,
  autoRegisterUnconfirmedMemo,
  blocksRegisterResubmit,
  createSjClient,
  classifySubmitMessage,
  formatHHmm,
  isConsentPendingMessage,
  isConsentPendingFailure,
  KbConsentPendingError,
  AUTO_REGISTER_DEFAULT_BACKOFF_SEC,
  AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN,
  AUTO_REGISTER_STATE_FILE,
  parseAutoRegisterBackoffSec,
  parseKbFlow,
  validateKbFlow,
  runRegistrationSession,
  parseCliArgs,
  processRegistration,
  runOnce,
  REGISTRATION_CONSENT_SLOTS
} = mod

const FONT_PATH = resolve(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf')
const SIG_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const KB_TEST_INSURER = {
  key: 'kb손해',
  slug: 'kb',
  name: 'KB손해보험',
  loginId: 'kb-id',
  loginPassword: 'kb-pw',
  loginBirth: '900101',
  loginIdEnv: 'KB_LOGIN_ID',
  loginPasswordEnv: 'KB_LOGIN_PASSWORD',
  loginBirthEnv: 'KB_LOGIN_BIRTH',
  portalUrl: '',
  flowPath: join(bundleDir, 'kb-flow.json')
}

const KB_TEST_CUSTOMER = {
  name: '홍길동',
  rrn: '9001011234567',
  phone: '01012345678',
  address: '광주광역시 광산구 시험로 1'
}

/** 실제 kb-flow.json 모양 — 동의서 먼저(beforeRegister) 흐름 + 고객등록 단계(registerOnly 로 재사용). */
const KB_FULL_FLOW = {
  version: 1,
  portalUrl: 'https://kb.example.invalid/portal',
  login: { id: '#loginId', password: '#loginPw', submit: '#loginBtn', successWait: '#mainMenu' },
  otp: { requestButton: '#otpReq', input: '#otpInput', submit: '#otpBtn' },
  openCustomerRegister: { click: '#openRegister', waitFor: '#registerForm' },
  fillCustomer: {
    fields: { name: '#custName', rrnFull: '#custRrn', phone: '#custPhone' }
  },
  downloadConsentPdf: { click: '#dlBtn', beforeRegister: true },
  submit: { click: '#submitBtn', confirm: '#submitConfirm', successWait: '#doneMsg' }
}

function kbWorkerCfg(overrides = {}) {
  return {
    faxMode: 'solapi',
    enfax: {
      loginId: '',
      loginPassword: '',
      senderNumber: '031-601-8448',
      chromeProfileDir: join(bundleDir, 'enfax-profile'),
      confirmBeforeSend: true
    },
    supabaseUrl: 'https://example.invalid',
    supabaseAnonKey: 'anon',
    staffPhone: '',
    staffEmail: '',
    staffPassword: '',
    dryRun: false,
    registerOnly: false,
    autoRegisterAfterFax: true,
    autoRegisterMaxWaitMin: 120,
    autoRegisterBackoffSec: [0, 90, 120, 300, 600, 1200, 1800, 3600],
    autoRegisterStatePath: null,
    registerConfirmBeforeSubmit: true,
    workerName: 'TEST-PC',
    pollIntervalMs: 15000,
    otpTimeoutMs: 1000,
    otpPollMs: 50,
    downloadDir: join(bundleDir, 'kb-downloads'),
    outDir: join(bundleDir, 'kb-out'),
    logDir: join(bundleDir, 'kb-logs'),
    flowPath: join(bundleDir, 'kb-flow.json'),
    profileDir: join(bundleDir, 'kb-chrome-profile'),
    autoSavePdf: false,
    browserChannel: 'chrome',
    headless: false,
    loginId: 'kb-id',
    loginPassword: 'kb-pw',
    loginBirth: '900101',
    fontPath: FONT_PATH,
    insurers: [],
    ...overrides
  }
}

/**
 * 가짜 KB 크롬 — 실제 KB 에 접속하지 않고 화면 단계만 기록한다.
 *  · visible(selector): 요소가 보이는지
 *  · onClick(selector, emitDialog): 클릭 직후 알림창(dialog)을 띄울 수 있다
 *  · launches: 크롬(포털 세션)이 열린 횟수 — 0 이면 KB 포털에 전혀 접속하지 않았다
 */
function installFakeKbChrome(opts = {}) {
  const clickLog = []
  const fillLog = []
  const dialogEvents = []
  const dialogHandlers = []
  const launches = []
  // 로딩 막은 떠 있지 않은 화면으로 본다(떠 있으면 워커가 끝날 때까지 기다린다 — kbScreenLoading.test.mjs)
  const visible = (selector) => !/oadingBoxDim/.test(selector) && (opts.visible?.(selector) ?? true)
  const emitDialog = (d) => {
    dialogEvents.push(d.message)
    for (const h of dialogHandlers) {
      h({
        type: () => d.type ?? 'alert',
        message: () => d.message,
        accept: async () => {},
        dismiss: async () => {}
      })
    }
  }
  const frame = {
    name: () => '',
    url: () => opts.url ?? 'https://kb.example.invalid/portal',
    locator: (selector) => {
      const loc = {
        count: async () => (visible(selector) ? 1 : 0),
        isVisible: async () => visible(selector),
        click: async () => {
          clickLog.push(selector)
          opts.onClick?.(selector, emitDialog)
        },
        fill: async (value) => {
          fillLog.push([selector, value])
        },
        innerText: async () => opts.innerText?.(selector) ?? '',
        // 안내 상자 문구 읽기(readKbMessage) — 상자 [확인] 버튼 기준으로 문구를 돌려준다
        evaluate: async (fn) => (String(fn).includes('data-sj-box-no') ? opts.boxButtons?.(selector) : opts.boxText?.(selector)) ?? ''
      }
      loc.first = () => loc
      return loc
    }
  }
  const page = {
    setDefaultTimeout: () => {},
    goto: async () => opts.goto?.(),
    waitForTimeout: async () => {},
    bringToFront: async () => {},
    context: () => context,
    frames: () => [frame],
    evaluate: async () => undefined,
    waitForEvent: async () => null,
    on: () => {}
  }
  const context = {
    pages: () => [page],
    frames: () => [frame],
    on: (ev, cb) => {
      if (ev === 'dialog') dialogHandlers.push(cb)
    },
    close: async () => {}
  }
  globalThis.__sjKbFakeChrome = async () => {
    launches.push(Date.now())
    return context
  }
  return { clickLog, fillLog, dialogEvents, launches, emitDialog, page, context, frame }
}

/** 가짜 SJ 클라이언트 — 네트워크 없이 대기 목록·서명 조회·표시(메모/팩스/완료)만 기록한다. */
function createFakeSj(opts = {}) {
  const calls = {
    sendConsentFaxSolapi: [],
    markConsentFaxed: [],
    markRegistrationNote: [],
    markRegistrationDone: [],
    waitForFreshOtp: 0
  }
  const sj = {
    fetchPendingRegistrationsForInsurer: async () => (typeof opts.regs === 'function' ? opts.regs() : opts.regs ?? []),
    fetchPreConsent: async (reg) => (typeof opts.lookup === 'function' ? opts.lookup(reg) : opts.lookup),
    waitForFreshOtp: async () => {
      calls.waitForFreshOtp += 1
      return opts.otp ? opts.otp(calls.waitForFreshOtp) : { code: '123456' }
    },
    sendConsentFaxSolapi: async (input) => {
      calls.sendConsentFaxSolapi.push(input)
      return opts.faxResult ?? { ok: true, submissionId: 'sub-1', fax: input.fax, target: input.target }
    },
    markConsentFaxed: async (id) => {
      calls.markConsentFaxed.push(id)
      return { ok: true }
    },
    markRegistrationNote: async (id, note) => {
      calls.markRegistrationNote.push({ id, note })
      return { ok: true }
    },
    markRegistrationDone: async (reg, note, key) => {
      calls.markRegistrationDone.push({ id: reg.id, note, key })
      return { ok: true, rowDone: true }
    }
  }
  return { sj, calls }
}

function makeTargets(flow = KB_FULL_FLOW, insurerOverrides = {}) {
  return [
    {
      insurer: {
        ...KB_TEST_INSURER,
        slots: REGISTRATION_CONSENT_SLOTS,
        autoFax: true,
        target: '0505-136-4943',
        ...insurerOverrides
      },
      flow,
      flowFileName: 'kb-flow.json'
    }
  ]
}

function makeCtx({ cfg, sj, targets, now, confirmSubmit, logger }) {
  const lease = {
    begin: async () => true,
    confirm: async () => true,
    end: async () => {}
  }
  return {
    cfg,
    logger: logger ?? createLogger({ prefix: 'T' }),
    sj,
    lease,
    queue: {},
    targets,
    now,
    confirmSubmit
  }
}

async function freshWorkDir(prefix = 'kb-case-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  const downloadDir = join(dir, 'downloads')
  const outDir = join(dir, 'out')
  const logDir = join(dir, 'logs')
  await mkdir(downloadDir, { recursive: true })
  await mkdir(outDir, { recursive: true })
  await mkdir(logDir, { recursive: true })
  return { dir, downloadDir, outDir, logDir, statePath: join(dir, '.kb-auto-register-state.json') }
}

/** KB 동의서 원본 PDF(3쪽 빈 양식) — 동의서 출력 단계가 downloads/ 에서 새 PDF 를 찾는다. */
async function writeRawConsentPdf(downloadDir) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 3; i += 1) doc.addPage([595, 842])
  const bytes = await doc.save()
  await writeFile(join(downloadDir, 'kb-consent-raw-test.pdf'), bytes)
}

/** 오늘 서명한 고객 동의(일괄 서명) — isSignedToday 를 통과한다. */
function freshConsent(signerName = KB_TEST_CUSTOMER.name) {
  return {
    registrationId: 'reg-1',
    signerName,
    agreedItems: [1, 4, 9],
    signatureDataUrl: `data:image/png;base64,${SIG_PNG_B64}`,
    signedAt: new Date().toISOString()
  }
}

function baseReg(overrides = {}) {
  return {
    id: 'reg-auto-1',
    staffId: 'staff-1',
    customerId: 'cust-1',
    customerName: KB_TEST_CUSTOMER.name,
    insurers: ['KB손해보험'],
    status: 'requested',
    requestedAt: new Date().toISOString(),
    customer: { ...KB_TEST_CUSTOMER },
    ...overrides
  }
}

/** 로컬 시각 오늘 04:00 — 테스트 가짜 시계의 기준점. */
function todayAt(hours = 4, minutes = 0) {
  const d = new Date()
  d.setHours(hours, minutes, 0, 0)
  return d
}

const iso = (ms) => new Date(ms).toISOString()

// ═══════════════════════════════════════════════════════════════════
// 1) 설정 — 기본 ON · 명시적 false 면 예전 수동 게이트
// ═══════════════════════════════════════════════════════════════════

test('KB_AUTO_REGISTER_AFTER_FAX — 기본 ON, 명시적 false 면 수동 게이트(구 동작) 유지', () => {
  const baseDir = join(bundleDir, 'cfg-base-autoreg')
  const on = loadConfig({}, { baseDir })
  assert.equal(on.autoRegisterAfterFax, true, '기본값은 원패스 자동 고객등록 ON')
  assert.equal(on.autoRegisterMaxWaitMin, AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN)
  assert.equal(on.autoRegisterMaxWaitMin, 120)
  assert.deepEqual(on.autoRegisterBackoffSec, [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC])
  assert.deepEqual(on.autoRegisterBackoffSec, [600, 300, 600, 600, 1200, 1800, 3600])
  // PC 의 .env 에 예전 기본값이 그대로 남아 있어도 팩스 10분 뒤에 시작한다
  assert.deepEqual(parseAutoRegisterBackoffSec('0,90,120,300,600,1200,1800,3600'), [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC])
  assert.equal(on.autoRegisterStatePath, join(baseDir, AUTO_REGISTER_STATE_FILE))
  assert.match(on.autoRegisterStatePath, /\.kb-auto-register-state\.json$/)

  const off = loadConfig({ KB_AUTO_REGISTER_AFTER_FAX: 'false' }, { baseDir })
  assert.equal(off.autoRegisterAfterFax, false)
  assert.equal(loadConfig({ KB_AUTO_REGISTER_AFTER_FAX: '0' }, { baseDir }).autoRegisterAfterFax, false)
  assert.equal(loadConfig({ KB_AUTO_REGISTER_AFTER_FAX: 'true' }, { baseDir }).autoRegisterAfterFax, true)
  assert.equal(loadConfig({ KB_AUTO_REGISTER_AFTER_FAX: 'yes' }, { baseDir }).autoRegisterAfterFax, true)

  const tuned = loadConfig(
    {
      KB_AUTO_REGISTER_MAX_WAIT_MIN: '45',
      KB_AUTO_REGISTER_BACKOFF_SEC: '30, 60, 120',
      KB_AUTO_REGISTER_STATE_PATH: './logs/auto-state.json'
    },
    { baseDir }
  )
  assert.equal(tuned.autoRegisterMaxWaitMin, 45)
  assert.deepEqual(tuned.autoRegisterBackoffSec, [30, 60, 120])
  assert.equal(tuned.autoRegisterStatePath, join(baseDir, 'logs', 'auto-state.json'))
  // 잘못된 값은 기본값으로 안전하게
  assert.equal(loadConfig({ KB_AUTO_REGISTER_MAX_WAIT_MIN: 'abc' }, { baseDir }).autoRegisterMaxWaitMin, 120)
  assert.equal(loadConfig({ KB_AUTO_REGISTER_MAX_WAIT_MIN: '0' }, { baseDir }).autoRegisterMaxWaitMin, 120)
  assert.deepEqual(parseAutoRegisterBackoffSec('a,b'), [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC])
  assert.deepEqual(parseAutoRegisterBackoffSec(''), [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC])
  assert.deepEqual(parseAutoRegisterBackoffSec('0, 90, 120'), [0, 90, 120])
  assert.deepEqual(
    createAutoRegisterTracker({ backoffSec: [0, 90, 120] }).backoffSec,
    [0, 90, 120],
    '첫 간격 0(즉시)도 유효한 값으로 유지한다'
  )
  assert.deepEqual(createAutoRegisterTracker({ backoffSec: [NaN, -1] }).backoffSec, [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC])

  const descOn = describeConfig(on)
  assert.match(descOn, /팩스후자동고객등록=ON/)
  assert.match(descOn, /최대 120분/)
  assert.match(describeConfig(off), /팩스후자동고객등록=OFF/)
})

test('KB_AUTO_REGISTER_AFTER_FAX=false — 승인 대기(faxed) 행은 예전처럼 보류하고 KB 포털에 접속하지 않는다', async () => {
  const w = await freshWorkDir('kb-off-')
  const fake = installFakeKbChrome()
  const t0 = todayAt()
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() } })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: false,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({ cfg, sj, targets: makeTargets(), now: () => new Date(t0.getTime() + 3600_000) })
  const seen = new Set()
  const held = new Map()
  await runOnce(ctx, seen, held)
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 0, '자동 등록 OFF — KB 포털(고객등록)에 접속하지 않는다')
  assert.equal(calls.markRegistrationDone.length, 0)
  assert.equal(calls.markRegistrationNote.length, 0)
  const log = ctx.logger.lines.join('\n')
  assert.match(log, /승인을 기다리는 중입니다/, '예전 수동 게이트 보류 안내가 그대로 나온다')
  assert.equal(log.includes('동의 승인 대기 중 — 재시도'), false, '자동 스케줄 로그가 없다')
  assert.equal(existsSync(w.statePath), false, '상태 파일도 만들지 않는다')
})

test('KB_AUTO_REGISTER_AFTER_FAX=false — 수동 [KB 승인됨 · 고객등록 진행] 요청은 예전 registerOnly 메모로 처리한다', async () => {
  const w = await freshWorkDir('kb-off-manual-')
  const fake = installFakeKbChrome()
  const t0 = todayAt()
  const requestedAt = new Date(t0.getTime() + 60000).toISOString()
  const reg = baseReg({ consentFaxedAt: t0.toISOString(), registerRequestedAt: requestedAt })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'register_only', requestedAt, faxedAt: t0.toISOString() } })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: false,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({ cfg, sj, targets: makeTargets(), now: () => t0, confirmSubmit: async () => true })
  await runOnce(ctx, new Set(), new Map())
  assert.equal(fake.launches.length, 1)
  assert.equal(fake.clickLog.includes('#dlBtn'), false, '동의서 PDF·팩스 단계는 건너뛴다')
  assert.equal(calls.markRegistrationDone.length, 1)
  assert.match(calls.markRegistrationDone[0].note, /registerOnly/)
  assert.equal(calls.markConsentFaxed.length, 0)
})

// ═══════════════════════════════════════════════════════════════════
// 2) 한 바퀴: 팩스 성공 → 즉시(0초) 첫 확인 → 승인 대기 백오프 → 완료 (팩스 재발송 0)
// ═══════════════════════════════════════════════════════════════════

test('원패스 자동 고객등록 — 팩스 성공 → 즉시(0초) 첫 확인 → 승인 대기 백오프 → registerOnly 완료 (팩스 재발송 0)', async () => {
  const w = await freshWorkDir('kb-onepass-')
  await writeRawConsentPdf(w.downloadDir)
  const t0 = todayAt()
  let nowMs = t0.getTime()
  const now = () => new Date(nowMs)

  // 승인 대기 표시(#pendingMsg)는 처음엔 보이고(승인 전) 나중에 꺼진다(승인됨)
  let pendingVisible = true
  const fake = installFakeKbChrome({ visible: (sel) => (sel === '#pendingMsg' ? pendingVisible : true) })

  let lookup = { status: 'ok', consent: freshConsent() }
  const reg = baseReg({ requestedAt: iso(t0.getTime() - 60000) })
  const regs = () => [
    { ...reg, consentFaxedAt: lookup.status === 'ok' ? undefined : t0.toISOString() }
  ]
  const { sj, calls } = createFakeSj({ regs, lookup: () => lookup })
  const cfg = kbWorkerCfg({
    faxMode: 'solapi',
    autoRegisterAfterFax: true,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  let confirmCalls = 0
  const ctx = makeCtx({
    cfg,
    sj,
    targets: makeTargets({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: '#pendingMsg' } }),
    now,
    confirmSubmit: async () => {
      confirmCalls += 1
      return true
    }
  })
  const seen = new Set()
  const held = new Map()

  // ① 동의서 팩스 발송 성공 (동의서 단계)
  await runOnce(ctx, seen, held)
  assert.equal(calls.sendConsentFaxSolapi.length, 1, '동의서 팩스를 1번 보낸다')
  assert.equal(calls.markConsentFaxed.length, 1, '팩스 접수(승인 대기) 표시를 1번 기록한다')
  assert.equal(calls.markRegistrationDone.length, 0, '아직 고객등록은 하지 않는다')
  assert.equal(fake.launches.length, 1)
  assert.ok(
    ctx.logger.lines.some((l) => /동의서 팩스 접수 · 승인 대기 — 팩스 접수 직후 즉시 자동으로 고객등록을 확인합니다\(첫 확인 \d\d:\d\d/.test(l)),
    '팩스 성공 직후 즉시(0초) 첫 자동 확인 예약 로그를 남긴다'
  )
  lookup = { status: 'faxed', faxedAt: t0.toISOString() }

  // ② 팩스 직후(1초) — 첫 자동 시도를 바로 한다. KB 승인 전(화면에 승인 대기 표시) → 실패로 닫지 않고 백오프
  nowMs = t0.getTime() + 1_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 2, '팩스 직후 즉시 첫 자동 고객등록 시도를 한다')
  assert.equal(calls.markRegistrationDone.length, 0, '승인 전이면 완료 처리하지 않는다')
  const firstPendingNext = nowMs + 90_000
  assert.equal(calls.markRegistrationNote.length, 1)
  assert.equal(
    calls.markRegistrationNote[0].note,
    `[KB자동화] 동의 승인 대기 중 (재시도 1회 · 다음 확인 ${formatHHmm(firstPendingNext)})`
  )
  assert.equal(fake.clickLog.includes('#submitBtn'), false, '승인 전에는 최종 [등록/제출]을 누르지 않는다')
  assert.equal(fake.clickLog.filter((s) => s === '#dlBtn').length, 1, '동의서 출력은 팩스 때 딱 1번 — 자동 시도는 다시 뽑지 않는다')
  assert.equal(calls.sendConsentFaxSolapi.length, 1, '팩스를 다시 보내지 않는다(재발송 0)')
  assert.equal(calls.markConsentFaxed.length, 1)
  assert.equal(confirmCalls, 0, '무인(원패스) 자동 시도는 사람 확인 Enter 게이트에서 멈추지 않는다')
  assert.equal(existsSync(w.statePath), true, '재시도 상태를 로컬 JSON 파일에 저장한다')
  const saved1 = JSON.parse(await readFile(w.statePath, 'utf8'))
  assert.equal(saved1.entries['kb손해:reg-auto-1:auto'].attempts, 1)
  assert.equal(saved1.entries['kb손해:reg-auto-1:auto'].nextAttemptAt, iso(firstPendingNext))

  // ③ 다음 확인 시각(90초) 전 — 기다리기만 하고 포털에 접속하지 않는다
  nowMs = t0.getTime() + 30_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 2, '백오프 중에는 포털에 접속하지 않는다')
  assert.equal(calls.markRegistrationNote.length, 1)
  assert.ok(
    ctx.logger.lines.some((l) => l.includes(`다음 자동 확인 ${formatHHmm(firstPendingNext)}`)),
    '다음 자동 확인 시각(HH:mm)을 로그로 안내한다'
  )

  // ④ 90초 뒤 2번째 시도 — 여전히 승인 전 → 다음 간격 2분으로 늘어난다
  nowMs = firstPendingNext + 1000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 3)
  const secondPendingNext = nowMs + 120_000
  assert.equal(calls.markRegistrationNote.length, 2)
  assert.equal(
    calls.markRegistrationNote[1].note,
    `[KB자동화] 동의 승인 대기 중 (재시도 2회 · 다음 확인 ${formatHHmm(secondPendingNext)})`
  )
  assert.equal(calls.markRegistrationDone.length, 0)

  // ⑤ 다음 확인 시각(2분) 전 — 여전히 기다리기만 하고 포털에 접속하지 않는다
  nowMs = firstPendingNext + 1000 + 60_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 3, '2분 간격 중에는 포털에 접속하지 않는다')
  assert.equal(calls.markRegistrationNote.length, 2)

  // ⑥ 2분 뒤 3번째 시도 — 이제 KB 승인됨(승인 대기 표시 사라짐) → registerOnly 자동 완료
  pendingVisible = false
  nowMs = secondPendingNext + 1000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 4)
  assert.equal(calls.markRegistrationDone.length, 1, '승인이 확인되면 스스로 완료 처리한다')
  assert.equal(
    calls.markRegistrationDone[0].note,
    '[KB자동화] KB손해보험 고객등록 완료 (동의서 팩스 후 원패스 자동 처리)'
  )
  assert.equal(calls.markRegistrationDone[0].key, 'kb손해')
  assert.equal(fake.clickLog.filter((s) => s === '#dlBtn').length, 1, '끝까지 동의서 출력·팩스 재발송은 0')
  assert.equal(calls.sendConsentFaxSolapi.length, 1)
  assert.equal(calls.markConsentFaxed.length, 1)
  assert.equal(confirmCalls, 0, '완료까지 사람 확인(Enter) 없이 원패스로 진행한다')
  // 완료된 항목은 재시도 상태에서 지운다
  const saved2 = JSON.parse(await readFile(w.statePath, 'utf8'))
  assert.equal(saved2.entries['kb손해:reg-auto-1:auto'], undefined)
  assert.equal(calls.markRegistrationNote.length, 2, '승인 대기 중에만 메모를 남기고 완료 뒤에는 더 쓰지 않는다')
})

// ═══════════════════════════════════════════════════════════════════
// 3) 최대 대기 만료 · 되돌릴 수 없는 오류 → 자동 재시도 종료 (무한 반복 없음)
// ═══════════════════════════════════════════════════════════════════

test('최대 대기(KB_AUTO_REGISTER_MAX_WAIT_MIN)가 지나면 중단 — 상태 유지 + 수동 재시도 안내 메모, 이후 반복 없음', async () => {
  const w = await freshWorkDir('kb-maxwait-')
  const fake = installFakeKbChrome()
  const t0 = todayAt()
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() } })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: true,
    autoRegisterMaxWaitMin: 10,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  // 팩스 접수 11분 뒤 — 최대 대기(10분) 이미 지났고 시도 기록도 없다(워커가 꺼져 있었다)
  const at = new Date(t0.getTime() + 11 * 60_000)
  const ctx = makeCtx({ cfg, sj, targets: makeTargets(), now: () => at })
  const seen = new Set()
  const held = new Map()
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 0, '최대 대기가 지나면 KB 포털에 접속하지 않는다')
  assert.equal(calls.markRegistrationDone.length, 0, '완료 처리하지 않는다(상태 requested 유지)')
  assert.equal(calls.markRegistrationNote.length, 1)
  assert.equal(
    calls.markRegistrationNote[0].note,
    '[KB자동화] 자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능 (확인번호 0)'
  )
  assert.match(ctx.logger.lines.join('\n'), /자동 고객등록 자동 재시도 종료/)

  // 다음 바퀴(재시작 포함)에도 같은 행으로 다시 시도하거나 메모를 반복하지 않는다
  const tracker2 = createAutoRegisterTracker({ statePath: w.statePath, backoffSec: cfg.autoRegisterBackoffSec, maxWaitMin: 10 })
  const ctx2 = makeCtx({ cfg, sj, targets: makeTargets(), now: () => new Date(at.getTime() + 60_000) })
  ctx2.autoRegister = tracker2
  await runOnce(ctx2, seen, held)
  assert.equal(fake.launches.length, 0)
  assert.equal(calls.markRegistrationNote.length, 1, '종료 메모는 한 번만')
  assert.match(ctx.logger.lines.join('\n'), /\[KB 승인됨 · 고객등록 진행\]으로 수동 재시도 가능/, '종료 안내는 한 번만 알린다')
})

test('승인 대기 재시도를 반복하다 최대 대기에 도달하면 그 자리에서 중단한다 (마지막 시도 후 종료 메모)', async () => {
  const w = await freshWorkDir('kb-maxwait2-')
  const t0 = todayAt()
  let nowMs = t0.getTime() + 91_000
  const fake = installFakeKbChrome({ visible: (sel) => (sel === '#pendingMsg' ? true : true) })
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() } })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: true,
    autoRegisterMaxWaitMin: 3, // deadline = t0 + 180초
    autoRegisterBackoffSec: [90, 120, 300, 600],
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({
    cfg,
    sj,
    targets: makeTargets({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: '#pendingMsg' } }),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()

  // 1차 시도(91초) → 승인 대기 → 다음 확인은 최대 대기 시각(180초)에 맞춘다
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1)
  const deadline = t0.getTime() + 3 * 60_000
  assert.equal(
    calls.markRegistrationNote[0].note,
    `[KB자동화] 동의 승인 대기 중 (재시도 1회 · 다음 확인 ${formatHHmm(deadline)})`
  )

  // 2차 시도(최대 대기 시각) → 여전히 승인 전 → 더 이상 남은 시간이 없어 종료 메모
  nowMs = deadline
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 2)
  assert.equal(calls.markRegistrationNote[1].note, '[KB자동화] 자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능 (확인번호 0)')

  // 이후에는 다시 시도하지 않는다
  nowMs = deadline + 30_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 2)
  assert.equal(calls.markRegistrationNote.length, 2)
})

test('되돌릴 수 없는 오류(사람 확인 취소 등)는 자동 재시도를 멈추고 수동 재시도 안내 메모만 남긴다', async () => {
  const w = await freshWorkDir('kb-hard-')
  const t0 = todayAt()
  // 알림창으로 승인 대기 문구가 아닌 다른 오류가 뜨게 한다 — 최종 제출 버튼을 못 찾음
  const fake = installFakeKbChrome({ visible: (sel) => sel !== '#submitBtn' })
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() } })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: true,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const nowMs = t0.getTime() + 91_000
  const ctx = makeCtx({
    cfg,
    sj,
    targets: makeTargets({
      ...KB_FULL_FLOW,
      submit: { ...KB_FULL_FLOW.submit, timeoutMs: 50 }
    }),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1)
  assert.equal(calls.markRegistrationDone.length, 0)
  assert.equal(calls.markRegistrationNote.length, 1)
  // 왜 멈췄는지까지 메모에 남아야 PC 앞에 가지 않고도 고칠 수 있다.
  assert.match(calls.markRegistrationNote[0].note, /^\[KB자동화\] 자동 승인 대기 종료 — \[KB 승인됨 · 고객등록 진행\]으로 수동 재시도 가능 \(확인번호 0\) · 화면 확인: .*최종 등록\/제출 버튼을 찾지 못했습니다/)
  assert.match(ctx.logger.lines.join('\n'), /자동 고객등록 중단 — .*최종 등록\/제출 버튼을 찾지 못했습니다/)

  // 다음 주기에도 다시 시도하지 않는다
  const ctx2 = makeCtx({ cfg, sj, targets: makeTargets(), now: () => new Date(nowMs + 600_000) })
  await runOnce(ctx2, seen, held)
  assert.equal(fake.launches.length, 1)
  assert.equal(calls.markRegistrationNote.length, 1)
})

// ═══════════════════════════════════════════════════════════════════
// 4) 수동 [KB 승인됨 · 고객등록 진행] → 백오프 건너뛰고 즉시 시도
// ═══════════════════════════════════════════════════════════════════

test('수동 요청(register_requested_at)은 자동 백오프 대기 중이어도 즉시 시도한다', async () => {
  const w = await freshWorkDir('kb-manual-')
  const t0 = todayAt()
  let nowMs = t0.getTime() + 91_000
  let pendingVisible = true
  const fake = installFakeKbChrome({ visible: (sel) => (sel === '#pendingMsg' ? pendingVisible : true) })
  let lookup = { status: 'faxed', faxedAt: t0.toISOString() }
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: () => lookup })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: true,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({
    cfg,
    sj,
    targets: makeTargets({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: '#pendingMsg' } }),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()

  // 자동 1차 시도 → 승인 대기 → 다음 자동 확인은 +90초 뒤로 예약
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1)
  assert.equal(calls.markRegistrationNote.length, 1)

  // 2분이 지나기 전(15초 뒤)에 사용자가 [KB 승인됨 · 고객등록 진행] 을 눌렀다
  nowMs = t0.getTime() + 106_000
  const requestedAt = new Date(nowMs).toISOString()
  lookup = { status: 'register_only', requestedAt, faxedAt: t0.toISOString() }
  reg.registerRequestedAt = requestedAt
  pendingVisible = false // KB 승인 확인됨
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 2, '백오프를 건너뛰고 바로 시도한다')
  assert.equal(calls.markRegistrationDone.length, 1)
  assert.equal(
    calls.markRegistrationDone[0].note,
    '[KB자동화] KB손해보험 고객등록 완료 (동의서 팩스 후 원패스 자동 처리)'
  )
  assert.equal(calls.sendConsentFaxSolapi.length, 0, '수동 재시도도 팩스를 다시 보내지 않는다')
  assert.equal(fake.clickLog.includes('#dlBtn'), false)
})

test('수동 요청이 아직 승인 전이면 같은 요청으로 매 주기 두드리지 않고 자동 백오프로 넘긴다', async () => {
  const w = await freshWorkDir('kb-manual-pending-')
  const t0 = todayAt()
  let nowMs = t0.getTime() + 40_000
  const fake = installFakeKbChrome({ visible: (sel) => (sel === '#pendingMsg' ? true : true) })
  const requestedAt = new Date(nowMs).toISOString()
  const reg = baseReg({ consentFaxedAt: t0.toISOString(), registerRequestedAt: requestedAt })
  const { sj, calls } = createFakeSj({
    regs: () => [reg],
    lookup: { status: 'register_only', requestedAt, faxedAt: t0.toISOString() }
  })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: true,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({
    cfg,
    sj,
    targets: makeTargets({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: '#pendingMsg' } }),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()

  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1, '수동 요청은 즉시 시도')
  assert.equal(calls.markRegistrationNote.length, 1)
  assert.equal(
    calls.markRegistrationNote[0].note,
    `[KB자동화] 동의 승인 대기 중 (재시도 1회 · 다음 확인 ${formatHHmm(nowMs + 90_000)})`
  )
  // 15초 뒤 다음 주기 — 같은 수동 요청으로 다시 즉시 시도하지 않는다
  nowMs += 15_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1, '같은 수동 요청으로 KB 포털을 계속 두드리지 않는다')
  assert.equal(calls.markRegistrationNote.length, 1)
})

// ═══════════════════════════════════════════════════════════════════
// 5) DRY_RUN · 안전(팩스 재발송 금지 가드) · 승인 대기 감지
// ═══════════════════════════════════════════════════════════════════

test('DRY_RUN=true — 자동 고객등록은 예정 로그만 남기고 KB 포털·상태·메모를 전혀 건드리지 않는다', async () => {
  const w = await freshWorkDir('kb-dry-')
  const fake = installFakeKbChrome()
  const t0 = todayAt()
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() } })
  const cfg = kbWorkerCfg({
    dryRun: true,
    autoRegisterAfterFax: true,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({ cfg, sj, targets: makeTargets(), now: () => new Date(t0.getTime() + 91_000) })
  const held = new Map()
  await runOnce(ctx, new Set(), held)
  assert.equal(fake.launches.length, 0, 'DRY_RUN 에서는 KB 포털에 접속하지 않는다')
  assert.equal(calls.waitForFreshOtp, 0)
  assert.equal(calls.markRegistrationNote.length, 0, '메모(상태 변경)를 쓰지 않는다')
  assert.equal(calls.markRegistrationDone.length, 0)
  assert.equal(calls.markConsentFaxed.length, 0)
  assert.equal(existsSync(w.statePath), false, '재시도 상태 파일도 만들지 않는다')
  const log = ctx.logger.lines.join('\n')
  assert.match(log, /\[DRY_RUN\] 자동 고객등록 예정 — 팩스 접수 후 자동 · 시도 1회차 · KB 포털에 접속하지 않고 상태·메모도 바꾸지 않습니다/)
  // 같은 주기가 반복돼도 로그가 쌓이지 않는다(같은 안내는 한 번만)
  await runOnce(ctx, new Set(), held)
  assert.equal(ctx.logger.lines.filter((l) => l.includes('[DRY_RUN] 자동 고객등록 예정')).length, 1)
})

test('안전 가드 — 동의서 팩스 접수 기록(consent_faxed_at)이 없는 요청은 자동 고객등록을 거부한다(팩스 재발송 방지)', async () => {
  const w = await freshWorkDir('kb-guard-')
  const fake = installFakeKbChrome()
  const t0 = todayAt()
  const { sj, calls } = createFakeSj({})
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: true,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const summaries = []
  const ctx = makeCtx({ cfg, sj, targets: makeTargets(), now: () => t0 })
  const reg = baseReg() // consentFaxedAt 없음
  const outcome = await processRegistration(
    ctx,
    makeTargets()[0],
    reg,
    { status: 'faxed' }, // faxedAt 없음
    (s) => summaries.push(s),
    { autoRegister: true, autoAttempt: 1 }
  )
  assert.equal(outcome.kind, 'failed')
  assert.match(outcome.message, /팩스 접수 기록\(consent_faxed_at\)이 없어/)
  assert.equal(fake.launches.length, 0, '팩스 기록이 없으면 포털도 열지 않는다')
  assert.equal(calls.markConsentFaxed.length, 0)
  assert.equal(calls.sendConsentFaxSolapi.length, 0)
  assert.equal(calls.markRegistrationDone.length, 0)
})

test('승인 대기 감지 — KB 알림창(dialog) 문구가 승인 대기면 제출 전에 KbConsentPendingError 로 깔끔하게 끝낸다', async () => {
  const fake = installFakeKbChrome({
    onClick: (sel, emitDialog) => {
      if (sel === '#otpBtn') emitDialog({ message: '동의서 승인이 완료되지 않았습니다. 승인 후 고객등록이 가능합니다.' })
    }
  })
  let confirmCalled = 0
  await assert.rejects(
    () =>
      runRegistrationSession({
        insurer: KB_TEST_INSURER,
        flow: KB_FULL_FLOW,
        flowFileName: 'kb-flow.json',
        config: kbWorkerCfg({ registerConfirmBeforeSubmit: true }),
        registerOnly: true,
        customer: KB_TEST_CUSTOMER,
        otpProvider: async () => '123456',
        logger: createLogger({ prefix: 'T' }),
        confirmSubmit: async () => {
          confirmCalled += 1
          return true
        }
      }),
    (err) => err instanceof KbConsentPendingError || err.name === 'KbConsentPendingError'
  )
  assert.equal(confirmCalled, 0, '승인 전이면 사람 확인(Enter)도 묻지 않는다')
  assert.equal(fake.clickLog.includes('#submitBtn'), false, '최종 [등록/제출]을 누르지 않는다')
  assert.equal(fake.clickLog.includes('#dlBtn'), false, '동의서 출력도 하지 않는다')
})

test('승인 대기 감지 — flow.autoRegister.pendingSelector 가 보이면(승인 전 화면) 제출하지 않고 승인 대기로 끝낸다', async () => {
  const fake = installFakeKbChrome({
    visible: (sel) => sel === '#pendingMsg' || (sel !== '#doneMsg' && true),
    innerText: (sel) => (sel === '#pendingMsg' ? '동의서 승인 대기 중' : '')
  })
  const flow = { ...KB_FULL_FLOW, autoRegister: { pendingSelector: '#pendingMsg' } }
  assert.equal(validateKbFlow(flow).ok, true)
  await assert.rejects(
    () =>
      runRegistrationSession({
        insurer: KB_TEST_INSURER,
        flow,
        flowFileName: 'kb-flow.json',
        config: kbWorkerCfg({ registerConfirmBeforeSubmit: true }),
        registerOnly: true,
        customer: KB_TEST_CUSTOMER,
        otpProvider: async () => '123456',
        logger: createLogger({ prefix: 'T' })
      }),
    (err) => (err instanceof KbConsentPendingError || err.name === 'KbConsentPendingError') && /승인 대기 표시\(동의서 승인 대기 중\)/.test(err.message)
  )
  assert.equal(fake.clickLog.includes('#submitBtn'), false)
})

test('승인 대기 문구 판별 — 승인 전 문구만 pending, 다른 오류(취소·버튼 없음·OTP 시간초과)는 hard', () => {
  for (const msg of [
    '동의서 승인이 완료되지 않았습니다. 승인 후 고객등록이 가능합니다.',
    '아직 승인되지 않았습니다.',
    '승인 대기 중입니다. 잠시 후 다시 시도해 주세요.',
    '미승인 상태입니다.',
    '동의서 승인 후 등록해 주세요.'
  ]) {
    assert.equal(isConsentPendingMessage(msg), true, msg)
  }
  for (const msg of [
    '사람 확인이 취소되어 KB손해보험 최종 등록/제출을 하지 않았습니다(상태 유지).',
    '최종 등록/제출 버튼을 찾지 못했습니다 — kb-flow.json 의 submit.click 을 확인해 주세요.',
    '시간 안에 새 OTP 가 수신되지 않았습니다. 폰 OTP 포워더 앱이 켜져 있는지 확인해 주세요.',
    'KB손해보험 최종 제출 뒤 완료 표시(submit.successWait)가 보이지 않습니다.',
    '이미 등록된 고객입니다.',
    ''
  ]) {
    assert.equal(isConsentPendingMessage(msg), false, msg)
  }
  assert.equal(isConsentPendingFailure(new KbConsentPendingError('x')), true)
  assert.equal(isConsentPendingFailure(new Error('승인 대기 중입니다')), true)
  assert.equal(isConsentPendingFailure(new Error('최종 등록/제출 버튼을 찾지 못했습니다')), false)
})

test('메모 문구 — 완료·승인 대기·종료 메모는 요청한 문구 그대로다', () => {
  assert.equal(
    autoRegisterDoneMemo('KB손해보험', 'KB'),
    '[KB자동화] KB손해보험 고객등록 완료 (동의서 팩스 후 원패스 자동 처리)'
  )
  assert.equal(
    autoRegisterPendingMemo({ attempts: 3, nextAt: todayAt(5, 7), tag: 'KB' }),
    '[KB자동화] 동의 승인 대기 중 (재시도 3회 · 다음 확인 05:07)'
  )
  assert.equal(
    autoRegisterExhaustedMemo('KB'),
    '[KB자동화] 자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능 (확인번호 0)'
  )
  assert.equal(formatHHmm(todayAt(0, 5)), '00:05')
})

// ═══════════════════════════════════════════════════════════════════
// 6) 스케줄러 단위 — 백오프 사다리 · 상태 파일 재시작 · 깨진 파일 안전
// ═══════════════════════════════════════════════════════════════════

test('스케줄러 — 팩스 직후 즉시(0초) 첫 시도 → 승인 대기면 90초 → 2분 → 5분 → 10분 … 백오프로 늘고 최대 대기를 넘지 않는다', async () => {
  const w = await freshWorkDir('kb-traj-')
  const t0 = todayAt()
  const consentFaxedAt = t0.toISOString()
  const opts = { statePath: w.statePath, backoffSec: cfgBackoff(), maxWaitMin: 120 }
  let tracker = createAutoRegisterTracker(opts)
  const key = 'kb손해:reg-x:auto'

  // 상태 파일이 없어도 consent_faxed_at 경과로 첫 확인 시각을 계산한다 — 첫 간격 0초라 팩스 접수 전에는 기다리고 접수 뒤에는 바로 시도
  let d = tracker.decide({ key, manual: false, consentFaxedAt, now: new Date(t0.getTime() - 5_000) })
  assert.equal(d.action, 'wait')
  assert.equal(d.nextAt, iso(t0.getTime()))
  d = tracker.decide({ key, manual: false, consentFaxedAt, now: new Date(t0.getTime() + 10_000) })
  assert.equal(d.action, 'run')
  assert.equal(d.attempt, 1)

  // 1차 시도 승인 대기 → 다음 +90초
  let t = t0.getTime() + 10_000
  let e = tracker.record(key, { outcome: 'pending', manual: false, consentFaxedAt, now: new Date(t) })
  assert.equal(e.attempts, 1)
  assert.equal(e.nextAttemptAt, iso(t + 90_000))
  assert.equal(e.exhaustedAt, undefined)

  // 워커 재시작 — 새 트래커가 상태 파일에서 이어서 센다
  tracker = createAutoRegisterTracker(opts)
  assert.equal(tracker.get(key).attempts, 1)
  d = tracker.decide({ key, manual: false, consentFaxedAt, now: new Date(t + 60_000) })
  assert.equal(d.action, 'wait')
  d = tracker.decide({ key, manual: false, consentFaxedAt, now: new Date(t + 90_000) })
  assert.equal(d.action, 'run')
  assert.equal(d.attempt, 2)

  // 2차 → +2분, 3차 → +5분, 4차 → +10분, 5차 → +20분
  const steps = [
    [90_000, 120_000],
    [120_000, 300_000],
    [300_000, 600_000],
    [600_000, 1200_000]
  ]
  let attempts = 1
  for (const [runDelay, nextDelay] of steps) {
    t = t + runDelay
    e = tracker.record(key, { outcome: 'pending', manual: false, consentFaxedAt, now: new Date(t) })
    attempts += 1
    assert.equal(e.attempts, attempts)
    assert.equal(e.nextAttemptAt, iso(t + nextDelay))
  }
  // 최대 대기(120분)를 넘길 시각은 deadline 으로 잘라 예약한다
  const deadline = t0.getTime() + 120 * 60_000
  const lastNext = Date.parse(e.nextAttemptAt)
  assert.ok(lastNext <= deadline, '다음 확인은 최대 대기 시각을 넘지 않는다')
  d = tracker.decide({ key, manual: false, consentFaxedAt, now: new Date(deadline + 1) })
  assert.equal(d.action, 'exhausted')
  assert.equal(d.needsMemo, true)

  // 종료 표시 뒤에는 다시 시도하지 않는다(재시작 포함)
  tracker.markExhausted(key, { consentFaxedAt, now: new Date(deadline + 1) })
  const again = createAutoRegisterTracker(opts)
  assert.equal(again.decide({ key, manual: false, consentFaxedAt, now: new Date(deadline + 999_999) }).action, 'exhausted')
  assert.equal(again.decide({ key, manual: false, consentFaxedAt, now: new Date(deadline + 999_999) }).needsMemo, false)

  // 수동 요청(register_requested_at)은 종료 뒤에도 바로 시도, 같은 요청으로는 반복하지 않는다
  const reqAt = iso(deadline + 2_000_000)
  const fresh = again.decide({ key, manual: true, registerRequestedAt: reqAt, consentFaxedAt, now: new Date(deadline + 2_000_000) })
  assert.equal(fresh.action, 'run')
  assert.equal(fresh.freshManual, true)
  const afterManual = again.record(key, { outcome: 'pending', manual: true, freshManual: true, registerRequestedAt: reqAt, consentFaxedAt, now: new Date(deadline + 2_000_000) })
  assert.equal(afterManual.attempts, 1, '새 수동 요청은 새 창(1회차)으로 센다')
  assert.equal(afterManual.exhaustedAt, undefined, '수동 요청은 최대 대기 창을 새로 연다')
  const sameReq = again.decide({ key, manual: true, registerRequestedAt: reqAt, consentFaxedAt, now: new Date(deadline + 2_015_000) })
  assert.equal(sameReq.action, 'wait', '같은 수동 요청으로는 백오프를 따른다')
})

function cfgBackoff() {
  return [0, 90, 120, 300, 600, 1200, 1800, 3600]
}

test('스케줄러 — 깨진 상태 파일은 경고만 남기고 빈 상태로 새로 센다(워커 중단 없음)', async () => {
  const w = await freshWorkDir('kb-corrupt-')
  await writeFile(w.statePath, '{ this is not json', 'utf8')
  const warnings = []
  const tracker = createAutoRegisterTracker({ statePath: w.statePath, onWarn: (m) => warnings.push(m) })
  assert.deepEqual(tracker.entries(), {})
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /상태 파일을 읽지 못해/)
})

test('스케줄러 — 상태 파일에는 개인정보 없이 시도 횟수·시각만 저장한다', async () => {
  const w = await freshWorkDir('kb-state-')
  const tracker = createAutoRegisterTracker({ statePath: w.statePath })
  const t = new Date()
  tracker.record('kb손해:reg-pii:auto', { outcome: 'pending', manual: false, consentFaxedAt: t.toISOString(), now: t })
  const raw = await readFile(w.statePath, 'utf8')
  assert.equal(raw.includes('홍길동'), false)
  assert.equal(raw.includes('010'), false)
  assert.equal(raw.includes('900101'), false)
  const parsed = JSON.parse(raw)
  assert.equal(parsed.version, 1)
  assert.deepEqual(Object.keys(parsed.entries), ['kb손해:reg-pii:auto'])
})

// ═══════════════════════════════════════════════════════════════════
// 7) kb-flow.json — autoRegister(승인 대기 감지) 선택 설정 검증
// ═══════════════════════════════════════════════════════════════════

test('kb-flow.json autoRegister — pendingSelector·pendingTextPattern 은 선택이고 잘못된 값은 거부한다', () => {
  assert.equal(validateKbFlow(KB_FULL_FLOW).ok, true, 'autoRegister 없이도 그대로 유효')
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: {} }).ok, true)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: '#pending', pendingTextPattern: '승인\\s*대기' } }).ok, true)
  assert.equal(parseKbFlow({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: ['#a', '#b'] } }).autoRegister.pendingSelector.length, 2)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: 'yes' }).ok, false)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: [] }).ok, false)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: { pendingSelector: '' } }).ok, false)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: { pendingTextPattern: '' } }).ok, false)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: { pendingTextPattern: '([bad' } }).ok, false)
  assert.equal(validateKbFlow({ ...KB_FULL_FLOW, autoRegister: { frameUrlIncludes: 123 } }).ok, false)
})

// ═══════════════════════════════════════════════════════════════════
// 8) CLI · 수동 경로 호환
// ═══════════════════════════════════════════════════════════════════

test('CLI 인자 — --once / --register-only 파싱은 그대로이고, 수동 register_only 완료 메모(registerOnly)는 유지된다', async () => {
  assert.deepEqual(parseCliArgs(['--once', '--register-only']), {
    mode: 'once',
    dryRunFlag: false,
    registerOnlyFlag: true,
    verbose: false
  })
  // 자동 스케줄러가 켜져 있어도 수동 register_only 완료 메모(기존 문구)는 바뀌지 않는다
  const w = await freshWorkDir('kb-manual-legacy-')
  const t0 = todayAt()
  const requestedAt = iso(t0.getTime())
  const fake = installFakeKbChrome()
  const reg = baseReg({ consentFaxedAt: iso(t0.getTime() - 3600_000), registerRequestedAt: requestedAt })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'register_only', requestedAt, faxedAt: reg.consentFaxedAt } })
  const cfg = kbWorkerCfg({
    autoRegisterAfterFax: false,
    autoRegisterStatePath: w.statePath,
    downloadDir: w.downloadDir,
    outDir: w.outDir,
    logDir: w.logDir
  })
  const ctx = makeCtx({ cfg, sj, targets: makeTargets(), now: () => t0, confirmSubmit: async () => true })
  await runOnce(ctx, new Set(), new Map())
  assert.equal(fake.launches.length, 1)
  assert.match(calls.markRegistrationDone[0].note, /동의서 팩스 승인 후 고객등록만 진행\(registerOnly\)/)
})

// ═══════════════════════════════════════════════════════════════════
// 10) 제출 뒤 KB 안내 상자 — 완료 안내를 본 경우에만 완료로 표시한다
// ═══════════════════════════════════════════════════════════════════

/**
 * 안내 상자(#submitConfirm)를 [저장]을 누른 뒤에 차례로 띄우는 가짜 KB.
 * 상자의 [확인]을 누르면 다음 문구로 넘어간다. 완료 표시(successWait)는 설정하지 않는다.
 */
async function runWithBoxes(boxes, { runs = 1, successWait, doneVisible = false } = {}) {
  const w = await freshWorkDir('kb-box-')
  const t0 = todayAt()
  let queue = []
  const fake = installFakeKbChrome({
    visible: (sel) => (sel === '#submitConfirm' ? queue.length > 0 : sel === '#doneMsg' ? doneVisible : true),
    boxText: (sel) => (sel === '#submitConfirm' ? queue[0] ?? '' : ''),
    boxButtons: () => (/습니까/.test(queue[0] ?? '') ? 'other' : 'only'),
    onClick: (sel) => {
      if (sel === '#submitBtn') queue = [...boxes]
      if (sel === '#submitConfirm') queue.shift()
    }
  })
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() } })
  const submit = { click: '#submitBtn', confirm: '#submitConfirm', timeoutMs: 50, ...(successWait ? { successWait } : {}) }
  let nowMs = t0.getTime() + 1000
  const ctx = makeCtx({
    cfg: kbWorkerCfg({ autoRegisterStatePath: w.statePath, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
    sj,
    targets: makeTargets({ ...KB_FULL_FLOW, submit }),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()
  for (let i = 0; i < runs; i += 1) {
    await runOnce(ctx, seen, held)
    nowMs += 600_000
  }
  return { fake, calls, notes: calls.markRegistrationNote.map((n) => n.note), log: ctx.logger.lines.join('\n') }
}

test('제출 뒤 KB 가 승인 전이라고 거절하면 완료로 표시하지 않고 승인 대기로 다시 본다', async () => {
  const r = await runWithBoxes(['동의서 승인 후 고객등록이 가능합니다.'])
  assert.equal(r.calls.markRegistrationDone.length, 0, '거절인데 완료로 표시하면 안 된다')
  assert.equal(r.notes.length, 1)
  assert.match(r.notes[0], /동의 승인 대기 중 \(재시도 1회/)
  assert.equal(r.calls.sendConsentFaxSolapi.length, 0)
})

test('저장 확인 질문 뒤에 승인 전 거절이 떠도, 완료 표시(successWait)를 설정했어도 승인 대기로 끝낸다', async () => {
  const afterQuestion = await runWithBoxes(['저장하시겠습니까?', '승인 대기 중인 고객입니다.'])
  assert.equal(afterQuestion.calls.markRegistrationDone.length, 0)
  assert.match(afterQuestion.notes[0], /동의 승인 대기 중/)

  const withWait = await runWithBoxes(['동의서 승인 후 고객등록이 가능합니다.'], { successWait: '#doneMsg' })
  assert.equal(withWait.calls.markRegistrationDone.length, 0)
  assert.match(withWait.notes[0], /동의 승인 대기 중/)
})

// 2026-12-28 노트북 기록에 남은 실제 KB 안내 — 완료도 오류도 아닌 '동의가 아직 반영되지 않음'이다.
const KB_NOT_CONSENTED = '신용정보활용동의서(II)미동의자 입니다. 보험상품에 대한 구매 권유 불가능한 고객입니다.'

test('저장 뒤 "미동의자" 안내가 뜨면 완료·확인 필요가 아니라 승인 대기로 다시 본다 (팩스 재발송 없음)', async () => {
  assert.equal(classifySubmitMessage(KB_NOT_CONSENTED), 'pending')
  for (const text of ['동의하셨습니다', '고객정보 활용에 동의한 고객입니다', '등록 완료되었습니다.', '필수 항목을 입력해 주세요']) {
    assert.equal(isConsentPendingMessage(text), false, text)
  }
  const r = await runWithBoxes([KB_NOT_CONSENTED], { runs: 2 })
  assert.equal(r.calls.markRegistrationDone.length, 0)
  assert.equal(r.notes.length, 2)
  assert.match(r.notes[0], /동의 승인 대기 중 \(재시도 1회/)
  assert.match(r.notes[1], /동의 승인 대기 중 \(재시도 2회/)
  assert.equal(r.calls.sendConsentFaxSolapi.length, 0)
})

test('결과 확인 필요인 요청은 다른 PC 에서 켜도 다시 저장하지 않는다 — 사람이 새로 요청하면 한 번 진행한다', async () => {
  const t0 = todayAt()
  const db = { note: '', consent_faxed_at: t0.toISOString(), register_requested_at: null, kb_registered_at: null }
  const client = {
    from: () => {
      const q = { select: () => q, eq: () => q, limit: async () => ({ data: [{ ...db }], error: null }) }
      return q
    }
  }
  const real = createSjClient({ client, dryRun: false, staffId: 'staff-1' })
  let nowMs = t0.getTime() + 1000
  let onSave = () => {}
  const pc = async () => {
    const w = await freshWorkDir('kb-two-pc-')
    const fake = installFakeKbChrome({
      visible: (sel) => sel !== '#submitConfirm',
      onClick: (sel) => sel === '#submitBtn' && onSave()
    })
    const { sj } = createFakeSj({
      regs: () => [baseReg({ consentFaxedAt: db.consent_faxed_at, registerRequestedAt: db.register_requested_at ?? undefined })],
      lookup: (reg) => real.fetchPreConsent(reg, 'kb손해')
    })
    sj.markRegistrationNote = async (_id, note) => ((db.note = note), { ok: true })
    const ctx = makeCtx({
      cfg: kbWorkerCfg({ autoRegisterStatePath: w.statePath, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
      sj,
      targets: makeTargets({ ...KB_FULL_FLOW, submit: { click: '#submitBtn', confirm: '#submitConfirm', timeoutMs: 50 } }),
      now: () => new Date(nowMs)
    })
    const held = new Map()
    const seen = new Set()
    return {
      run: () => runOnce(ctx, seen, held),
      saves: () => fake.clickLog.filter((s) => s === '#submitBtn').length,
      launches: () => fake.launches.length
    }
  }
  const notebook = await pc()
  await notebook.run()
  assert.equal(notebook.saves(), 1)
  assert.equal(db.note, autoRegisterUnconfirmedMemo('KB'))
  const memo = db.note

  const home = await pc()
  for (let i = 0; i < 3; i += 1) {
    await home.run()
    nowMs += 600_000
  }
  assert.equal(home.launches(), 0, '다른 PC 는 KB 에 접속하지도 않는다')
  assert.equal(db.note, memo, '안내 메모를 덮어쓰지 않는다')

  // 사람이 KB 에 없는 것을 보고 [KB 승인됨 · 고객등록 진행] — 그 저장도 확인하지 못하면 다시 막는다
  db.register_requested_at = new Date(nowMs).toISOString()
  const again = await pc()
  await again.run()
  assert.equal(again.saves(), 1, '새로 요청하면 진행한다')
  assert.equal(db.note, autoRegisterUnconfirmedMemo('KB', db.register_requested_at))
  const blocked = await pc()
  await blocked.run()
  assert.equal(blocked.launches(), 0)

  // 앱에서 단추를 다시 누르면(요청 시각이 바뀜) 켜져 있던 워커도 한 번 더 진행한다
  nowMs += 60_000
  db.register_requested_at = new Date(nowMs).toISOString()
  await again.run()
  await again.run()
  assert.equal(blocked.saves(), 1, '가짜 크롬은 마지막에 끼운 것(blocked)이 눌린 횟수를 센다')
  assert.equal(db.note, autoRegisterUnconfirmedMemo('KB', db.register_requested_at))

  // 자동 저장이 도는 사이에 진행 요청이 들어온 경우 — 결과를 보고 누른 것이 아니므로 함께 막는다
  Object.assign(db, { note: '', register_requested_at: null })
  onSave = () => (db.register_requested_at = new Date(nowMs + 5).toISOString())
  const racing = await pc()
  await racing.run()
  onSave = () => {}
  assert.equal(racing.saves(), 1)
  const late = await pc()
  await late.run()
  assert.equal(late.saves(), 0)
})

test('재저장 막기 — 결과 확인 필요 메모만 막고, 다른 메모는 막지 않는다', () => {
  const at = '2026-12-28T07:38:31.123456+00:00'
  assert.equal(blocksRegisterResubmit(autoRegisterUnconfirmedMemo('KB', at), at), true)
  assert.equal(blocksRegisterResubmit(autoRegisterUnconfirmedMemo('KB'), at), false, '메모 뒤에 새로 요청')
  assert.equal(blocksRegisterResubmit(autoRegisterUnconfirmedMemo('KB'), null), true)
  assert.equal(blocksRegisterResubmit('[KB자동화] 고객등록 결과 확인 필요 — 예전 메모', at), true, '확인번호 없는 예전 메모는 막는다')
  assert.equal(blocksRegisterResubmit(`총무 확인 중\n${autoRegisterUnconfirmedMemo('KB', at)} 전화함`, at), true, '사람이 앞뒤에 덧붙여도 막는다')
  for (const note of ['', null, '총무: 고객등록 결과 확인 필요', autoRegisterExhaustedMemo('KB'), autoRegisterPendingMemo({ attempts: 1, nextAt: new Date() })]) {
    assert.equal(blocksRegisterResubmit(note, null), false, String(note))
  }
})

test('완료 안내 문구가 뜨면 완료 표시(successWait) 설정이 없어도 완료로 처리한다', async () => {
  for (const boxes of [['등록 완료되었습니다.'], ['저장하시겠습니까?', '정상적으로 저장되었습니다.']]) {
    const r = await runWithBoxes(boxes)
    assert.equal(r.calls.markRegistrationDone.length, 1, boxes.join(' → '))
    assert.deepEqual(r.notes, [])
  }
})

test('완료 안내를 못 보면 완료로 표시하지 않고, 자동으로 다시 제출하지도 않는다', async () => {
  for (const boxes of [[], ['주민등록번호를 확인해 주세요.'], ['이미 등록된 고객입니다.']]) {
    const r = await runWithBoxes(boxes, { runs: 3 })
    const label = boxes.join(' → ') || '안내 없음'
    assert.equal(r.calls.markRegistrationDone.length, 0, label)
    assert.equal(r.fake.clickLog.filter((s) => s === '#submitBtn').length, 1, `${label} — 저장은 한 번만 누른다`)
    assert.deepEqual(r.notes, [autoRegisterUnconfirmedMemo('KB', null, boxes[0])], label)
    assert.match(r.log, /완료 안내를 확인하지 못했습니다/)
  }
})

test('저장 뒤 [확인] 하나뿐인 안내가 이어서 떠도 닫고 완료 안내까지 간다 — 모르는 물음은 누르지 않는다', async () => {
  const notice = '휴대폰,이메일,자택주소 부분은 반드시 입력해주시기를 부탁드립니다.'
  const ok = await runWithBoxes(['저장하시겠습니까?', notice, '정상적으로 저장되었습니다.'])
  assert.equal(ok.calls.markRegistrationDone.length, 1)
  assert.equal(ok.fake.clickLog.filter((s) => s === '#submitBtn').length, 1)

  const stop = await runWithBoxes([notice, '기존 고객정보를 삭제하시겠습니까?', '정상적으로 저장되었습니다.'])
  assert.equal(stop.calls.markRegistrationDone.length, 0)
  assert.equal(stop.fake.clickLog.filter((s) => s === '#submitConfirm').length, 1, '삭제 물음에는 답하지 않는다')
})

test('고객에게 문자·알림톡이 나가는 창은 단추가 하나뿐이어도 누르지 않는다', async () => {
  for (const boxes of [
    ['저장하시겠습니까? 저장 시 고객에게 알림톡이 발송됩니다.', '정상적으로 저장되었습니다.'],
    ['고객님께 SMS를 발송합니다.', '정상적으로 저장되었습니다.'],
    ['저장하시겠습니까?', '고객에게 안내 문자를 전송합니다.', '정상적으로 저장되었습니다.']
  ]) {
    const r = await runWithBoxes(boxes)
    assert.equal(r.calls.markRegistrationDone.length, 0, boxes.join(' → '))
    assert.equal(r.fake.clickLog.filter((s) => s === '#submitConfirm').length, boxes.length - 2, boxes.join(' → '))
  }
})

test('제출 뒤 안내 문구 분류 — 분명한 완료 문구만 success', () => {
  const cases = {
    success: ['등록 완료되었습니다.', '고객등록이 완료되었습니다', '저장되었습니다.', '정상 처리되었습니다', '등록을 완료하였습니다', '저장 완료'],
    question: ['저장하시겠습니까?', '이미 등록된 고객입니다. 계속하시겠습니까?', '등록 완료하시겠습니까'],
    pending: ['동의서 승인 후 고객등록이 가능합니다', '승인 대기 중입니다'],
    other: [
      '',
      '등록되지 않았습니다',
      '등록이 완료되지 않았습니다',
      '저장에 실패했습니다',
      '이미 등록되었습니다',
      '오류가 접수되었습니다',
      '필수 항목을 입력해 주세요',
      '저장 완료 후 진행 가능합니다'
    ]
  }
  for (const [kind, texts] of Object.entries(cases)) {
    for (const t of texts) assert.equal(classifySubmitMessage(t), kind, t || '(빈 문구)')
  }
})

// ═══════════════════════════════════════════════════════════════════
// 11) 인증번호 지연 · 다시 서명
// ═══════════════════════════════════════════════════════════════════

test('인증번호가 한 번 늦어도 자동 고객등록을 끝내지 않고 다음 확인 때 다시 시도해 완료한다', async () => {
  const w = await freshWorkDir('kb-otp-late-')
  const t0 = todayAt()
  const fake = installFakeKbChrome()
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({
    regs: () => (calls.markRegistrationDone.length ? [] : [reg]),
    lookup: { status: 'faxed', faxedAt: t0.toISOString() },
    otp: (n) => (n === 1 ? null : { code: '123456' })
  })
  let nowMs = t0.getTime() + 1000
  const ctx = makeCtx({
    cfg: kbWorkerCfg({ autoRegisterStatePath: w.statePath, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
    sj,
    targets: makeTargets(),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()
  await runOnce(ctx, seen, held)
  assert.equal(calls.markRegistrationDone.length, 0)
  assert.deepEqual(
    calls.markRegistrationNote.map((n) => n.note),
    [autoRegisterOtpRetryMemo({ attempts: 1, nextAt: new Date(nowMs + 90_000), tag: 'KB' })]
  )
  assert.equal(fake.clickLog.includes('#submitBtn'), false)

  // 90초가 되기 전에는 KB 를 다시 두드리지 않는다
  nowMs += 60_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1)

  nowMs += 31_000
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 2)
  assert.equal(calls.markRegistrationDone.length, 1)
  assert.equal(calls.sendConsentFaxSolapi.length, 0)
})

test('인증번호가 계속 안 오면 최대 대기에서 멈춘다 (무한 반복 없음)', async () => {
  const w = await freshWorkDir('kb-otp-never-')
  const t0 = todayAt()
  const fake = installFakeKbChrome()
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: { status: 'faxed', faxedAt: t0.toISOString() }, otp: () => null })
  let nowMs = t0.getTime() + 1000
  const ctx = makeCtx({
    cfg: kbWorkerCfg({ autoRegisterStatePath: w.statePath, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
    sj,
    targets: makeTargets(),
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()
  for (let i = 0; i < 40; i += 1) {
    await runOnce(ctx, seen, held)
    nowMs += 5 * 60_000
  }
  assert.ok(fake.launches.length <= 9, `시도 ${fake.launches.length}회`)
  assert.equal(calls.markRegistrationNote.at(-1).note, autoRegisterExhaustedMemo('KB'))
  assert.equal(calls.markRegistrationDone.length, 0)
})

// 2026-12-28 실제 사례: KB 화면이 60초 안에 안 열리자 '이미 로그인됨'으로 보고 진행하다 영영 멈췄다.
const portalDown = () => {
  const state = { down: true, tries: 0 }
  const chrome = {
    visible: () => !state.down,
    goto: () => {
      state.tries += 1
      if (state.down) throw new Error('page.goto: Timeout 60000ms exceeded.')
    }
  }
  return { state, chrome }
}

test('KB 화면이 열리지 않으면 다시 접속하고, 그래도 안 되면 멈추지 않고 잠시 뒤 다시 시도해 완료한다', async () => {
  const w = await freshWorkDir('kb-portal-')
  const t0 = todayAt()
  const { state, chrome } = portalDown()
  const fake = installFakeKbChrome(chrome)
  const reg = baseReg({ consentFaxedAt: t0.toISOString() })
  const { sj, calls } = createFakeSj({
    regs: () => (calls.markRegistrationDone.length ? [] : [reg]),
    lookup: { status: 'faxed', faxedAt: t0.toISOString() }
  })
  let nowMs = t0.getTime() + 1000
  const targets = makeTargets()
  targets[0].flow = { ...targets[0].flow, login: { ...targets[0].flow.login, timeoutMs: 50 } }
  const ctx = makeCtx({
    cfg: kbWorkerCfg({ autoRegisterStatePath: w.statePath, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
    sj,
    targets,
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  const held = new Map()
  await runOnce(ctx, seen, held)
  assert.equal(state.tries, 3, '한 번에 세 번까지 접속')
  assert.deepEqual(fake.clickLog, [], '화면이 없으면 아무것도 누르지 않는다')
  assert.deepEqual(
    calls.markRegistrationNote.map((n) => n.note),
    [portalRetryMemo({ attempts: 1, nextAt: new Date(nowMs + 90_000), tag: 'KB' })]
  )
  assert.match(portalRetryMemo({ attempts: 1, nextAt: new Date(nowMs), tag: 'KB', what: '동의서 창' }), /KB 동의서 창이 열리지 않아 다시 시도합니다/)
  await runOnce(ctx, seen, held)
  assert.equal(fake.launches.length, 1, '정한 시각 전에는 다시 접속하지 않는다')

  state.down = false
  nowMs += 91_000
  await runOnce(ctx, seen, held)
  assert.equal(calls.markRegistrationDone.length, 1)
  assert.equal(calls.sendConsentFaxSolapi.length, 0)
})

test('동의서 단계에서 KB 화면이 안 열려도 워커를 껐다 켜지 않고 다시 한다 — 계속 안 되면 멈추고 알린다', async () => {
  const w = await freshWorkDir('kb-portal-consent-')
  const { state, chrome } = portalDown()
  const fake = installFakeKbChrome(chrome)
  const consent = freshConsent()
  const { sj, calls } = createFakeSj({ regs: () => [baseReg()], lookup: () => ({ status: 'ok', consent, note: '총무: 급함' }) })
  let nowMs = Date.now()
  const targets = makeTargets()
  targets[0].flow = { ...targets[0].flow, login: { ...targets[0].flow.login, timeoutMs: 50 } }
  const ctx = makeCtx({
    cfg: kbWorkerCfg({ autoRegisterAfterFax: false, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
    sj,
    targets,
    now: () => new Date(nowMs)
  })
  const seen = new Set()
  await runOnce(ctx, seen)
  assert.match(calls.markRegistrationNote[0].note, /KB 화면이 열리지 않아 다시 시도합니다 \(재시도 1회 .*이전 메모: 총무: 급함$/)
  await runOnce(ctx, seen)
  assert.equal(fake.launches.length, 1)

  state.down = false
  await writeRawConsentPdf(w.downloadDir)
  nowMs += 91_000
  await runOnce(ctx, seen)
  assert.equal(calls.sendConsentFaxSolapi.length, 1, '화면이 열리면 이어서 끝낸다')
  await runOnce(ctx, seen)
  assert.equal(calls.sendConsentFaxSolapi.length, 1)

  // 계속 안 열리는 날
  state.down = true
  const stuck = createFakeSj({ regs: () => [baseReg()], lookup: () => ({ status: 'ok', consent }) })
  // 앞에서 만든 동의서가 없는 상태로 — 있으면 KB 를 열지 않고 팩스만 보낸다
  const w2 = await freshWorkDir('kb-portal-stuck-')
  const cfg2 = { ...ctx.cfg, downloadDir: w2.downloadDir, outDir: w2.outDir, logDir: w2.logDir }
  const ctx2 = { ...ctx, cfg: cfg2, sj: stuck.sj, portalRetries: undefined }
  const seen2 = new Set()
  for (let i = 0; i < 12; i += 1) {
    await runOnce(ctx2, seen2)
    nowMs += 3_600_000
  }
  assert.equal(stuck.calls.markRegistrationNote.length, 6)
  assert.match(stuck.calls.markRegistrationNote.at(-1).note, /처리 실패 — .*PC 워커를 다시 켜면/)
})

test('팩스가 안 나간 뒤 다시 서명받으면 워커를 껐다 켜지 않아도 새 서명으로 다시 처리한다 (같은 서명은 한 번만)', async () => {
  const w = await freshWorkDir('kb-resign-')
  const fake = installFakeKbChrome()
  const reg = baseReg()
  let consent = freshConsent()
  const { sj, calls } = createFakeSj({
    regs: () => [reg],
    lookup: () => ({ status: 'ok', consent }),
    faxResult: { ok: false, error: '사람 확인 대기 시간(10분)이 지나 발송하지 않았습니다.' }
  })
  const ctx = makeCtx({
    cfg: kbWorkerCfg({ autoRegisterStatePath: w.statePath, downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }),
    sj,
    targets: makeTargets(),
    now: () => new Date()
  })
  const seen = new Set()
  const held = new Map()
  await writeRawConsentPdf(w.downloadDir)
  await runOnce(ctx, seen, held)
  assert.equal(calls.sendConsentFaxSolapi.length, 1)

  await runOnce(ctx, seen, held)
  assert.equal(calls.sendConsentFaxSolapi.length, 1, '같은 서명으로는 다시 보내지 않는다')

  consent = { ...freshConsent(), signedAt: new Date(Date.parse(consent.signedAt) + 1).toISOString() }
  await writeRawConsentPdf(w.downloadDir)
  await runOnce(ctx, seen, held)
  assert.equal(calls.sendConsentFaxSolapi.length, 2, '새 서명으로 한 번 더 처리한다')
  assert.equal(fake.launches.length, 2)
})

// ═══════════════════════════════════════════════════════════════════
// 저장된 동의서로 팩스만 — 팩스에서 멈춘 요청은 KB 를 다시 거치지 않는다 (2026-12-29)
// ═══════════════════════════════════════════════════════════════════

/** 1차: 동의서는 만들었지만 팩스 실패 → 2차(워커 재시작)에서 무엇을 하는지 본다. */
async function faxRetryAfterRestart({ between } = {}) {
  const work = await freshWorkDir('kb-saved-')
  await writeRawConsentPdf(work.downloadDir)
  const cfg = kbWorkerCfg({ downloadDir: work.downloadDir, outDir: work.outDir, logDir: work.logDir, autoRegisterAfterFax: false })
  const consent = freshConsent()
  const reg = baseReg()
  const run = async (faxResult) => {
    const chrome = installFakeKbChrome()
    const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: () => ({ status: 'ok', consent }), faxResult })
    await runOnce(makeCtx({ cfg, sj, targets: makeTargets(), confirmSubmit: async () => true }), new Set())
    return { launches: chrome.launches.length, calls }
  }
  // 요약의 처리 시작 시각이 서명 시각보다 뒤가 되게
  consent.signedAt = new Date(Date.now() - 1000).toISOString()
  const first = await run({ ok: false, error: '시험 실패' })
  await writeRawConsentPdf(work.downloadDir)
  await between?.({ work, consent, reg })
  const second = await run({ ok: true, submissionId: 's', fax: '0505-136-4943', target: 'x' })
  return { first, second }
}
const editSummaries = async (work, edit) => {
  const { readdir, readFile } = await import('node:fs/promises')
  const dir = join(work.logDir, 'summaries')
  for (const n of await readdir(dir)) {
    const s = JSON.parse(await readFile(join(dir, n), 'utf8'))
    edit(s)
    await writeFile(join(dir, n), JSON.stringify(s))
  }
}

test('저장된 동의서 — 팩스만 실패한 요청은 KB 에 들어가지 않고 같은 파일을 보낸다', async () => {
  const { first, second } = await faxRetryAfterRestart()
  assert.equal(first.launches, 1)
  assert.equal(second.launches, 0, 'KB 를 다시 열지 않는다')
  const [a] = first.calls.sendConsentFaxSolapi
  const [b] = second.calls.sendConsentFaxSolapi
  assert.equal(b.fileName, a.fileName)
  assert.deepEqual(b.pdfBytes, a.pdfBytes)
  assert.equal(second.calls.markConsentFaxed.length, 1)
})

test('저장된 동의서 — 확인번호가 없던 예전 요약도 서명 뒤에 만든 파일이면 쓴다', async () => {
  const { second } = await faxRetryAfterRestart({ between: ({ work }) => editSummaries(work, (s) => delete s.consentMark) })
  assert.equal(second.launches, 0)
})

for (const [name, between] of [
  ['다시 서명받았으면', ({ consent }) => void (consent.signedAt = new Date().toISOString())],
  ['예전 요약이 지금 서명보다 먼저면', ({ work }) => editSummaries(work, (s) => (delete s.consentMark, (s.at = new Date(Date.now() - 3600e3).toISOString())))],
  ['고객 이름이 바뀌었으면', ({ reg }) => void (reg.customerName = '김시험')],
  ['다른 요청의 요약이면', ({ work }) => editSummaries(work, (s) => (s.registrationId = 'reg-other'))],
  ['서명이 빠진 파일이면', ({ work }) => editSummaries(work, (s) => (s.stamp.signatureIncluded = false))],
  ['시험 실행 파일이면', ({ work }) => editSummaries(work, (s) => (s.dryRun = true))],
  ['쪽수가 다르면', ({ work }) => editSummaries(work, (s) => (s.stamp.pageCount = 2))],
  ['파일이 지워졌으면', async ({ work }) => (await import('node:fs/promises')).rm(work.outDir, { recursive: true }).then(() => mkdir(work.outDir))]
]) {
  test(`저장된 동의서 — ${name} 쓰지 않고 새로 만든다`, async () => {
    const { second } = await faxRetryAfterRestart({ between })
    assert.equal(second.launches, 1)
  })
}

test('팩스를 보낸 뒤 10분이 지나야 첫 고객등록을 시도한다', () => {
  const faxed = Date.parse('2026-12-30T06:09:00Z')
  const tracker = createAutoRegisterTracker()
  const at = (min) => tracker.decide({ key: 'k', manual: false, consentFaxedAt: new Date(faxed).toISOString(), now: new Date(faxed + min * 60_000) })
  assert.equal(at(0).action, 'wait')
  assert.equal(at(9.9).action, 'wait')
  assert.equal(at(9.9).nextAt, '2026-12-30T06:19:00.000Z')
  assert.equal(at(10).action, 'run')
})

test("'가입설계동의서 입력대상 고객' 안내는 실패가 아니라 승인 대기다", () => {
  assert.equal(isConsentPendingMessage('가입설계동의서 입력대상 고객입니다. 가입설계동의서 입력화면으로 이동하시겠습니까?'), true)
  assert.equal(isConsentPendingMessage('정상적으로 등록되었습니다.'), false)
})

test('앱 메모가 [보류]로 시작하면 사람이 지울 때까지 KB 에 들어가지 않고 메모도 그대로 둔다', async () => {
  const w = await freshWorkDir('kb-hold-')
  const fake = installFakeKbChrome()
  const consent = freshConsent()
  const { sj, calls } = createFakeSj({ regs: () => [baseReg()], lookup: () => ({ status: 'ok', consent, note: '[보류] 이름 확인 중' }) })
  const ctx = makeCtx({ cfg: kbWorkerCfg({ downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir }), sj, targets: makeTargets() })
  await runOnce(ctx, new Set())
  assert.equal(fake.launches.length, 0)
  assert.equal(calls.markRegistrationNote.length, 0)
  assert.equal(calls.sendConsentFaxSolapi.length, 0)
})

test('만 14세가 되는 날부터는 어른과 같게 본다', () => {
  const at = new Date('2027-01-01T15:00:00Z') // 한국시간 1월 2일 0시
  assert.equal(mod.isUnder14('130102-3234567', at), false, '만 14세가 되는 날')
  assert.equal(mod.isUnder14('130103-4234567', at), true)
  assert.equal(mod.isUnder14('900101-1234567', at), false)
  assert.equal(mod.isUnder14('', at), false)
})

test('만 14세 미만 — 부모 서명을 법정대리인 칸에 넣어 팩스를 보내고, 양식이 다르면 보내지 않는다', async () => {
  const fontkit = (await import('@pdf-lib/fontkit')).default
  const { readFile } = await import('node:fs/promises')
  const fontBytes = await readFile(resolve(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf'))
  const consentPdf = async (path, name, child) => {
    const doc = await PDFDocument.create()
    doc.registerFontkit(fontkit)
    const font = await doc.embedFont(fontBytes, { subset: true })
    for (let i = 0; i < 3; i += 1) doc.addPage([595, 842])
    const put = (x, y, text) => doc.getPage(2).drawText(text, { x: x * 595, y: (1 - y) * 842, size: 9, font })
    put(0.192, 0.742, name)
    put(0.31, 0.66, '서명(인)')
    if (child) put(0.308, 0.738, '법정대리인란에 서명')
    await writeFile(path, await doc.save())
  }
  const run = async ({ childForm = true, guardian = true } = {}) => {
    const w = await freshWorkDir('kb-child-')
    const chrome = installFakeKbChrome()
    await consentPdf(join(w.downloadDir, 'kb-consent-raw-test.pdf'), '김아이', childForm)
    await consentPdf(join(w.outDir, 'KB손해보험고객등록동의서_홍길동_20270102_140000.pdf'), '홍길동', false)
    const consent = {
      ...freshConsent(),
      signatureDataUrl: '',
      ...(guardian ? { guardian: { name: '김부모', relation: '모', signatureDataUrl: `data:image/png;base64,${SIG_PNG_B64}` } } : {})
    }
    const year = String(new Date().getFullYear() - 5).slice(2)
    const reg = baseReg({ customer: { ...KB_TEST_CUSTOMER, rrn: `${year}0101-3000000` } })
    const { sj, calls } = createFakeSj({ regs: () => [reg], lookup: () => ({ status: 'ok', consent }), faxResult: { ok: true, submissionId: 's', fax: '0505-136-4943', target: 'x' } })
    sj.saveScreenReport = async () => undefined
    await runOnce(
      makeCtx({ cfg: kbWorkerCfg({ downloadDir: w.downloadDir, outDir: w.outDir, logDir: w.logDir, autoRegisterAfterFax: false }), sj, targets: makeTargets() }),
      new Set()
    )
    return { calls, launches: chrome.launches.length }
  }
  const ok = await run()
  assert.equal(ok.calls.sendConsentFaxSolapi.length, 1, JSON.stringify(ok.calls.markRegistrationNote))
  const sent = await PDFDocument.load(ok.calls.sendConsentFaxSolapi[0].pdfBytes)
  assert.equal(sent.getPageCount(), 3)
  for (const bad of [{ childForm: false }, { guardian: false }]) {
    const r = await run(bad)
    assert.equal(r.calls.sendConsentFaxSolapi.length, 0, JSON.stringify(bad))
    assert.match(JSON.stringify(r.calls.markRegistrationNote), /팩스는 보내지 않았습니다/)
  }
})
