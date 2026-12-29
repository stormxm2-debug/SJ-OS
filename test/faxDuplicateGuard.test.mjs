/**
 * 동의서 팩스 중복 발송 방지 테스트 — 실제 엔팩스·KB·서버에는 접속하지 않는다(가짜 화면·가짜 서버, 합성 값만).
 * 실행: node --test test/faxDuplicateGuard.test.mjs
 *
 *  1) 메모 규칙 — 확인번호 · 사람이 쓴 메모 보존 · 재발송 요청 읽기
 *  2) 엔팩스 발송기 — 누르기 직전 기록, 기록 실패면 누르지 않음, 애매한 알림은 '미발송'으로 보지 않음
 *  3) 워커 — 확인 못 함 · 누른 직후 종료 · 접수 표시 실패 뒤 재시작해도 다시 보내지 않음 · 다른 PC 도 같음
 *  4) 사람이 [안 나갔음 · 다시 보내기]를 누르거나 새로 서명받으면 그때만 다시 보냄
 *  5) 앱 — 버튼이 부르는 함수 · 청구 팩스 '발송 확인 필요' 표시
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PDFDocument } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = await mkdtemp(join(tmpdir(), 'sj-fax-dup-'))
const stub = (name, filter, contents) => ({
  name,
  setup(b) {
    b.onResolve({ filter }, () => ({ path: name, namespace: name }))
    b.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  }
})
const built = await build({
  stdin: {
    contents: `
      export * from './src/shared/insurance/registrationFaxNote.ts'
      export { sendEnfaxFax, isEnfaxNotSentMessage } from './workers/kb-automation/src/enfaxSender.ts'
      export { createFaxAttemptStore } from './workers/kb-automation/src/faxAttempts.ts'
      export { createSjClient, consentHoldReason } from './workers/kb-automation/src/sjClient.ts'
      export { createLogger } from './workers/kb-automation/src/logger.ts'
      export { runOnce } from './workers/kb-automation/src/index.ts'
      export { REGISTRATION_CONSENT_SLOTS } from './src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts'
      export { requestConsentFaxResend } from './src/renderer/src/services/commercial/registrationPreConsentService.ts'
      export { enfaxStatusDisplay } from './src/renderer/src/services/insurance-claim/enfaxFaxQueueService.ts'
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
    stub('pw', /^playwright$/, 'export const chromium = { launchPersistentContext: (d, o) => globalThis.__chrome(d, o) }'),
    stub('fill', /files\/pdfFill$/, 'export const fillPdf = async () => { throw new Error("x") }'),
    stub(
      'sb',
      /supabaseClient$/,
      'export const initSupabaseClient = async () => {}; export const getSupabaseClient = () => globalThis.__appClient'
    )
  ]
})
await writeFile(join(work, 'mod.mjs'), built.outputFiles[0].text)
const m = await import(pathToFileURL(join(work, 'mod.mjs')).href)
const quiet = { info() {}, warn() {}, error() {}, debug() {}, secret() {} }
const SIGNED = new Date(Date.now() - 1000).toISOString()
const MARK = m.faxSignatureMark(SIGNED)

// ── 1) 메모 규칙 ───────────────────────────────────────────────────────────

test('메모 — 확인번호로 같은 서명만 막고, 사람이 쓴 메모는 남긴다', () => {
  const note = m.buildRegistrationFaxFailureNote({
    tag: 'KB자동화',
    senderLabel: '엔팩스',
    detail: 'x'.repeat(5000),
    unconfirmed: true,
    signatureMark: MARK,
    previousMemo: m.humanRegistrationMemo('총무: 오후에 다시 전화')
  })
  assert.ok(note.length < 1500, '긴 오류가 와도 확인번호가 메모 칸에서 잘리지 않는다')
  assert.equal(m.parseRegistrationFaxFailureNote(note).signatureMark, MARK)
  assert.doesNotMatch(m.parseRegistrationFaxFailureNote(note).detail, /확인번호/)
  assert.equal(m.humanRegistrationMemo(note), '총무: 오후에 다시 전화')
  assert.equal(m.blocksFaxResend(note, SIGNED), true)
  // 서버가 돌려주는 시각 표기(+00:00)와 앱 표기(Z)가 달라도 같은 서명이다
  assert.equal(m.blocksFaxResend(note, SIGNED.replace('Z', '+00:00')), true)
  assert.equal(m.blocksFaxResend(note, new Date(Date.now() + 60000).toISOString()), false, '새 서명은 막지 않는다')
  assert.equal(m.blocksFaxResend('[KB자동화] 동의서 팩스 발송 확인 필요(엔팩스) — 예전 문구', SIGNED), true)
  assert.equal(m.blocksFaxResend('[KB자동화] 동의서 팩스 미발송(엔팩스) — 로그인 실패', SIGNED), false)
  assert.equal(m.blocksFaxResend('발송 확인 필요한지 봐 주세요', SIGNED), false, '사람이 쓴 일반 메모는 막지 않는다')

  const resend = m.buildRegistrationFaxResendNote({
    tag: 'KB자동화', senderLabel: '엔팩스', signatureMark: MARK, requestedAtMs: 1e12, previousMemo: m.humanRegistrationMemo(note)
  })
  assert.deepEqual(m.parseRegistrationFaxResendNote(resend), { signatureMark: MARK, token: (1e12).toString(36) })
  assert.equal(m.parseRegistrationFaxResendNote(note), null)
  assert.equal(m.blocksFaxResend(resend, SIGNED), false)
  assert.equal(m.humanRegistrationMemo(resend), '총무: 오후에 다시 전화')
})

test('누른 뒤 알림 — 확실히 막힌 문구만 미발송, 애매하면 미발송이 아니다', () => {
  for (const s of [
    '팩스 씨앗이 부족합니다', '발송에 실패하였습니다', '전송 실패', '수신번호를 입력해 주세요', '발송문서를 첨부해주세요',
    '잘못된 번호입니다', '수신번호를 확인해 주세요', '용량을 초과했습니다'
  ]) assert.equal(m.isEnfaxNotSentMessage(s), true, s)
  for (const s of [
    '발송이 요청되었습니다. 결과는 발송결과에서 확인해 주세요', '발송내역을 확인해 주세요', '처리 중 오류가 발생했습니다',
    '처리 시간이 초과되었습니다. 다시 시도해 주세요', '통신 실패', '발송이 완료되었습니다', ''
  ]) assert.equal(m.isEnfaxNotSentMessage(s), false, s)
})

test('이 PC 기록 — 재시작해도 남고, 개인정보 없이 ID·확인번호·시각만 저장한다', async () => {
  const statePath = join(work, 'attempts.json')
  m.createFaxAttemptStore({ statePath }).set('reg-1', MARK)
  const again = m.createFaxAttemptStore({ statePath })
  assert.equal(again.get('reg-1'), MARK)
  assert.deepEqual(Object.keys(JSON.parse(await readFile(statePath, 'utf8')).entries['reg-1']).sort(), ['at', 'mark'])
  again.clear('reg-1')
  assert.equal(m.createFaxAttemptStore({ statePath }).get('reg-1'), null)
  m.createFaxAttemptStore({ statePath, now: () => new Date('2026-01-01') }).set('old', 'a')
  const later = m.createFaxAttemptStore({ statePath, now: () => new Date('2026-03-01') })
  later.set('new', 'b')
  assert.equal(later.get('old'), null, '30일 지난 기록은 지운다')
  await writeFile(statePath, '{깨짐')
  const warns = []
  assert.equal(m.createFaxAttemptStore({ statePath, onWarn: (w) => warns.push(w) }).get('new'), null)
  assert.equal(warns.length, 1)
})

// ── 가짜 엔팩스·KB 화면 ─────────────────────────────────────────────────────

const SEND = 'https://www.enfax.com/fax/view/send'
/** onSendClick(win) — [팩스발송]을 누르면 벌어지는 일. user(win) — 사람이 하는 일(확인 모드). */
function fakeEnfax({ onSendClick, user, log }) {
  const on = {}
  const s = { url: SEND, closed: false, text: '', attached: false, bind: null }
  const win = {
    click: (kind) => s.bind({}, kind),
    alert: (message, type = 'alert') =>
      on.dialog({ type: () => type, message: () => message, accept: async () => {}, dismiss: async () => {} }),
    go: (url) => {
      s.url = url
      on.domcontentloaded(page)
    },
    close: () => (s.closed = true)
  }
  const locator = (sel) => ({
    first: () => locator(sel),
    last: () => locator(sel),
    locator: (x) => locator(x),
    count: async () => (['#userId', '#subject', '#sendCallerSelectBox', '.faxSendComplete:visible'].includes(sel) || sel.includes('jconfirm') ? 0 : 1),
    isVisible: async () => sel !== '#userId',
    isChecked: async () => true,
    waitFor: async () => {},
    fill: async () => {},
    press: async () => {},
    click: async () => {
      if (sel !== '#faxSend') return
      log?.push('팩스발송')
      s.bind({}, 'send')
      onSendClick?.(win)
    },
    setInputFiles: async () => {
      s.attached = true
      if (user) setTimeout(() => void user(win), 900)
    },
    innerText: async () => (sel === '#receiverCount' ? '1' : sel === '#totalPage' ? (s.attached ? '3' : '0') : s.text)
  })
  const page = {
    on: (name, fn) => (on[name] = fn),
    url: () => s.url,
    isClosed: () => s.closed,
    goto: async () => on.domcontentloaded(page),
    setDefaultTimeout() {},
    locator,
    screenshot: async () => {},
    evaluate: async () => {}
  }
  return { pages: () => [page], exposeBinding: async (_n, fn) => (s.bind = fn), addInitScript: async () => {}, close: async () => {} }
}

