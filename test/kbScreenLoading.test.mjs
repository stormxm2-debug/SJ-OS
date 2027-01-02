/**
 * 보험사 화면 로딩 대기 테스트 — 실제 KB·서버에는 접속하지 않는다(가짜 화면, 합성 값만).
 * 실행: node --test test/kbScreenLoading.test.mjs
 *
 *  1) 로딩 막에 가려 못 누른 것만 다시 누른다 — 한 번이라도 눌렸을 수 있으면 다시 누르지 않는다
 *  2) 로그인 → 인증 → 고객동의까지: 로딩이 15초를 넘어도 이어서 진행한다
 *  3) 앱 메모에는 긴 영어 기록 대신 짧은 한국어와 단서만 남긴다
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = await mkdtemp(join(tmpdir(), 'sj-kb-loading-'))
const built = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/kbClick.ts'
      export { typeAndVerify } from './workers/kb-automation/src/kbInput.ts'
      export { runRegistrationSession } from './workers/kb-automation/src/kbRunner.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  logLevel: 'silent',
  alias: { '@renderer': join(root, 'src/renderer/src'), '@shared': join(root, 'src/shared') },
  plugins: [
    {
      name: 'pw',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'pw', namespace: 'pw' }))
        b.onLoad({ filter: /.*/, namespace: 'pw' }, () => ({
          contents: 'export const chromium = { launchPersistentContext: () => globalThis.__chrome() }'
        }))
        b.onResolve({ filter: /\/ozAutoSave$/ }, () => ({ path: 'oz', namespace: 'oz' }))
        b.onLoad({ filter: /.*/, namespace: 'oz' }, () => ({ contents: 'export const startOzAutoSave = async (o) => globalThis.__oz(o)' }))
      }
    }
  ]
})
await writeFile(join(work, 'mod.mjs'), built.outputFiles[0].text)
const m = await import(pathToFileURL(join(work, 'mod.mjs')).href)

const E = '\u001b'
/** 2026-12-28 노트북에서 실제로 난 오류의 모양(고객 정보 없음) */
const blocked = (id, extra = '') =>
  `locator.click: Timeout 15000ms exceeded.\nCall log:\n${E}[2m  - waiting for locator('role=link[name=/고객동의/]').first()${E}[22m\n` +
  `${E}[2m    - locator resolved to <a href="javascript:void(null);" id="mf_wfm_mainFrame_lnbFrame_generatorGA1Tier_0_menuNm">고객동의</a>${E}[22m\n` +
  `${E}[2m  - attempting click action${E}[22m\n${extra}` +
  `${E}[2m    - <div class="w2group " id="${id}"></div> from <div class="w2wframe " id="mf_wfm_processMsg">…</div> subtree intercepts pointer events${E}[22m\n` +
  `${E}[2m  - retrying click action${E}[22m\n${E}[2m    - waiting 500ms${E}[22m\n`
const LOADING = 'mf_wfm_processMsg_loadingBoxDim'
const USER_LOADING = 'mf_wfm_processMsg_userLoadingBoxDim'
const POPUP = 'mf_wfm_processMsg_modalPopupDim'

test('로딩 막에 가려 누르지 못한 것만 다시 누를 수 있다', () => {
  assert.equal(m.isBlockedByLoading(blocked(LOADING)), true)
  assert.equal(m.isBlockedByLoading(blocked(USER_LOADING)), true)
  assert.equal(m.isBlockedByLoading(blocked(POPUP)), false, '안내 팝업은 로딩이 아니다')
  assert.equal(m.isBlockedByLoading(blocked(LOADING) + blocked(POPUP)), false, '마지막에 가린 것이 기준')
  assert.equal(m.isBlockedByLoading(blocked(LOADING, '    - performing click action\n')), true, '눌리기 전에 막힌 시도')
  assert.equal(m.isBlockedByLoading(`${blocked(LOADING)}  - performing click action\n`), false, '눌렸을 수 있다')
  assert.equal(
    m.isBlockedByLoading(`${blocked(LOADING)}  - performing click action\n  - click action done\n  - waiting for scheduled navigations to finish\n`),
    false
  )
  assert.equal(m.isBlockedByLoading("locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator('#x')"), false)
  assert.equal(m.isBlockedByLoading(''), false)
})

