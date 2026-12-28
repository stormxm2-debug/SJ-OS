/**
 * 엔팩스 OTP 릴레이 — 문자에서 인증번호 뽑기 · 기기 토큰 · 워커의 화면 입력 단위 테스트.
 * 실행: node --test test/enfaxOtpRelay.test.mjs
 *
 * 실제 엔팩스에도, 실제 문자에도 접속하지 않는다(가짜 크롬 페이지 · 가짜 DB 응답만).
 *
 * 검증 범위
 *  1) 공용 규칙 — 엔팩스 문자만 · 인증번호 4~8자리만, 토큰 모양·상수 시간 비교
 *  2) 워커 도우미 — 입력칸이 없으면 인증번호를 꺼내지 않는다(코드 낭비 방지), 있으면 넣고 확인
 *     · 릴레이를 쓸 수 없으면 예외 없이 unavailable(사람이 직접 입력하는 예전 동작 유지)
 *     · 인증번호 값은 로그에 남지 않는다
 *  3) 설정 — ENFAX_OTP_RELAY 기본 ON·끄기, 확인 간격
 *  4) sjClient — 1회 소비 RPC 호출 · SQL 미적용(함수 없음) 구분 · DRY_RUN 이면 꺼내지 않음
 *  5) enfaxSender — 보안로그인 화면에서 실제로 인증번호를 채우고, 릴레이가 없거나 실패하면
 *     예전처럼 사람 입력을 기다린다
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-enfax-otp-relay-'))

const bundled = await build({
  stdin: {
    contents: `
      export * from './src/shared/insurance/enfaxOtpRelay.ts'
      export * from './workers/kb-automation/src/enfaxOtpRelay.ts'
      export * from './workers/kb-automation/src/enfaxSender.ts'
      export * from './workers/kb-automation/src/config.ts'
      export * from './workers/kb-automation/src/logger.ts'
      export * from './workers/kb-automation/src/sjClient.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@shared': resolve(root, 'src/shared'), '@renderer': resolve(root, 'src/renderer/src') },
  plugins: [
    {
      name: 'fake-playwright',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'playwright', namespace: 'fake' }))
        b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({
          contents:
            'export const chromium = { launchPersistentContext: (d, o) => globalThis.__sjFakeChrome(d, o) }; export default {}',
          loader: 'js'
        }))
      }
    },
    {
      name: 'stub-browser-pdffill',
      setup(b) {
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'pdfFill-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const fillPdf = async () => { throw new Error("stub") }',
          loader: 'js'
        }))
      }
    }
  ]
})
const modFile = join(dir, 'mod.mjs')
await writeFile(modFile, bundled.outputFiles[0].text, 'utf8')
const M = await import(pathToFileURL(modFile).href)

const {
  extractEnfaxOtp,
  hasEnfaxMarker,
  isEnfaxOtpCode,
  buildEnfaxOtpToken,
  parseEnfaxOtpToken,
  constantTimeEquals,
  randomEnfaxOtpSecret,
  tryRelayedEnfaxOtp,
  createLogger,
  loadConfig,
  describeConfig,
  createSjClient,
  sendEnfaxFax,
  ENFAX_OTP_INPUT_SELECTORS,
  ENFAX_OTP_CONFIRM_SELECTORS
} = M

// ── 1) 공용 규칙 ─────────────────────────────────────────────────────────────

test('문자에서 인증번호만 뽑는다 — 엔팩스 문자만, 4~8자리 숫자만', () => {
  assert.equal(hasEnfaxMarker('[엔팩스] 인증번호 123456'), true)
  assert.equal(hasEnfaxMarker('[ENFAX] verification code: 123456'), true)
  assert.equal(hasEnfaxMarker('[KB손해보험] 인증번호 123456'), false)

  assert.equal(extractEnfaxOtp('[엔팩스] 보안로그인 인증번호는 [123456] 입니다.'), '123456')
  assert.equal(extractEnfaxOtp('[엔팩스] 인증번호: 4821 (3분 내 입력)'), '4821')
  assert.equal(extractEnfaxOtp('ENFAX OTP 98765432'), '98765432')
  assert.equal(extractEnfaxOtp('[엔팩스] 인증 887766'), '887766', '인증번호 표시가 없어도 엔팩스 문자면 숫자를 찾는다')
  // 엔팩스 문자가 아니면 아무리 인증번호처럼 보여도 가져오지 않는다.
  assert.equal(extractEnfaxOtp('[삼성화재] 인증번호 123456'), null)
  assert.equal(extractEnfaxOtp('[엔팩스] 잔여 씨앗 1200개 안내'), null, '엔팩스 문자여도 4~8자리 숫자가 없으면 null')
  assert.equal(extractEnfaxOtp(''), null)

  // 6자리를 먼저 고른다(날짜·건수 같은 다른 숫자에 흔들리지 않게).
  assert.equal(extractEnfaxOtp('[엔팩스] 2026-12-28 00:57 인증번호 552211'), '552211')
  for (const code of ['1234', '12345678', ' 12345 ']) assert.equal(isEnfaxOtpCode(code), true, code)
  for (const bad of ['123', '123456789', '12a456', '', '1234 5678']) assert.equal(isEnfaxOtpCode(bad), false, bad)
})

test('기기 토큰 — 직원 ID + 비밀값, 모양이 틀리면 파싱하지 않는다', () => {
  const secret = randomEnfaxOtpSecret()
  assert.match(secret, /^[0-9a-f]{64}$/)
  const staffId = '11111111-1111-4111-8111-111111111111'
  const token = buildEnfaxOtpToken(staffId, secret)
  assert.deepEqual(parseEnfaxOtpToken(token), { staffId, secret })
  assert.deepEqual(parseEnfaxOtpToken(` ${token} `), { staffId, secret })

  for (const bad of ['', 'nope', `${staffId}:`, `:${secret}`, `not-a-uuid:${secret}`, `${staffId}:short`, `${staffId}:${'z'.repeat(64)}`]) {
    assert.equal(parseEnfaxOtpToken(bad), null, bad)
  }
  assert.throws(() => buildEnfaxOtpToken('not-a-uuid', secret), /직원 ID/)
  assert.throws(() => buildEnfaxOtpToken(staffId, 'abc'), /secret/)

  assert.equal(constantTimeEquals('abc', 'abc'), true)
  assert.equal(constantTimeEquals('abc', 'abd'), false)
  assert.equal(constantTimeEquals('abc', 'abcd'), false)
  assert.equal(constantTimeEquals('', ''), true)
})

// ── 2) 워커 도우미 ───────────────────────────────────────────────────────────

/** 화면에 있는 셀렉터만 count 1 — 나머지는 0(없는 칸). fill·click·press 를 기록한다. */
function fakePage({ fields = [], buttons = [], existingValue = '', onFill, onPress } = {}) {
  const recorder = { fills: [], clicks: [], presses: [] }
  const make = (sel) => {
    const present = fields.includes(sel) || buttons.includes(sel)
    const loc = {
      first: () => loc,
      count: async () => (present ? 1 : 0),
      isVisible: async () => present,
      inputValue: async () => (fields.includes(sel) ? existingValue : ''),
      fill: async (value) => {
        recorder.fills.push({ sel, value })
        onFill?.(sel, value)
      },
      press: async (key) => {
        recorder.presses.push({ sel, key })
        onPress?.(sel, key)
      },
      click: async () => {
        recorder.clicks.push(sel)
      }
    }
    return loc
  }
  return { page: { locator: (sel) => make(sel) }, recorder }
}