const DONE = '팩스 발송이 완료되었습니다.'
let profileNo = 0
const profiles = new Map()
globalThis.__chrome = async (dir) => (profiles.get(dir) ?? globalThis.__kbChrome)()
await writeFile(join(work, 'a.pdf'), 'pdf')

function send(scene, { confirm = false, onSending } = {}) {
  const chromeProfileDir = join(work, `p${(profileNo += 1)}`)
  profiles.set(chromeProfileDir, () => fakeEnfax(scene))
  return m.sendEnfaxFax({
    pdfPath: join(work, 'a.pdf'), receiverNumber: '0505-000-0000', receiverName: '시험보험', subject: '시험', logDir: work,
    manualTimeoutMs: 2500, sendTimeoutMs: 1500, logger: quiet, onSending,
    config: { loginId: '', loginPassword: '', senderNumber: '', chromeProfileDir, confirmBeforeSend: confirm }
  })
}

test('자동 발송 — 누르기 전에 기록하고, 기록을 못 남기면 누르지 않는다', async () => {
  const log = []
  const ok = await send({ log, onSendClick: (w) => w.alert(DONE) }, { onSending: async () => (log.push('기록'), true) })
  assert.equal(ok.ok, true, ok.detail)
  assert.deepEqual(log, ['기록', '팩스발송'], '기록이 먼저 · 한 번만')

  for (const onSending of [async () => false, async () => { throw new Error('끊김') }]) {
    const clicks = []
    const r = await send({ log: clicks }, { onSending })
    assert.equal(r.ok, false)
    assert.equal(r.unconfirmed, undefined)
    assert.match(r.detail, /누르지 않았습니다/)
    assert.deepEqual(clicks, [])
  }
})