/** errors 순서대로 실패하다가 다 쓰면 성공하는 단추 */
const button = (...errors) => {
  const b = {
    tries: 0,
    timeouts: [],
    click: async (o) => {
      b.tries += 1
      b.timeouts.push(o?.timeout)
      const e = errors.shift()
      if (e) throw new Error(e)
    }
  }
  return b
}

test('로딩이 끝나면 한 번만 누르고, 다른 이유면 바로 멈추고, 끝까지 안 끝나면 이유를 알린다', async () => {
  let told = 0
  const slow = button(blocked(LOADING), blocked(USER_LOADING), blocked(LOADING))
  await m.clickWhenLoaded(slow, { onWaiting: () => (told += 1) })
  assert.equal(slow.tries, 4)
  assert.equal(slow.timeouts[0], 15000)
  assert.equal(told, 1, '안내는 한 번만')

  const pressed = button(`${blocked(LOADING)}  - performing click action\n  - click action done\n`)
  await assert.rejects(m.clickWhenLoaded(pressed), /Timeout 15000ms/)
  assert.equal(pressed.tries, 1, '눌렸을 수 있으면 다시 누르지 않는다')

  const popup = button(blocked(POPUP))
  await assert.rejects(m.clickWhenLoaded(popup), /modalPopupDim/)
  assert.equal(popup.tries, 1)

  const stuck = { click: async () => { await new Promise((r) => setTimeout(r, 20)); throw new Error(blocked(LOADING)) } }
  await assert.rejects(m.clickWhenLoaded(stuck, { maxWaitMs: 100 }), (e) => {
    assert.equal(e.name, 'ScreenLoadingTimeoutError')
    return /로딩이 .*끝나지 않았습니다.*다시 켜면/.test(e.message)
  })
})

test('입력칸도 로딩이 끝난 뒤에 누르고 입력한다', async () => {
  const b = button(blocked(LOADING))
  let v = ''
  const field = {
    click: b.click,
    fill: async (s) => (v = s),
    pressSequentially: async (s) => (v += s),
    press: async () => {},
    inputValue: async () => v
  }
  assert.equal(await m.typeAndVerify(field, '8001011234567', 0), true)
  assert.equal(b.tries, 2)
})

test('앱 메모 — 짧은 한국어와 단서만 남긴다', () => {
  const memo = m.briefScreenError(blocked(POPUP))
  assert.equal(memo, `보험사 화면이 15초 안에 반응하지 않았습니다 (대상: role=link[name=/고객동의/] · 가린 것: ${POPUP}).`)
  assert.match(m.briefScreenError('locator.click: Target page, context or browser has been closed\nCall log:\n  - x'), /도중에 닫혔습니다/)
  assert.equal(m.briefScreenError('OTP 확인 버튼을 찾지 못했습니다 — kb-flow.json'), 'OTP 확인 버튼을 찾지 못했습니다 — kb-flow.json')
  const loading = new m.ScreenLoadingTimeoutError(90000).message
  assert.equal(m.briefScreenError(loading), loading)
  assert.match(loading, /90초/)
})