function quietLogger() {
  const lines = []
  const secrets = new Map()
  return createLogger({ sink: (l) => lines.push(l) })
}

test('입력칸이 없으면 인증번호를 꺼내지 않는다 (코드 낭비 방지)', async () => {
  let claims = 0
  const { page } = fakePage({ fields: [] })
  const outcome = await tryRelayedEnfaxOtp({
    page,
    relay: { claim: async () => (claims += 1, { ok: true, code: '123456', createdAt: null }) },
    logger: quietLogger()
  })
  assert.equal(outcome.kind, 'idle')
  assert.equal(claims, 0, '인증번호 칸을 못 찾았으면 DB 에서 꺼내지 않는다')
})

test('입력칸에 이미 값이 있으면 인증번호를 꺼내지 않는다 (사람이 입력한 값을 덮어쓰지 않는다)', async () => {
  let claims = 0
  const { page, recorder } = fakePage({ fields: [ENFAX_OTP_INPUT_SELECTORS[0]], existingValue: '999999' })
  const outcome = await tryRelayedEnfaxOtp({
    page,
    relay: { claim: async () => (claims += 1, { ok: true, code: '123456', createdAt: null }) },
    logger: quietLogger()
  })
  assert.equal(outcome.kind, 'idle')
  assert.equal(claims, 0)
  assert.equal(recorder.fills.length, 0)
})