test('자동 발송 — 애매한 알림·발송 확인창 문구를 미발송으로 보지 않는다', async () => {
  const onSending = async () => true
  const [ask, vague, broke, short] = await Promise.all([
    send({ onSendClick: (w) => { w.alert('번호가 잘못되면 요금이 부과됩니다. 발송하시겠습니까?', 'confirm'); w.alert(DONE) } }, { onSending }),
    send({ onSendClick: (w) => w.alert('발송이 요청되었습니다. 발송결과에서 확인해 주세요') }, { onSending }),
    send({ onSendClick: (w) => w.alert('처리 중 오류가 발생했습니다. 다시 시도해 주세요') }, { onSending }),
    send({ onSendClick: (w) => w.alert('팩스 씨앗이 부족합니다') }, { onSending })
  ])
  assert.equal(ask.ok, true, ask.detail)
  for (const r of [vague, broke]) {
    assert.equal(r.ok, false)
    assert.equal(r.unconfirmed, true, r.detail)
  }
  assert.equal(short.ok, false)
  assert.equal(short.unconfirmed, undefined, '씨앗 부족은 확실히 안 나간 것')
})

test('확인 모드 — 사람이 누른 순간에만 기록하고, 저장이 끝난 뒤 결과를 돌려준다', async () => {
  let started = 0
  let saved = 0
  const slow = async () => {
    started += 1
    await new Promise((r) => setTimeout(r, 1200))
    saved += 1
    return true
  }
  const r = await send({ user: (w) => { w.click('send'); w.alert(DONE) } }, { confirm: true, onSending: slow })
  assert.equal(r.ok, true, r.detail)
  assert.deepEqual([started, saved], [1, 1])
  const none = await send({ user: (w) => w.close() }, { confirm: true, onSending: slow })
  assert.equal(none.unconfirmed, undefined)
  assert.equal(started, 1, '누르지 않았으면 기록도 없다')
})