test('로그인 → 인증 → 고객동의 — 로딩이 길어도 단추를 한 번씩만 누르고 다음으로 간다', async () => {
  const clicks = []
  const tries = {}
  // 고객동의: 로딩 막에 두 번 막힘 · 동의서출력 탭: 로딩이 끝나야 나타남(제한 시간 0.3초보다 늦게)
  let tabAt = Infinity
  const locator = (sel) => {
    const visible = () => {
      if (/processMsg/.test(sel)) return Date.now() < tabAt
      return sel === '#tab' ? Date.now() >= tabAt + 300 : true
    }
    const loc = {
      count: async () => (visible() ? 1 : 0),
      isVisible: async () => visible(),
      fill: async () => {},
      innerText: async () => '',
      evaluate: async () => '',
      click: async () => {
        tries[sel] = (tries[sel] ?? 0) + 1
        if (sel === '#consent' && tries[sel] <= 2) throw new Error(blocked(LOADING))
        clicks.push(sel)
        if (sel === '#consent') tabAt = Date.now() + 1200
      }
    }
    loc.first = () => loc
    return loc
  }
  const frame = { name: () => '', url: () => 'https://kb.example.invalid/', locator }
  const context = { pages: () => [page], on() {}, close: async () => {} }
  const page = {
    setDefaultTimeout() {}, goto: async () => {}, waitForTimeout: async () => {}, context: () => context, frames: () => [frame],
    // [출력] 다음은 이 시험의 범위가 아니다
    waitForEvent: async () => ({ saveAs: async () => {}, suggestedFilename: () => 'a.pdf' })
  }
  globalThis.__chrome = async () => context
  const lines = []
  const log = (s) => lines.push(s)
  const r = await m.runRegistrationSession({
    insurer: { key: 'kb손해', slug: 'kb', name: 'KB손해보험', loginId: 'i', loginPassword: 'p', portalUrl: '', flowPath: 'kb-flow.json' },
    flow: {
      version: 1,
      portalUrl: 'https://kb.example.invalid/',
      login: { id: '#id', password: '#pw', submit: '#login' },
      otp: { requestButton: '#req', input: '#otp', submit: '#ok' },
      downloadConsentPdf: { beforeRegister: true, beforeClicks: ['#consent', '#tab'], click: '#print', timeoutMs: 300 },
      openCustomerRegister: { click: '#open' },
      fillCustomer: { fields: { name: '#n' } },
      submit: { click: '#save' }
    },
    config: { dryRun: true, downloadDir: join(work, 'd'), profileDir: join(work, 'p'), otpTimeoutMs: 100 },
    customer: { name: '홍길동' },
    otpProvider: async () => '123456',
    logger: { info: log, warn: log, error: log, debug() {}, secret() {} }
  })
  assert.equal(r.consentOnly, true)
  assert.deepEqual(clicks, ['#login', '#req', '#ok', '#consent', '#tab', '#print'])
  assert.equal(tries['#consent'], 3)
  assert.equal(lines.filter((l) => /로딩 중입니다/.test(l)).length, 1)
})