test('입력칸이 있고 인증번호가 왔으면 넣고 확인 버튼을 누른다 — 값은 로그에 남기지 않는다', async () => {
  const logger = quietLogger()
  const { page, recorder } = fakePage({
    fields: [ENFAX_OTP_INPUT_SELECTORS[0]],
    buttons: [ENFAX_OTP_CONFIRM_SELECTORS[0]]
  })
  const outcome = await tryRelayedEnfaxOtp({
    page,
    relay: { claim: async () => ({ ok: true, code: '731904', createdAt: new Date().toISOString() }) },
    logger
  })
  assert.deepEqual(outcome, { kind: 'filled', submitted: true })
  assert.deepEqual(recorder.fills, [{ sel: ENFAX_OTP_INPUT_SELECTORS[0], value: '731904' }])
  assert.deepEqual(recorder.clicks, [ENFAX_OTP_CONFIRM_SELECTORS[0]])
  const logged = logger.lines.join('\n')
  assert.match(logged, /인증번호를 보안로그인 화면\(1번 후보\)에 입력했습니다/)
  assert.ok(!logged.includes('731904'), '로그에 인증번호 평문 금지')
  // 이후 다른 로그에 인증번호가 섮여도 가려진다(Logger.secret 등록).
  logger.info('시험용 줄 731904')
  assert.ok(!logger.lines.join('\n').includes('731904'))
  assert.match(logger.lines.join('\n'), /\[엔팩스 인증번호\]/)
})

test('확인 버튼이 없으면 Enter 로 제출하고, Enter 도 실패하면 사람에게 확인을 부탁한다', async () => {
  const withEnter = fakePage({ fields: [ENFAX_OTP_INPUT_SELECTORS[1]] })
  const ok = await tryRelayedEnfaxOtp({
    page: withEnter.page,
    relay: { claim: async () => ({ ok: true, code: '112233', createdAt: null }) },
    logger: quietLogger()
  })
  assert.deepEqual(ok, { kind: 'filled', submitted: true })
  assert.deepEqual(withEnter.recorder.presses, [{ sel: ENFAX_OTP_INPUT_SELECTORS[1], key: 'Enter' }])

  const noEnter = fakePage({
    fields: [ENFAX_OTP_INPUT_SELECTORS[0]],
    onPress: () => {
      throw new Error('not pressable')
    }
  })
  const logger = quietLogger()
  const partial = await tryRelayedEnfaxOtp({
    page: noEnter.page,
    relay: { claim: async () => ({ ok: true, code: '445566', createdAt: null }) },
    logger
  })
  assert.deepEqual(partial, { kind: 'filled', submitted: false })
  assert.match(logger.lines.join('\n'), /\[확인\]을 눌러 주세요/)
  assert.ok(!logger.lines.join('\n').includes('445566'))
})

test('인증번호가 아직 안 왔으면 idle — 다음 차례에 다시 본다', async () => {
  const { page, recorder } = fakePage({ fields: [ENFAX_OTP_INPUT_SELECTORS[0]] })
  for (const claim of [
    async () => ({ ok: true, code: null, createdAt: null }),
    async () => ({ ok: true, code: '', createdAt: null })
  ]) {
    const outcome = await tryRelayedEnfaxOtp({ page, relay: { claim }, logger: quietLogger() })
    assert.equal(outcome.kind, 'idle')
  }
  assert.equal(recorder.fills.length, 0)
})

test('릴레이를 쓸 수 없거나 값이 이상하면 예외 없이 알려 준다(사람이 직접 입력하는 예전 동작 유지)', async () => {
  const { page, recorder } = fakePage({ fields: [ENFAX_OTP_INPUT_SELECTORS[0]] })

  const missing = await tryRelayedEnfaxOtp({
    page,
    relay: {
      claim: async () => ({ ok: false, code: null, createdAt: null, unavailable: true, error: 'OTP 릴레이 함수가 아직 없습니다' })
    },
    logger: quietLogger()
  })
  assert.equal(missing.kind, 'unavailable')
  assert.match(missing.detail, /함수/)

  const thrown = await tryRelayedEnfaxOtp({
    page,
    relay: {
      claim: async () => {
        throw new Error('network down')
      }
    },
    logger: quietLogger()
  })
  assert.equal(thrown.kind, 'unavailable')

  const logger = quietLogger()
  const weird = await tryRelayedEnfaxOtp({
    page,
    relay: { claim: async () => ({ ok: true, code: 'abc-def', createdAt: null }) },
    logger
  })
  assert.equal(weird.kind, 'failed')
  assert.equal(recorder.fills.length, 0, '형식이 틀린 값은 화면에 넣지 않는다')
  assert.ok(!logger.lines.join('\n').includes('abc-def'))
})

test('입력칸에 값을 넣지 못하면 failed — 코드를 버렸다고 조용히 넘어가지 않는다', async () => {
  const { page } = fakePage({
    fields: [ENFAX_OTP_INPUT_SELECTORS[0]],
    onFill: () => {
      throw new Error('readonly')
    }
  })
  const outcome = await tryRelayedEnfaxOtp({
    page,
    relay: { claim: async () => ({ ok: true, code: '998877', createdAt: null }) },
    logger: quietLogger()
  })
  assert.equal(outcome.kind, 'failed')
})