// ── 3·4) 워커 전체 흐름 ─────────────────────────────────────────────────────

const FLOW = {
  version: 1,
  portalUrl: 'https://kb.example.invalid/portal',
  login: { id: '#loginId', password: '#loginPw', submit: '#loginBtn', successWait: '#mainMenu' },
  otp: { requestButton: '#otpReq', input: '#otpInput', submit: '#otpBtn' },
  openCustomerRegister: { click: '#openRegister', waitFor: '#registerForm' },
  fillCustomer: { fields: { name: '#custName', rrnFull: '#custRrn', phone: '#custPhone' } },
  downloadConsentPdf: { click: '#dlBtn', beforeRegister: true },
  submit: { click: '#submitBtn', confirm: '#submitConfirm', successWait: '#doneMsg' }
}
const SIG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** 두 PC 가 함께 보는 가짜 서버 — 서명 조회는 실제 sjClient 코드로 한다. */
function makeServer(row = {}) {
  const db = { note: '', consent_faxed_at: null, register_requested_at: null, kb_registered_at: null, signed_at: SIGNED, ...row }
  const fail = { faxed: 0, note: 0 }
  const table = (name) => {
    const q = {
      select: () => q,
      eq: () => q,
      limit: async () => ({
        data: name === 'customer_registrations'
          ? [{ note: db.note, consent_faxed_at: db.consent_faxed_at, register_requested_at: db.register_requested_at, kb_registered_at: db.kb_registered_at }]
          : db.signed_at
            ? [{ registration_id: 'reg-1', signer_name: '홍길동', agreed_items: [1, 2, 3], signature_png: `data:image/png;base64,${SIG}`, signed_at: db.signed_at }]
            : [],
        error: null
      })
    }
    return q
  }
  const client = {
    from: table,
    rpc: async (fn, a) => {
      if (fn === 'registration_worker_mark_note') {
        if (fail.note > 0) return (fail.note -= 1), { data: null, error: { message: '끊김' } }
        db.note = a.p_note
        return { data: true, error: null }
      }
      if (fn === 'registration_worker_mark_faxed') {
        if (fail.faxed > 0) return (fail.faxed -= 1), { data: null, error: { message: '끊김' } }
        db.consent_faxed_at = new Date().toISOString()
        db.signed_at = null
        return { data: true, error: null }
      }
      return { data: true, error: null }
    }
  }
  return { db, client, fail }
}