test('동의서 창 — 아예 안 뜨면 처음부터 다시 하고, 보험사 안내나 다른 이유로 막히면 그 이유를 남긴다', async () => {
  const run = async ({ code, message, ask, buttons = 'only', savesAfter = 0 }) => {
    let printed = false
    let confirms = 0
    const lines = []
    const downloadDir = join(work, `oz-${code}-${Boolean(message)}-${buttons}-${savesAfter}`)
    const locator = (sel) => {
      const on = () => (sel === '#msg' ? printed && Boolean(message) : /_btn_yes/.test(sel) ? printed && Boolean(ask) : true)
      const loc = {
        count: async () => (on() ? 1 : 0), isVisible: async () => on(), fill: async () => {}, innerText: async () => '',
        evaluate: async (fn) => (sel === '#msg' ? (String(fn).includes('data-sj-box-no') ? buttons : message) : /_btn_yes/.test(sel) ? ask : ''),
        click: async () => {
          if (sel === '#print') printed = true
          if (sel === '#msg') {
            confirms += 1
            if (confirms === savesAfter) {
              message = ''
              await mkdir(downloadDir, { recursive: true })
              await writeFile(join(downloadDir, 'kb.pdf'), '%PDF-1.4')
            }
          }
          if (/_btn_/.test(sel)) assert.fail('모르는 질문에 답하면 안 된다')
        }
      }
      loc.first = () => loc
      return loc
    }
    const frame = { name: () => '', url: () => 'https://kb.example.invalid/', locator, evaluate: async () => null }
    const context = { pages: () => [page], on() {}, close: async () => {} }
    const page = { setDefaultTimeout() {}, goto: async () => {}, waitForTimeout: async () => {}, context: () => context, frames: () => [frame] }
    globalThis.__chrome = async () => context
    let waitMs = 0
    globalThis.__oz = (o) => {
      waitMs = o.waitMs
      return { failure: () => (printed ? `이유-${code}` : null), neverOpened: () => code === 'no-window', finish: async () => false }
    }
    const error = await m.runRegistrationSession({
      insurer: { key: 'kb손해', slug: 'kb', name: 'KB손해보험', loginId: 'i', loginPassword: 'p', portalUrl: '', flowPath: 'kb-flow.json' },
      flow: {
        version: 1, portalUrl: 'https://kb.example.invalid/',
        login: { id: '#id', password: '#pw', submit: '#login' },
        otp: { requestButton: '#req', input: '#otp', submit: '#ok' },
        downloadConsentPdf: { beforeRegister: true, manualSave: true, manualSaveTimeoutMs: 400, click: '#print', timeoutMs: 300 },
        openCustomerRegister: { click: '#open' }, fillCustomer: { fields: { name: '#n' } }, submit: { click: '#save', confirm: '#msg' }
      },
      config: { dryRun: true, downloadDir, profileDir: join(work, 'poz'), otpTimeoutMs: 100, autoSavePdf: true },
      customer: { name: '홍길동' },
      otpProvider: async () => '123456',
      logger: { info: (m) => lines.push(m), warn() {}, error() {}, debug() {}, secret() {} }
    }).then(() => null, (e) => e)
    assert.equal(waitMs, 400)
    return Object.assign(error ?? {}, { confirms, lines })
  }
  const gone = await run({ code: 'no-window' })
  assert.equal(gone.name, 'PortalNotOpenedError')
  assert.equal(gone.what, '동의서 창')
  assert.match(gone.message, /동의서 창이 뜨지 않았습니다/)

  const told = await run({ code: 'no-window', message: '홍길동 고객은 출력할 수 없습니다.' })
  assert.notEqual(told.name, 'PortalNotOpenedError', '보험사가 안내를 띄웠으면 다시 해도 같다')
  assert.match(told.message, /저장되지 않았습니다 — 이유-no-window · KB손해보험 안내: \[고객\] 고객은 출력할 수 없습니다\./)

  // 2027-01-02 실제로 뜬 창 — 단추가 [확인]이 아니라 [예]/[아니오]라 알아채지 못했다
  const asked = await run({ code: 'no-window', ask: '홍길동 입력되었습니다. 재입력 하시겠습니까?' })
  assert.notEqual(asked.name, 'PortalNotOpenedError')
  assert.match(asked.message, /물어 멈췄습니다 — "\[가림\] 입력되었습니다\. 재입력 하시겠습니까\?" \[예\]\/\[아니오\]/)

  // 만 14세 미만 안내 — [확인]을 눌러야 동의서가 이어서 나온다. 되풀이되거나 고르는 창이면 멈춘다
  const notice = '만 14세 미만 아동은 법정대리인이 반드시 서명해야 합니다.'
  const went = await run({ code: 'none', message: notice, savesAfter: 1 })
  assert.equal(went.confirms, 1)
  assert.ok(went.lines.some((l) => /저장된 동의서 PDF 를 찾았습니다/.test(l)))
  const again = await run({ code: 'none', message: notice })
  assert.equal(again.confirms, 2)
  assert.match(again.message, /\[확인\]을 눌러도 동의서가 나오지 않아 멈췄습니다/)
  assert.equal((await run({ code: 'none', message: notice, buttons: 'no' })).confirms, 0)

  const stuck = await run({ code: 'no-dialog' })
  assert.match(stuck.message, /저장되지 않았습니다 — 이유-no-dialog\. 저장 폴더/)
})