// ── 3) 설정 ─────────────────────────────────────────────────────────────────

test('설정 — OTP 릴레이는 기본 ON, ENFAX_OTP_RELAY=false 로 끈다', () => {
  const baseDir = join(root, 'workers/kb-automation')
  const on = loadConfig({ KB_FAX_MODE: 'enfax' }, { baseDir })
  assert.deepEqual(on.enfaxOtpRelay, { enabled: true, pollMs: 2000 })
  assert.match(describeConfig(on), /엔팩스OTP릴레이=ON/)

  const off = loadConfig({ KB_FAX_MODE: 'enfax', ENFAX_OTP_RELAY: 'false' }, { baseDir })
  assert.equal(off.enfaxOtpRelay.enabled, false)
  assert.match(describeConfig(off), /엔팩스OTP릴레이=OFF/)

  const custom = loadConfig({ KB_FAX_MODE: 'enfax', ENFAX_OTP_RELAY_POLL_MS: '3500' }, { baseDir })
  assert.equal(custom.enfaxOtpRelay.pollMs, 3500)
  const broken = loadConfig({ ENFAX_OTP_RELAY_POLL_MS: '-5' }, { baseDir })
  assert.equal(broken.enfaxOtpRelay.pollMs, 2000, '잘못된 간격은 기본값')
})

// ── 4) sjClient — 1회 소비 RPC ──────────────────────────────────────────────

const STAFF = '11111111-1111-4111-8111-111111111111'

function fakeSj({ rpcResult, rpcError = null, onRpc } = {}) {
  return createSjClient({
    client: {
      from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }),
      storage: { from: () => ({ upload: async () => ({ error: null }) }) },
      rpc: async (fn, args) => {
        onRpc?.(fn, args)
        if (rpcError) return { data: null, error: rpcError }
        return { data: rpcResult, error: null }
      }
    },
    dryRun: false,
    staffId: STAFF,
    functionsUrl: 'https://x/functions/v1',
    anonKey: 'anon'
  })
}

test('sjClient — 인증번호 1건을 꺼내고, 없으면 code null', async () => {
  const calls = []
  const found = await fakeSj({ rpcResult: [{ code: '135790', created_at: '2026-12-28T00:00:00Z' }], onRpc: (f, a) => calls.push([f, a]) }).claimLatestEnfaxOtp()
  assert.deepEqual(found, { ok: true, code: '135790', createdAt: '2026-12-28T00:00:00Z' })
  assert.deepEqual(calls[0], ['claim_latest_enfax_otp', { p_staff_id: STAFF }])

  const empty = await fakeSj({ rpcResult: [] }).claimLatestEnfaxOtp()
  assert.deepEqual(empty, { ok: true, code: null, createdAt: null })
})

test('sjClient — SQL 미적용(함수 없음)·권한 없음은 unavailable, DRY_RUN 이면 꺼내지 않는다', async () => {
  const missing = await fakeSj({
    rpcError: { code: 'PGRST202', message: 'Could not find the function public.claim_latest_enfax_otp' }
  }).claimLatestEnfaxOtp()
  assert.equal(missing.unavailable, true)
  assert.match(missing.error, /20261228_enfax_otp_relay\.sql/)

  const denied = await fakeSj({ rpcError: { code: '42501', message: 'permission denied' } }).claimLatestEnfaxOtp()
  assert.equal(denied.unavailable, true)

  let rpcCalled = 0
  const dry = createSjClient({
    client: { from: () => ({}), storage: { from: () => ({}) }, rpc: async () => (rpcCalled += 1, { data: [], error: null }) },
    dryRun: true,
    staffId: STAFF,
    functionsUrl: 'https://x/functions/v1',
    anonKey: 'anon'
  })
  assert.deepEqual(await dry.claimLatestEnfaxOtp(), { ok: true, code: null, createdAt: null })
  assert.equal(rpcCalled, 0, 'DRY_RUN 에서는 실제 인증번호를 버리지 않는다')
})

// ── 5) enfaxSender — 로그인 화면에서 실제로 채우는지 ─────────────────────────

const SEND = 'https://www.enfax.com/fax/view/send'
const LOGIN = 'https://www.enfax.com/common/login'
globalThis.__sjFakeChrome = async (profileDir) => globalThis.__sjRuns.get(profileDir).context