/** 워커 1대를 켜서 한 바퀴 돌린다. 다시 부르면 재시작한 것과 같다(메모리는 비고 파일만 남는다). */
async function startPc(server, { name, enfax, seen = new Set(), confirm = false }) {
  const dir = join(work, name)
  const downloadDir = join(dir, 'downloads')
  for (const d of [downloadDir, join(dir, 'out'), join(dir, 'logs')]) await mkdir(d, { recursive: true })
  const doc = await PDFDocument.create()
  for (let i = 0; i < 3; i += 1) doc.addPage([595, 842])
  await writeFile(join(downloadDir, 'raw.pdf'), await doc.save())
  const kbLoc = { count: async () => 1, isVisible: async () => true, click: async () => {}, fill: async () => {}, innerText: async () => '', evaluate: async () => '' }
  kbLoc.first = () => kbLoc
  const frame = { name: () => '', url: () => FLOW.portalUrl, locator: () => kbLoc }
  const context = { pages: () => [page], frames: () => [frame], on() {}, close: async () => {} }
  const page = {
    setDefaultTimeout() {}, goto: async () => {}, waitForTimeout: async () => {}, bringToFront: async () => {},
    context: () => context, frames: () => [frame], evaluate: async () => undefined, waitForEvent: async () => null, on() {}
  }
  globalThis.__kbChrome = () => context
  const log = []
  const chromeProfileDir = join(work, `w${(profileNo += 1)}`)
  profiles.set(chromeProfileDir, () => fakeEnfax({ ...enfax, log }))
  const sj = m.createSjClient({ client: server.client, dryRun: false, staffId: 'staff-1' })
  sj.fetchPendingRegistrationsForInsurer = async () => [
    {
      id: 'reg-1', staffId: 'staff-1', customerId: 'c1', customerName: '홍길동', insurers: ['KB손해보험'], status: 'requested',
      requestedAt: SIGNED, customer: { name: '홍길동', rrn: '9001011234567', phone: '01012345678' }
    }
  ]
  sj.waitForFreshOtp = async () => ({ code: '123456' })
  const lines = []
  const logger = m.createLogger({ prefix: 'T', sink: (l) => lines.push(l) })
  const run = () =>
    m.runOnce(
      {
        cfg: {
          faxMode: 'enfax', dryRun: false, registerOnly: false, autoRegisterAfterFax: false, workerName: name,
          enfax: { loginId: '', loginPassword: '', senderNumber: '', chromeProfileDir, confirmBeforeSend: confirm },
          faxAttemptStatePath: join(dir, '.kb-fax-attempts.json'),
          autoRegisterStatePath: null, registerConfirmBeforeSubmit: true, otpTimeoutMs: 500, otpPollMs: 50,
          downloadDir, outDir: join(dir, 'out'), logDir: join(dir, 'logs'), profileDir: join(dir, 'kb'), autoSavePdf: false,
          browserChannel: 'chrome', headless: false, fontPath: join(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf'), insurers: []
        },
        logger,
        sj,
        lease: { begin: async () => true, confirm: async () => true, end: async () => {} },
        queue: { claimNext: async () => null, listPending: async () => [] },
        targets: [
          {
            insurer: {
              key: 'kb손해', slug: 'kb', name: 'KB손해보험', loginId: 'i', loginPassword: 'p', loginBirth: '900101', portalUrl: '',
              flowPath: '', slots: m.REGISTRATION_CONSENT_SLOTS, autoFax: true, target: '0505-136-4943'
            },
            flow: FLOW,
            flowFileName: 'kb-flow.json'
          }
        ]
      },
      seen
    )
  await run()
  return { clicks: log.length, lines, run, log }
}
const complete = { onSendClick: (w) => w.alert(DONE) }

test('워커 — 정상 발송은 한 번, 메모를 치우고 사람이 쓴 메모는 돌려놓는다', async () => {
  const server = makeServer({ note: '총무: 신분증 확인함' })
  const first = await startPc(server, { name: 'ok-1', enfax: complete })
  assert.equal(first.clicks, 1, first.lines.join('\n'))
  assert.ok(server.db.consent_faxed_at)
  assert.equal(server.db.note, '총무: 신분증 확인함')
  assert.equal((await startPc(server, { name: 'ok-1', enfax: complete })).clicks, 0)
})

test('워커 — 완료 확인 실패 뒤 재시작·다른 PC 에서도 다시 보내지 않고, 사람이 누르면 재시작 없이 한 번 더 보낸다', async () => {
  const server = makeServer({ note: '총무: 급함' })
  const vague = { onSendClick: (w) => { w.alert('처리 중 오류가 발생했습니다'); w.close() } }
  assert.equal((await startPc(server, { name: 'un-1', enfax: vague })).clicks, 1)
  assert.equal(m.blocksFaxResend(server.db.note, SIGNED), true, server.db.note)
  assert.match(server.db.note, /이전 메모: 총무: 급함$/)

  const again = await startPc(server, { name: 'un-1', enfax: complete })
  assert.equal(again.clicks, 0, '같은 PC 재시작')
  assert.match(again.lines.join('\n'), /다시 보내지 않습니다/)
  const other = await startPc(server, { name: 'un-2', enfax: complete })
  assert.equal(other.clicks, 0, '다른 PC')

  // 사람이 앱에서 [안 나갔음 · 다시 보내기] → 켜져 있는 워커가 바로 한 번만 다시 보낸다
  globalThis.__appClient = server.client
  assert.deepEqual(await m.requestConsentFaxResend({ registrationId: 'reg-1', signedAt: SIGNED, note: server.db.note }), { ok: true })
  await again.run()
  assert.equal(again.log.length, 1)
  assert.ok(server.db.consent_faxed_at)
  assert.equal(server.db.note, '총무: 급함')
  await again.run()
  assert.equal(again.log.length, 1)
})

test('워커 — 서버 메모를 사람이 고쳐 써도 이 PC 기록으로 막고 안내 메모를 되살린다 · 새 서명은 보낸다', async () => {
  const server = makeServer()
  await startPc(server, { name: 'memo', enfax: { onSendClick: (w) => w.close() } })
  server.db.note = '총무: 고객 통화 완료'
  assert.equal((await startPc(server, { name: 'memo', enfax: complete })).clicks, 0)
  assert.equal(m.parseRegistrationFaxFailureNote(server.db.note).kind, 'unconfirmed')
  assert.match(server.db.note, /이전 메모: 총무: 고객 통화 완료$/)
  server.db.signed_at = new Date().toISOString()
  assert.equal((await startPc(server, { name: 'memo', enfax: complete })).clicks, 1, '새로 서명받으면 보낸다')
})

test('워커 — 누른 직후 꺼져도(결과 기록 없음) 다시 보내지 않는다', async () => {
  const server = makeServer()
  // 누르는 순간의 서버 메모를 잡아 두고, 그 뒤 기록은 모두 사라진 것으로 만든다(정전)
  let atClick = ''
  await startPc(server, { name: 'crash', enfax: { onSendClick: (w) => { atClick = server.db.note; w.close() } } })
  assert.equal(m.blocksFaxResend(atClick, SIGNED), true, '누르기 전에 이미 기록돼 있다')
  server.db.note = atClick
  assert.equal((await startPc(server, { name: 'crash', enfax: complete })).clicks, 0)
  assert.equal((await startPc(server, { name: 'crash-other', enfax: complete })).clicks, 0)
})

test('워커 — 접수 표시 저장이 실패하면 보류한다(잠깐 끊긴 정도는 스스로 다시 저장)', async () => {
  const blip = makeServer()
  blip.fail.faxed = 2
  assert.equal((await startPc(blip, { name: 'blip', enfax: complete })).clicks, 1)
  assert.ok(blip.db.consent_faxed_at, '두 번 실패해도 세 번째에 저장')

  const down = makeServer()
  down.fail.faxed = 99
  assert.equal((await startPc(down, { name: 'down', enfax: complete })).clicks, 1)
  assert.match(down.db.note, /나갔음 · 접수로 표시/)
  assert.equal((await startPc(down, { name: 'down', enfax: complete })).clicks, 0)
})

test('워커 — 확실히 안 나간 실패는 예전처럼 재시작하면 다시 보낸다 · 기록을 못 남기면 누르지 않는다', async () => {
  const server = makeServer()
  const first = await startPc(server, { name: 'seed', enfax: { onSendClick: (w) => w.alert('팩스 씨앗이 부족합니다') } })
  assert.equal(first.clicks, 1)
  assert.equal(m.parseRegistrationFaxFailureNote(server.db.note).kind, 'not_sent')
  assert.equal((await startPc(server, { name: 'seed', enfax: complete })).clicks, 1)

  const offline = makeServer()
  offline.fail.note = 3
  const off = await startPc(offline, { name: 'off', enfax: complete })
  assert.equal(off.clicks, 0)
  assert.match(off.lines.join('\n'), /누르지 않았습니다\(중복 발송 방지\)/)
  assert.equal(offline.db.consent_faxed_at, null)
  assert.equal((await startPc(offline, { name: 'off', enfax: complete })).clicks, 1, '안 눌렀으니 재시작하면 보낸다')
})

test('워커 — 동의서를 만드는 사이 앱에서 접수로 표시했으면 보내지 않는다', async () => {
  const server = makeServer()
  const from = server.client.from
  let reads = 0
  server.client.from = (name) => {
    if (name === 'customer_registrations' && (reads += 1) === 2) server.db.consent_faxed_at = new Date().toISOString()
    return from(name)
  }
  const r = await startPc(server, { name: 'race', enfax: complete })
  assert.equal(r.clicks, 0)
  assert.match(r.lines.join('\n'), /이미 보냈거나 보냈을 수 있는 요청이라 팩스를 보내지 않았습니다/)
})

// 2026-12-28 실제 사례: 누른 기록 없이 화면이 바뀌어 '미발송'으로 남고, 워커는 10분을 기다렸다.
test('워커 — 누른 기록 없이 화면이 바뀌면 확인 필요로 남기고, 앱에서 [나갔음]을 누르면 덮어쓰지 않고 바로 이어간다', async () => {
  const server = makeServer({ note: '총무: 급함' })
  let during = ''
  const started = Date.now()
  const r = await startPc(server, {
    name: 'moved', confirm: true,
    enfax: {
      user: (w) => {
        w.go('https://www.enfax.com/fax/view/list')
        setTimeout(() => {
          during = server.db.note
          server.db.consent_faxed_at = new Date().toISOString()
          server.db.signed_at = null
          server.db.note = '총무: 급함'
        }, 500)
      }
    }
  })
  assert.equal(m.blocksFaxResend(during, SIGNED), true, during)
  assert.equal(server.db.note, '총무: 급함', '사람이 정한 결과를 덮어쓰지 않는다')
  assert.match(r.lines.join('\n'), /팩스 접수로 표시했습니다/)
  assert.ok(Date.now() - started < 30000)
})

test('워커 — 화면이 바뀐 뒤 앱에서 [안 나갔음 · 다시 보내기]를 누르면 재시작 없이 한 번 더 보낸다', async () => {
  const server = makeServer()
  let turn = 0
  const pc = await startPc(server, {
    name: 'moved-resend', confirm: true,
    enfax: {
      user: (w) => {
        turn += 1
        if (turn > 1) return void (w.click('send'), w.alert(DONE))
        w.go('https://www.enfax.com/fax/view/list')
        setTimeout(() => {
          globalThis.__appClient = server.client
          void m.requestConsentFaxResend({ registrationId: 'reg-1', signedAt: SIGNED, note: server.db.note })
        }, 500)
      }
    }
  })
  assert.ok(m.parseRegistrationFaxResendNote(server.db.note), `요청이 그대로 남는다: ${server.db.note}`)
  assert.equal(server.db.consent_faxed_at, null)
  const doc = await PDFDocument.create()
  for (let i = 0; i < 3; i += 1) doc.addPage([595, 842])
  await writeFile(join(work, 'moved-resend', 'downloads', 'raw2.pdf'), await doc.save())
  await pc.run()
  assert.equal(turn, 2, pc.lines.join('\n'))
  assert.ok(server.db.consent_faxed_at)
  await pc.run()
  assert.equal(turn, 2, '한 번만')
})

// ── 5) 앱 ──────────────────────────────────────────────────────────────────

test('앱 — 다시 보내기 저장 실패는 성공으로 알리지 않는다 · 청구 팩스도 확인 필요를 구분한다', async () => {
  const input = { registrationId: 'reg-1', signedAt: SIGNED, note: '' }
  for (const res of [{ data: false, error: null }, { data: null, error: { message: 'x' } }]) {
    globalThis.__appClient = { rpc: async () => res }
    assert.equal((await m.requestConsentFaxResend(input)).ok, false)
  }
  assert.equal((await m.requestConsentFaxResend({ ...input, signedAt: '' })).ok, false)

  assert.equal(m.enfaxStatusDisplay('failed', '로그인 실패').label, '발송 실패')
  const un = m.enfaxStatusDisplay('failed', '[팩스발송]을 눌렀지만 발송 완료를 확인하지 못했습니다. 다시 보내기 전에 …')
  assert.equal(un.label, '발송 확인 필요')
  assert.doesNotMatch(un.hint, /다시 보내 주세요/)

  const panel = await readFile(join(root, 'src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx'), 'utf8')
  assert.ok(panel.includes('나갔음 · 접수로 표시') && panel.includes('안 나갔음 · 다시 보내기'))
  assert.match(m.consentHoldReason({ status: 'fax_unconfirmed' }), /나갔음 · 접수로 표시.*안 나갔음 · 다시 보내기/)
})