test('화면은 열렸는데 로그인도 인증도 안 보이면 이미 로그인됨으로 보지 않는다', async () => {
  const loc = { count: async () => 0, isVisible: async () => false, evaluate: async () => '', innerText: async () => '' }
  loc.first = () => loc
  const frame = { name: () => '', url: () => 'https://kb.example.invalid/', locator: () => loc }
  const context = { pages: () => [page], on() {}, close: async () => {} }
  const page = { setDefaultTimeout() {}, goto: async () => {}, waitForTimeout: async () => {}, context: () => context, frames: () => [frame] }
  globalThis.__chrome = async () => context
  await assert.rejects(
    m.runRegistrationSession({
      insurer: { key: 'kb손해', slug: 'kb', name: 'KB손해보험', loginId: 'i', loginPassword: 'p', portalUrl: '', flowPath: 'kb-flow.json' },
      flow: {
        version: 1, portalUrl: 'https://kb.example.invalid/',
        login: { id: '#id', password: '#pw', submit: '#login', timeoutMs: 50 },
        otp: { beforeClicks: ['#phone'], requestButton: '#req', input: '#otp', submit: '#ok', timeoutMs: 50 },
        openCustomerRegister: { click: '#open' }, fillCustomer: { fields: { name: '#n' } }, submit: { click: '#save' }
      },
      config: { dryRun: true, downloadDir: join(work, 'd2'), profileDir: join(work, 'p2'), otpTimeoutMs: 100 },
      customer: { name: '홍길동' },
      otpProvider: async () => '123456',
      logger: { info() {}, warn() {}, error() {}, debug() {}, secret() {} }
    }),
    (e) => e.name === 'PortalNotOpenedError' && /모두 보이지 않습니다/.test(e.message)
  )
})

test('로그인한 뒤 인증 화면이 안 나오면 설정 파일이 아니라 보험사 화면의 상태를 알린다', async () => {
  const make = (on) => {
    const loc = { count: async () => (on ? 1 : 0), isVisible: async () => on, evaluate: async () => '', innerText: async () => '', fill: async () => {}, click: async () => {} }
    loc.first = () => loc
    loc.nth = () => loc
    return loc
  }
  const frame = { name: () => '', url: () => 'https://kb.example.invalid/', locator: (s) => make(['#id', '#pw', '#login'].includes(s)), evaluate: async () => null }
  const context = { pages: () => [page], on() {}, close: async () => {} }
  const page = { setDefaultTimeout() {}, goto: async () => {}, waitForTimeout: async () => {}, context: () => context, frames: () => [frame] }
  globalThis.__chrome = async () => context
  await assert.rejects(
    m.runRegistrationSession({
      insurer: { key: 'kb손해', slug: 'kb', name: 'KB손해보험', loginId: 'i', loginPassword: 'p', portalUrl: '', flowPath: 'kb-flow.json' },
      flow: {
        version: 1, portalUrl: 'https://kb.example.invalid/',
        login: { id: '#id', password: '#pw', submit: '#login', timeoutMs: 50 },
        otp: { beforeClicks: ['#phone'], requestButton: '#req', input: '#otp', submit: '#ok', timeoutMs: 50 },
        openCustomerRegister: { click: '#open' }, fillCustomer: { fields: { name: '#n' } }, submit: { click: '#save' }
      },
      config: { dryRun: true, downloadDir: join(work, 'd3'), profileDir: join(work, 'p3'), otpTimeoutMs: 100 },
      customer: { name: '홍길동' },
      otpProvider: async () => assert.fail('인증번호를 기다리면 안 된다'),
      logger: { info() {}, warn() {}, error() {}, debug() {}, secret() {} }
    }),
    /로그인 뒤 인증 화면이 나오지 않습니다\(로그인 화면 그대로\)/
  )
})

test('워커 — 실패 메모에 짧은 문구를 쓴다', async () => {
  const src = await readFile(join(root, 'workers/kb-automation/src/index.ts'), 'utf8')
  assert.ok(src.includes('처리 실패 — ${briefScreenError(msg)}'))
})