/** 로그인 화면 + 보안로그인(인증번호) 화면만 흉내내는 가짜 엔팩스 창. */
function fakeLoginEnfax({ withOtpField = true, onOtpFilled } = {}) {
  const state = { url: LOGIN, closed: false, filled: [], clicks: [], otpValue: '' }
  const handlers = {}
  const present = (sel) => {
    if (sel === 'body') return true
    if (['#userId', '#userPwd', '#btnLogin'].includes(sel)) return true
    if (withOtpField && ENFAX_OTP_INPUT_SELECTORS.includes(sel)) return true
    return false
  }
  const locator = (sel) => {
    const loc = {
      first: () => loc,
      locator: (x) => locator(x),
      count: async () => (present(sel) ? 1 : 0),
      isVisible: async () => present(sel),
      isChecked: async () => true,
      waitFor: async () => {},
      inputValue: async () => (ENFAX_OTP_INPUT_SELECTORS.includes(sel) ? state.otpValue : ''),
      fill: async (value) => {
        state.filled.push({ sel, value })
        if (ENFAX_OTP_INPUT_SELECTORS.includes(sel)) {
          state.otpValue = value
          onOtpFilled?.(value)
        }
      },
      press: async () => {},
      click: async () => {
        state.clicks.push(sel)
      },
      setInputFiles: async () => {},
      innerText: async () => (sel === 'body' ? '휴대폰 본인 인증번호를 입력해 주세요 (보안로그인)' : '')
    }
    return loc
  }
  const page = {
    on: (name, fn) => (handlers[name] = fn),
    url: () => state.url,
    isClosed: () => state.closed,
    goto: async () => undefined,
    setDefaultTimeout() {},
    locator,
    screenshot: async () => {}
  }
  return {
    state,
    context: {
      pages: () => [page],
      exposeBinding: async () => undefined,
      addInitScript: async () => undefined,
      close: async () => undefined
    }
  }
}

let n = 0
function loginRun(opts = {}) {
  const profileDir = join(dir, `p${(n += 1)}`)
  const fake = fakeLoginEnfax(opts)
  globalThis.__sjRuns = globalThis.__sjRuns ?? new Map()
  globalThis.__sjRuns.set(profileDir, fake)
  return { profileDir, fake }
}

async function loginSend({ relay, loginTimeoutMs = 2600, ...opts } = {}) {
  const { profileDir, fake } = loginRun(opts)
  const logger = quietLogger()
  const result = await sendEnfaxFax({
    pdfPath: join(dir, 'a.pdf'),
    receiverNumber: '0505-000-0000',
    receiverName: '시험보험',
    subject: '시험',
    logDir: dir,
    loginTimeoutMs,
    logger,
    otpRelay: relay,
    config: { loginId: 'id', loginPassword: 'pw', senderNumber: '', chromeProfileDir: profileDir, confirmBeforeSend: true }
  })
  return { result, fake, logger }
}

await writeFile(join(dir, 'a.pdf'), 'pdf')

test('enfaxSender — 보안로그인 화면에서 문자로 온 인증번호를 자동 입력한다(로그에는 값 없음)', async () => {
  let claims = 0
  const { result, fake, logger } = await loginSend({
    relay: {
      pollMs: 500,
      claim: async () => {
        claims += 1
        return { ok: true, code: '246810', createdAt: new Date().toISOString() }
      }
    }
  })
  assert.ok(claims >= 1, '릴레이를 실제로 확인했다')
  assert.deepEqual(
    fake.state.filled.filter((f) => ENFAX_OTP_INPUT_SELECTORS.includes(f.sel)),
    [{ sel: ENFAX_OTP_INPUT_SELECTORS[0], value: '246810' }]
  )
  assert.equal(result.ok, false, '가짜 화면은 로그인이 끝나지 않으므로 발송하지 않는다')
  assert.match(result.detail, /로그인 대기 시간/)
  const logged = logger.lines.join('\n')
  assert.match(logged, /엔팩스 인증번호 문자가 오면 워커가 열린 창에 자동으로 입력합니다/)
  assert.match(logged, /자동으로 넣고 확인했습니다|인증번호를 입력칸에 넣었습니다/)
  assert.ok(!logged.includes('246810'), '인증번호는 로그에 남기지 않는다')
  assert.equal(claims, 1, '한 번 입력한 뒤에는 더 꺼내지 않는다')
})

test('enfaxSender — 릴레이가 없으면 예전처럼 사람이 직접 입력하도록 안내하고 기다린다', async () => {
  const { result, fake, logger } = await loginSend({ relay: null })
  assert.equal(fake.state.filled.filter((f) => ENFAX_OTP_INPUT_SELECTORS.includes(f.sel)).length, 0)
  assert.equal(result.ok, false)
  assert.match(logger.lines.join('\n'), /직접 입력해 주세요/)
})

