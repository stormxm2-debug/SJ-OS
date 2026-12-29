import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 엔팩스 '발송 완료' 판정 — [팩스발송]을 누르지 않았는데 완료로 처리되면 저장된 고객 서명이 지워진다.
// 실제 엔팩스에는 접속하지 않고, 아래 가짜 크롬으로만 확인한다. 고객 정보 없음.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-enfax-confirm-'))
const built = await build({
  stdin: {
    contents: `export * from './workers/kb-automation/src/enfaxSender.ts'
      export { sendConsentFaxIfEnabled } from './workers/kb-automation/src/faxGate.ts'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  alias: { '@shared': join(root, 'src/shared') },
  plugins: [
    {
      name: 'fake-playwright',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'playwright', namespace: 'fake' }))
        b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({
          contents: 'export const chromium = { launchPersistentContext: (d, o) => globalThis.__sjFakeChrome(d, o) }',
          loader: 'js'
        }))
      }
    }
  ]
})
await writeFile(join(dir, 'mod.mjs'), built.outputFiles[0].text)
const { sendEnfaxFax, isEnfaxCompleteMessage, isEnfaxFailureMessage, findNewEnfaxCompleteText, sendConsentFaxIfEnabled } =
  await import(pathToFileURL(join(dir, 'mod.mjs')).href)
await writeFile(join(dir, 'a.pdf'), 'pdf')

const SEND = 'https://www.enfax.com/fax/view/send'
const nap = (ms) => new Promise((r) => setTimeout(r, ms))
const runs = new Map()
globalThis.__sjFakeChrome = async (profileDir) => runs.get(profileDir).context

/** 가짜 엔팩스 창 — user(창) 이 사람 역할을 한다. */
function fakeEnfax({ staticText = '', user, onAutoClick, onBoxOk, infoBox }) {
  const on = {}
  const s = { url: SEND, closed: false, text: staticText, attached: false, bind: null }
  const win = {
    click: (kind) => s.bind({}, kind),
    alert: (message, type = 'alert') =>
      on.dialog({ type: () => type, message: () => message, accept: async () => {}, dismiss: async () => {} }),
    go: (url, text = '') => {
      s.url = url
      s.text = text
      on.domcontentloaded(page)
    },
    box: (text) => (s.box = text),
    done: () => (s.done = true),
    show: (text) => (s.text += `\n${text}`),
    close: () => (s.closed = true)
  }
  const locator = (sel) => ({
    first: () => locator(sel),
    last: () => locator(sel),
    locator: (x) => locator(x),
    count: async () => (['#userId', '#subject', '#sendCallerSelectBox'].includes(sel) || (sel === '.faxSendComplete:visible' && !s.done) ? 0 : sel.includes('jconfirm') ? (s.box ? 1 : 0) : 1),
    nth: () => locator(sel),
    filter: () => locator(sel),
    isVisible: async () => sel !== '#userId',
    isChecked: async () => true,
    waitFor: async () => {},
    fill: async () => {},
    press: async () => {},
    click: async () => {
      if (sel === '#faxSend') {
        if (s.box) throw new Error('안내창이 단추를 가림')
        onAutoClick?.(win)
      }
      if (sel.includes('jconfirm')) {
        s.box = ''
        onBoxOk?.(win)
      }
    },
    setInputFiles: async () => {
      s.attached = true
      if (infoBox) s.box = infoBox
      if (user) setTimeout(() => void user(win), 1200)
    },
    innerText: async () => (sel.includes('jconfirm') ? s.box : sel === '#receiverCount' ? '1' : sel === '#totalPage' ? (s.attached ? '3' : '0') : s.text)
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
  return {
    pages: () => [page],
    exposeBinding: async (_name, fn) => (s.bind = fn),
    addInitScript: async () => {},
    close: async () => {}
  }
}

let n = 0
function send(scene, extra = {}) {
  const chromeProfileDir = join(dir, `p${(n += 1)}`)
  runs.set(chromeProfileDir, { context: fakeEnfax(scene) })
  const { args = {}, ...config } = extra
  const quiet = () => {}
  return sendEnfaxFax({
    pdfPath: join(dir, 'a.pdf'),
    receiverNumber: '0505-000-0000',
    receiverName: '시험보험',
    subject: '시험',
    logDir: dir,
    manualTimeoutMs: 4000,
    sendTimeoutMs: 3000,
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet, secret: quiet },
    config: { loginId: '', loginPassword: '', senderNumber: '', chromeProfileDir, confirmBeforeSend: true, ...config },
    ...args
  })
}

test('완료 문구 — 이미 끝난 일만 완료로 보고, 안내·질문·목록 글자는 완료가 아니다', () => {
  for (const done of [
    '발송이 완료되었습니다',
    '팩스 발송이 정상적으로 완료되었습니다. 발송결과에서 확인해 주세요.',
    '정상적으로 접수되었습니다',
    '팩스 발송 신청이 완료되었습니다.',
    '발송완료'
  ]) {
    assert.equal(isEnfaxCompleteMessage(done), true, done)
    assert.equal(isEnfaxFailureMessage(done), false, done)
  }
  for (const notDone of [
    '발송 완료 시 문자 알림',
    '발송 완료 후에는 취소할 수 없습니다. 발송하시겠습니까?',
    '발송이 완료되지 않았습니다',
    '발송이 취소되었습니다',
    '접수가 불가능한 번호입니다',
    '발송에 실패하였습니다',
    ''
  ])
    assert.equal(isEnfaxCompleteMessage(notDone), false, notDone)

  const before = new Set(['이전발송이완료되었습니다(건)'])
  assert.equal(findNewEnfaxCompleteText(before, '이전 발송이 완료되었습니다 (12건)'), null, '원래 있던 줄은 세지 않는다')
  assert.equal(findNewEnfaxCompleteText(before, '보낸문서 발송완료\n발송완료'), null, '예전 발송 목록의 상태 글자는 세지 않는다')
  assert.match(findNewEnfaxCompleteText(before, '팩스 발송이 완료되었습니다.') ?? '', /완료되었습니다/)
})

test('누르지도 화면이 바뀌지도 않았으면 보내지 않은 것', async () => {
  const results = await Promise.all([
    send({ staticText: '발송 완료 시 문자 알림\n지난 발송이 완료되었습니다' }),
    send({ user: (w) => w.close() })
  ])
  for (const r of results) {
    assert.equal(r.ok, false, r.detail)
    assert.equal(r.unconfirmed, undefined, r.detail)
    assert.match(r.detail, /발송하지 않았습니다/)
  }
})

// 2026-12-28 실제 사례: 사람이 보냈는데 누른 기록 없이 화면만 바뀌어 '보내지 않음'으로 처리됐다.
test('누른 기록 없이 화면이 바뀌거나 완료 안내가 뜨면 "확인 필요" — 오래 기다리지 않고 끝낸다', async () => {
  const scenes = [
    (w) => { w.click('other'); w.go('https://www.enfax.com/box/list', '발송이 완료되었습니다') },
    (w) => w.go(SEND),
    (w) => w.alert('발송이 완료되었습니다'),
    (w) => w.alert('팩스를 발송하시겠습니까?', 'confirm'),
    async (w) => { w.go('https://www.enfax.com/box/list'); await nap(300); w.close() }
  ]
  await Promise.all(
    scenes.map(async (user, i) => {
      let recorded = 0
      const started = Date.now()
      const r = await send({ user }, { args: { manualTimeoutMs: 30000, afterSendIdleMs: 500, onSending: async () => ((recorded += 1), true) } })
      assert.equal(r.ok, false, `${i} ${r.detail}`)
      assert.equal(r.unconfirmed, true, `${i} ${r.detail}`)
      assert.match(r.detail, /발송 완료를 확인하지 못했습니다\. 다시 보내기 전에/)
      assert.equal(recorded, 1, `${i} — 다시 보내지 않도록 기록을 남긴다`)
      assert.ok(Date.now() - started < 15000, `${i} — 끝까지 기다리지 않는다`)
    })
  )
})

test('누른 기록이 없어도 확실히 막힌 알림(씨앗 부족)이면 보내지 않은 것', async () => {
  const r = await send({ user: (w) => { w.alert('팩스를 발송하시겠습니까?', 'confirm'); w.alert('팩스 씨앗이 부족합니다'); w.close() } })
  assert.equal(r.unconfirmed, undefined, r.detail)
})

test('SJ 앱에서 결과를 정하면 창을 닫고 바로 끝낸다', async () => {
  let settled = false
  const started = Date.now()
  const r = await send(
    { user: (w) => { w.go('https://www.enfax.com/box/list'); settled = true } },
    { args: { manualTimeoutMs: 30000, settledPollMs: 100, isSettled: async () => settled } }
  )
  assert.equal(r.unconfirmed, true)
  assert.ok(Date.now() - started < 10000)
})

test('기록 — 누른 버튼과 화면 주소만 남기고, 주소의 ? 뒤나 다른 글자는 남기지 않는다', async () => {
  const lines = []
  const log = (s) => lines.push(s)
  await send(
    { user: (w) => { w.click({ kind: 'confirm', name: '전송', id: 'btnX' }); w.click('other'); w.go('https://www.enfax.com/box/list?name=SECRET'); w.close() } },
    { args: { logger: { info: log, warn: log, error: log, debug: log, secret() {} } } }
  )
  const text = lines.join('\n')
  assert.match(text, /누름: \[전송\] \(#btnX\)/)
  assert.match(text, /누름: 다른 곳/)
  assert.match(text, /화면 이동: \/box\/list/)
  assert.doesNotMatch(text, /SECRET/)
})

test('누른 뒤 완료 알림·결과 화면·새 완료 문구가 나오면 발송 완료', async () => {
  const done = '팩스 발송이 완료되었습니다. 발송결과에서 확인해 주세요.'
  const results = await Promise.all([
    send({ user: (w) => { w.click('send'); w.alert('발송하시겠습니까?', 'confirm'); w.alert(done) } }),
    send({ user: (w) => { w.click('send'); w.click('confirm'); w.go('https://www.enfax.com/fax/view/sendResult') } }),
    send({ user: (w) => { w.click('send'); w.show(done) } }),
    send({ user: async (w) => { w.click('send'); w.alert('팩스 씨앗이 부족합니다'); await nap(300); w.click('send'); w.alert(done) } }),
    send({ onAutoClick: (w) => w.alert(done) }, { confirmBeforeSend: false })
  ])
  for (const r of results) assert.equal(r.ok, true, r.detail)
  assert.deepEqual(results.map((r) => r.via), ['manual', 'manual', 'manual', 'manual', 'auto'])
})

test('눌렀지만 확인하지 못하면 완료도 실패도 아닌 "확인 필요" — 중복 발송을 막는다', async () => {
  const [silent, closed, menu, broke, auto] = await Promise.all([
    send({ user: (w) => w.click('send') }),
    send({ user: async (w) => { w.click('send'); await nap(200); w.close() } }),
    send({ user: (w) => { w.click('send'); w.click('other'); w.go('https://www.enfax.com/box/list', '발송완료') } }),
    send({ user: (w) => { w.click('send'); w.alert('팩스 씨앗이 부족합니다'); w.click('other'); w.go('https://www.enfax.com/seed') } }),
    send({ onAutoClick: () => {} }, { confirmBeforeSend: false })
  ])
  for (const r of [silent, closed, menu, auto]) {
    assert.equal(r.ok, false, r.detail)
    assert.equal(r.unconfirmed, true, r.detail)
    assert.match(r.detail, /다시 보내기 전에 엔팩스 발송결과에서/)
    assert.doesNotMatch(r.detail, /발송하지 않았습니다/)
  }
  assert.equal(broke.ok, false)
  assert.equal(broke.unconfirmed, undefined, '알림으로 막힌 뒤 떠났으면 보내지 않은 것')
})

// 2026-12-29 실제 사례: 숨어 있는 다른 단추를 누르려다 멈춰 팩스가 나가지 않았다. 엔팩스는 확인창을 화면 안에 띄운다.
test('자동 발송 — 발송 확인창에서만 [확인]을 한 번 누르고, 완료 화면이 나와야 완료', async () => {
  const ASK = '발송문서 : 3장 사용금액: 120원 씨앗: 0톨 발송 하시겠습니까?'
  const oks = [0, 0, 0, 0]
  const auto = { confirmBeforeSend: false }
  const [done, silent, seed, odd] = await Promise.all([
    send({ onAutoClick: (w) => w.box(ASK), onBoxOk: (w) => { oks[0] += 1; w.done() } }, auto),
    send({ onAutoClick: (w) => w.box(ASK), onBoxOk: (w) => { oks[1] += 1; w.box(ASK) } }, auto),
    send({ onAutoClick: (w) => w.box('씨앗이 부족합니다. 충전 후 이용해 주세요.'), onBoxOk: () => (oks[2] += 1) }, auto),
    send({ onAutoClick: (w) => w.box('예약발송만 가능합니다. 예약하시겠습니까?'), onBoxOk: () => (oks[3] += 1) }, auto)
  ])
  assert.equal(done.ok, true, done.detail)
  assert.equal(silent.unconfirmed, true, silent.detail)
  for (const r of [seed, odd]) {
    assert.equal(r.ok, false)
    assert.equal(r.unconfirmed, undefined, r.detail)
    assert.match(r.detail, /보내지 않았습니다/)
  }
  assert.deepEqual(oks, [1, 1, 0, 0])
})

test('안내창이 [팩스발송]을 가리면 — 아는 안내만 닫고, 변환 실패·모르는 안내면 보내지 않는다', async () => {
  const run = (infoBox) => {
    let pressed = 0
    return send({ infoBox, onAutoClick: (w) => { pressed += 1; w.done() } }, { confirmBeforeSend: false }).then((r) => ({ ...r, pressed }))
  }
  const good = await Promise.all([run('시험보험[05050000000] 가 추가되었습니다.'), run('변환결과\n성공: 1건\n실패: 0건')])
  for (const r of good) assert.deepEqual([r.ok, r.pressed], [true, 1], r.detail)
  const bad = await Promise.all([run('변환결과 성공: 0건 실패: 1건'), run('변환결과 성공: 1건 실패: 1건'), run('점검 안내 02-1234-5678')])
  for (const r of bad) {
    assert.deepEqual([r.ok, r.unconfirmed, r.pressed], [false, undefined, 0], r.detail)
    assert.doesNotMatch(r.detail, /1234/)
  }
})

test('faxGate — 확인 필요 표시를 그대로 넘긴다', async () => {
  const base = {
    sj: { sendConsentFaxSolapi: async () => assert.fail('솔라피는 부르지 않는다') },
    insurer: { key: 'kb손해', name: 'KB손해보험', target: '고객등록동의서', autoFax: true },
    fax: '0505-000-0000',
    input: {},
    faxMode: 'enfax',
    dryRun: false,
    enfax: { loginId: '', loginPassword: '', senderNumber: '', chromeProfileDir: dir, confirmBeforeSend: true },
    pdfPath: join(dir, 'a.pdf')
  }
  const un = await sendConsentFaxIfEnabled({ ...base, sendEnfax: async () => ({ ok: false, detail: 'x', unconfirmed: true }) })
  assert.equal(un.result.ok, false)
  assert.equal(un.result.unconfirmed, true)
  const failed = await sendConsentFaxIfEnabled({ ...base, sendEnfax: async () => ({ ok: false, detail: 'x' }) })
  assert.equal('unconfirmed' in failed.result, false)
})