test('enfaxSender — 릴레이가 실패해도 로그인 대기는 계속된다(수동 입력 경로 보존)', async () => {
  const { result, logger, fake } = await loginSend({
    relay: {
      pollMs: 500,
      claim: async () => ({ ok: false, code: null, createdAt: null, unavailable: true, error: 'OTP 릴레이 함수가 아직 없습니다' })
    }
  })
  assert.equal(result.ok, false)
  const logged = logger.lines.join('\n')
  assert.match(logged, /OTP 릴레이를 쓸 수 없습니다/)
  assert.match(logged, /직접 입력해 주세요/)
  assert.equal(fake.state.filled.filter((f) => ENFAX_OTP_INPUT_SELECTORS.includes(f.sel)).length, 0)
})

test('enfaxSender — 인증번호 칸이 아직 없으면 릴레이를 불러도 코드를 버리지 않는다', async () => {
  let claims = 0
  const { result } = await loginSend({
    withOtpField: false,
    relay: {
      pollMs: 500,
      claim: async () => (claims += 1, { ok: true, code: '246810', createdAt: null })
    }
  })
  assert.equal(result.ok, false)
  assert.equal(claims, 0)
})

/**
 * 아이디 화면 → 2차 인증 화면(주소·칸 이름을 모름) → 로그인됨 순서로 바뀌는 가짜 창.
 * screens: 차례로 보이는 화면. 'auth' 단계는 authMs 뒤에 사람이 마친 것으로 친다.
 */
async function authStepSend({ mainText = '팩스 보내기', loggedInBy = 'value', authPath = '/common/secure/login', mainPath = '/main', start = 'login', authText = '휴대폰 인증번호를 입력해 주세요', authMs = 1500, loginTimeoutMs = 9000, alertMessage } = {}) {
  const profileDir = join(dir, `p${(n += 1)}`)
  const state = { screen: start, authAt: 0, gotosDuringAuth: 0, closedDuringAuth: false }
  const handlers = {}
  const enterAuth = () => {
    state.screen = 'auth'
    state.authAt = Date.now()
    if (alertMessage) handlers.dialog?.({ message: () => alertMessage, type: () => 'alert', accept: async () => {}, dismiss: async () => {} })
  }
  if (start === 'auth') state.authAt = Date.now()
  const tick = () => {
    if (state.screen === 'auth' && authMs != null && Date.now() - state.authAt >= authMs) state.screen = 'main'
  }
  const present = (sel) => {
    tick()
    if (sel === 'body') return true
    if (['#userId', '#userPwd', '#btnLogin'].includes(sel)) return state.screen === 'login'
    if (sel === '#btnLogout, #btnMainLogout') return loggedInBy === 'button' && (state.screen === 'main' || state.screen === 'send')
    if (sel === '#faxReceiverNumber') return state.screen === 'send'
    return false
  }
  const locator = (sel) => {
    const loc = {
      first: () => loc,
      locator,
      count: async () => (present(sel) ? 1 : 0),
      isVisible: async () => present(sel),
      isChecked: async () => true,
      waitFor: async () => {
        if (!present(sel)) throw new Error('timeout')
      },
      inputValue: async () => '',
      fill: async () => {},
      press: async () => {},
      click: async () => {
        if (sel === '#btnLogin') enterAuth()
      },
      setInputFiles: async () => {},
      // 수신자 추가까지 가면(=로그인 통과) 목록 0건으로 끝낸다 — 실제 발송은 하지 않는다
      innerText: async () => (tick(), sel === 'body' ? (state.screen === 'auth' ? authText : mainText) : '0')
    }
    return loc
  }
  const urls = { login: LOGIN, auth: `https://www.enfax.com${authPath}`, main: `https://www.enfax.com${mainPath}`, send: SEND }
  const page = {
    on: (name, fn) => (handlers[name] = fn),
    url: () => (tick(), urls[state.screen]),
    isClosed: () => false,
    goto: async () => {
      tick()
      if (state.screen === 'main') state.screen = 'send'
      else if (state.screen === 'auth' && state.opened) state.gotosDuringAuth += 1
      state.opened = true
    },
    setDefaultTimeout() {},
    evaluate: async () => (tick(), loggedInBy === 'value' && (state.screen === 'main' || state.screen === 'send')),
    locator,
    screenshot: async () => {}
  }
  const context = {
    pages: () => [page],
    exposeBinding: async () => undefined,
    addInitScript: async () => undefined,
    close: async () => {
      state.closedDuringAuth = state.screen === 'auth'
    }
  }
  globalThis.__sjRuns = globalThis.__sjRuns ?? new Map()
  globalThis.__sjRuns.set(profileDir, { context })
  const logger = quietLogger()
  const result = await sendEnfaxFax({
    pdfPath: join(dir, 'a.pdf'),
    receiverNumber: '0505-000-0000',
    receiverName: '시험보험',
    subject: '시험',
    logDir: dir,
    loginTimeoutMs,
    logger,
    config: { loginId: 'id', loginPassword: 'pw', senderNumber: '', chromeProfileDir: profileDir, confirmBeforeSend: true }
  })
  return { result, state, logged: logger.lines.join('\n') }
}
/** 로그인을 지나 팩스 보내기 화면의 수신번호 추가까지 갔다는 뜻 */
const PASSED_LOGIN = /받는사람 목록에 추가하지 못했습니다/

test('enfaxSender — 아이디 화면 뒤에 뜬 2차 인증을 마칠 때까지 기다렸다가 이어간다 (2026-12-29)', async () => {
  const r = await authStepSend()
  assert.match(r.result.detail, PASSED_LOGIN)
  assert.equal(r.state.gotosDuringAuth, 0, '인증 중에는 다른 화면으로 넘어가지 않는다')
  assert.match(r.logged, /인증번호를 직접 입력해 주세요/)
})

test('enfaxSender — 인증을 마친 화면에 보안로그인 글자가 있어도 끝난 것을 알아챈다 (2026-12-29)', async () => {
  const r = await authStepSend({ mainText: '보안로그인 설정 · 인증번호 안내' })
  assert.match(r.result.detail, PASSED_LOGIN)
})

test('enfaxSender — 로그인 값이 없는 화면은 로그아웃 단추로 알아챈다', async () => {
  const r = await authStepSend({ loggedInBy: 'button', mainText: '보안로그인 설정' })
  assert.match(r.result.detail, PASSED_LOGIN)
})

test('enfaxSender — 저장된 로그인으로 들어갔는데 바로 2차 인증이 떠도 기다린다', async () => {
  const r = await authStepSend({ start: 'auth' })
  assert.match(r.result.detail, PASSED_LOGIN)
  assert.equal(r.state.gotosDuringAuth, 0)
})

test('enfaxSender — 안내 문구를 모르는 화면이어도 창을 닫지 않고 기다린다', async () => {
  const r = await authStepSend({ authPath: '/user/step2', authText: '계속하려면 진행해 주세요', authMs: 6500, loginTimeoutMs: 12000 })
  assert.match(r.result.detail, PASSED_LOGIN)
  assert.match(r.logged, /처음 보는 화면이 떠 있습니다\(\/user\/step2\)/)
})

test('enfaxSender — 인증번호를 한 번 잘못 넣어도 끝내지 않는다', async () => {
  const r = await authStepSend({ alertMessage: '인증번호가 일치하지 않습니다.' })
  assert.match(r.result.detail, PASSED_LOGIN)
})

test('enfaxSender — 비밀번호가 틀리면 기다리지 않고 바로 끝낸다', async () => {
  const r = await authStepSend({ alertMessage: '아이디 또는 비밀번호가 일치하지 않습니다. 5회 오류 시 본인인증이 필요합니다.' })
  assert.match(r.result.detail, /엔팩스 로그인 실패/)
})

test('enfaxSender — 끝내 인증하지 않으면 보내지 않고 이유를 남긴다', async () => {
  const r = await authStepSend({ authMs: null, loginTimeoutMs: 2500 })
  assert.equal(r.result.ok, false)
  assert.ok(!r.result.unconfirmed)
  assert.match(r.result.detail, /2차 인증\(휴대폰 인증번호\)을 마치지 못해 팩스를 보내지 않았습니다/)
})

// ── 6) 폰 SJ OTP 앱 문자(otp_codes)로 [인증번호 받기]부터 자동 ──────────────

const T = (sec) => new Date(Date.UTC(2026, 11, 28, 16, 0, sec)).toISOString()
const noInbox = async () => ({ ok: false, code: null, createdAt: null, unavailable: true })

test('createEnfaxSmsRelay — 요청 전에 와 있던 번호는 쓰지 않고, 새 번호만 한 번 준다', async () => {
  let latest = { code: '11111', createdAt: T(1) }
  const relay = M.createEnfaxSmsRelay({ latestSms: async () => latest, claimInbox: noInbox })
  assert.equal(await relay.prepare(), true)
  assert.equal((await relay.claim()).code, null)
  latest = { code: '22222', createdAt: T(30) }
  assert.equal((await relay.claim()).code, '22222')
  assert.equal((await relay.claim()).code, null)
})

test('createEnfaxSmsRelay — 문자를 조회할 수 없으면 준비되지 않은 것으로 알린다', async () => {
  const relay = M.createEnfaxSmsRelay({
    latestSms: async () => {
      throw new Error('x')
    },
    claimInbox: noInbox
  })
  assert.equal(await relay.prepare(), false)
  assert.equal((await relay.claim()).unavailable, true)
})

test('latestEnfaxOtpSms — 내 엔팩스 문자만 읽는다(KB·남의 번호 제외)', async () => {
  const rows = [
    { staff_id: 'me', code: '999999', created_at: T(50), raw: '[KB손해보험] 인증번호 [999999]' },
    { staff_id: 'other', code: '88888', created_at: T(45), raw: '[엔팩스] 보안로그인 인증번호[88888]' },
    { staff_id: 'me', code: '777777', created_at: T(42), raw: null },
    { staff_id: 'me', code: '12345', created_at: T(40), raw: '[Web발신]\n[엔팩스] 보안로그인 인증번호[12345]\n본인 아닐 경우 1599-0000로 즉시 신고요망' }
  ]
  const q = { select: () => q, eq: () => q, order: () => q, limit: async () => ({ data: rows, error: null }) }
  const sj = M.createSjClient({ client: { from: () => q, storage: {} }, dryRun: false, staffId: 'me' })
  assert.deepEqual(await sj.latestEnfaxOtpSms(), { code: '12345', createdAt: T(40) })
})

/** 셀렉터 묶음별로 보이는 개수·동작만 정해 두는 가짜 화면 */
function fakeAuthPage({ url = 'https://www.enfax.com/common/secure/login', on = {} } = {}) {
  const clicks = []
  const locator = (sel) => {
    const key = sel.includes('인증번호 받기') ? 'request' : sel.includes('jconfirm-content') ? 'alert' : sel.includes('jconfirm-buttons') ? 'ok' : sel
    const loc = {
      first: () => loc,
      count: async () => (key === 'alert' ? (on.alert ? 1 : 0) : (on[key] ?? 0)),
      isVisible: async () => true,
      innerText: async () => on.alert ?? '',
      click: async () => void clicks.push(key),
      fill: async () => {},
      press: async () => {}
    }
    return loc
  }
  return { page: { url: () => url, locator }, clicks }
}

test('requestEnfaxOtp — 보안로그인 화면에서 단추가 하나일 때만 누른다', async () => {
  for (const [opts, want] of [
    [{ on: { request: 1 } }, true],
    [{ on: { request: 2 } }, false],
    [{ on: {} }, false],
    [{ on: { request: 1 }, url: 'https://www.enfax.com/fax/view/send' }, false]
  ]) {
    const f = fakeAuthPage(opts)
    assert.equal(await M.requestEnfaxOtp(f.page), want)
    assert.equal(f.clicks.length, want ? 1 : 0)
  }
})

test('closeEnfaxOtpAlert — 아는 안내만 닫고 모르는 안내는 사람에게 남긴다', async () => {
  for (const [alert, ok, want, clicked] of [
    [undefined, 0, 'none', 0],
    ['인증번호가 발송되었습니다.', 1, 'sent', 1],
    ['인증번호는 1분에 1회만 요청할 수 있습니다.', 1, 'wait', 1],
    ['인증번호가 일치하지 않습니다.', 1, 'wrong', 1],
    ['회원정보를 변경해 주세요.', 1, 'unknown', 0],
    ['인증번호가 발송되었습니다. 계속할까요?', 2, 'unknown', 0]
  ]) {
    const f = fakeAuthPage({ on: { alert, ok } })
    assert.equal(await M.closeEnfaxOtpAlert(f.page), want, String(alert))
    assert.equal(f.clicks.length, clicked)
  }
})

test('소스 불변식 — 엣지·워커 어디에도 인증번호를 로그·응답에 넣지 않는다', async () => {
  const { readFile } = await import('node:fs/promises')
  const edge = await readFile(join(root, 'supabase/functions/ingest-enfax-otp/index.ts'), 'utf8')
  const sender = await readFile(join(root, 'workers/kb-automation/src/enfaxSender.ts'), 'utf8')
  const helper = await readFile(join(root, 'workers/kb-automation/src/enfaxOtpRelay.ts'), 'utf8')
  // 응답에 code 를 넣지 않는다(성공 응답은 ok·reason·expiresIn 뿐).
  assert.ok(!/json\(\{[^}]*code/.test(edge), '엣지 응답에 인증번호 금지')
  assert.ok(!/console\.(log|warn|error)\([^)]*text/.test(edge), '엣지 로그에 문자 원문 금지')
  // 인증번호를 비밀값으로 등록한다.
  assert.match(helper, /logger\.secret\(code/)
  // 수동 입력 안내가 남아 있다(릴레이가 없거나 실패해도 사람이 입력할 수 있어야 한다).
  assert.match(sender, /ENFAX_OTP_RELAY_OFF_NOTICE/)
})
