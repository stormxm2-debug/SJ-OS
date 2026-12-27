/**
 * PC 워커 경유 솔라피 문자 릴레이 — 단위 테스트.
 * 실행: node --test test/smsRelayQueue.test.mjs
 *
 * 검증 범위:
 *  1) 공용 규칙(src/shared/insurance/smsOutbox.ts): IP 거절 판별 · SOLAPI_RELAY_MODE=worker ·
 *     대기열 행 만들기(번호·문구 검증, 마스킹) · 공용 솔라피 인증 헤더 형식
 *  2) 엣지 함수 send-hira-link-sms 실제 실행(esbuild 번들 + 가짜 supabase/솔라피 fetch — 외부 API 안 부름):
 *     - 직접 발송 경로 유지
 *     - 솔라피 IP 거절(403 허용되지 않은 IP · NotAllowedIP) → 202 { ok:true, queued:true, queueId, recipientMasked }
 *       대기열 1행(pending · 원문 번호 포함 · 마스킹) · 사용량 원장은 쓰지 않음 · 로그·응답에 원문 번호·토큰 없음
 *     - SOLAPI_RELAY_MODE=worker → 솔라피를 부르지 않고 항상 대기열로(엣지 키 없어도)
 *     - IP 가 아닌 솔라피 오류(수신번호 오류 등)는 그대로 502 · 대기열 안 넣음
 *     - 대기열 insert 실패 → 502 솔직한 오류
 *  3) PC 워커(smsOutboxWorker.ts + sjClient.ts):
 *     - .env 3개 키 없으면 null(건너뜀) · 있으면 설정
 *     - claim → 솔라피 발송 → finish('sent') · 솔라피 본문/헤더(HMAC) 형식
 *     - 영구 오류(IP 차단 등)는 바로 failed(재시도 없음) · 오류 문구에 번호 원문·키 없음
 *     - 네트워크 오류만 1회 재시도 → 성공 / 두 번 실패면 failed
 *     - sjClient RPC 연결(claim_next_sms_outbox · finish_sms_outbox)
 *  4) 화면 — 대기열 폴링(1.5초 간격 · 최대 18초): queued → sent / failed / timeout,
 *     실패·시간 초과 시 [수동 모드] 자동 펼침 + 같은 링크 유지, 1줄 발송 결과·reducer·소스 불변식
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-sms-relay-'))

const STAFF_ID = '11111111-1111-4111-8111-111111111111'
const RID = '11111111-2222-4333-8444-555555555555'
const TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4'
const AUTH_URL = `https://sj-invest.pages.dev/?hira-auth=1&r=${RID}&t=${TOKEN}`
const UPLOAD_URL = `https://sj-invest.pages.dev/?hira-upload=1&r=${RID}&t=${TOKEN}`

// ── 1) 공용 규칙 + 화면 로직 번들 ────────────────────────────────────────────────

const sharedBundle = await build({
  stdin: {
    contents: `
      export * as outbox from './src/shared/insurance/smsOutbox.ts'
      export * as rules from './src/shared/insurance/hiraLinkSms.ts'
      export * as poll from './src/renderer/src/services/health-record/hiraSmsQueuePoll.ts'
      export * as quick from './src/renderer/src/services/health-record/hiraQuickSend.ts'
      export * as ui from './src/renderer/src/services/health-record/hiraLinkSmsUi.ts'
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
  }
})
const sharedFile = join(dir, 'shared.mjs')
await writeFile(sharedFile, sharedBundle.outputFiles[0].text, 'utf8')
const { outbox: O, rules: R, poll: P, quick: Q, ui: U } = await import(pathToFileURL(sharedFile).href)

test('IP 거절 판별 — 허용되지 않은 IP · NotAllowedIP · 403 IP 만 참, 수신번호 오류·5xx 는 거짓', () => {
  assert.equal(O.isSolapiIpError(403, '허용되지 않은 IP 입니다.'), true)
  assert.equal(O.isSolapiIpError(400, '허용되지 않은 IP 주소입니다 (IP: 1.2.3.4)'), true)
  assert.equal(O.isSolapiIpError(403, 'NotAllowedIP'), true)
  assert.equal(O.isSolapiIpError(400, 'errorCode=NotAllowedIP'), true)
  assert.equal(O.isSolapiIpError(403, 'IP is not allowed'), true)
  assert.equal(O.isSolapiIpError(400, '등록되지 않은 IP 입니다'), true)
  assert.equal(O.isSolapiIpError(403, '접근이 차단된 IP'), true)
  assert.equal(O.isSolapiIpError(403, 'Forbidden'), false, 'IP 없이 403 만으로는 거짓')
  assert.equal(O.isSolapiIpError(403, 'forbidden'), false)
  assert.equal(O.isSolapiIpError(400, 'invalid receiver 01012345678'), false)
  assert.equal(O.isSolapiIpError(400, 'Invalid API key'), false)
  assert.equal(O.isSolapiIpError(500, 'internal error'), false)
  assert.equal(O.isSolapiIpError(400, '잔액이 부족합니다'), false)
  assert.equal(O.isSolapiIpError(undefined, ''), false)
})

test('SOLAPI_RELAY_MODE — worker 일 때만 릴레이 모드', () => {
  assert.equal(O.isWorkerRelayMode('worker'), true)
  assert.equal(O.isWorkerRelayMode(' WORKER '), true)
  assert.equal(O.isWorkerRelayMode('direct'), false)
  assert.equal(O.isWorkerRelayMode(''), false)
  assert.equal(O.isWorkerRelayMode(undefined), false)
  assert.equal(O.SMS_RELAY_MODE_ENV_KEY, 'SOLAPI_RELAY_MODE')
})

test('대기열 행 만들기 — 번호·문구·종류 검증, 마스킹은 원문과 일치, 잘못된 값은 null', () => {
  const row = O.buildSmsOutboxQueueRow({
    staffId: STAFF_ID,
    linkId: RID,
    linkKind: 'hyphen_auth',
    toPhone: '010-1234-5678',
    messageText: '문구',
    msgType: 'LMS'
  })
  assert.deepEqual(row, {
    staff_id: STAFF_ID,
    link_id: RID,
    link_kind: 'hyphen_auth',
    recipient_masked: '010-****-5678',
    recipient_to: '01012345678',
    message_text: '문구',
    msg_type: 'LMS',
    status: 'pending'
  })
  // linkId 가 없거나 uuid 가 아니면 null 로 (FK 없음)
  assert.equal(O.buildSmsOutboxQueueRow({ staffId: STAFF_ID, linkKind: 'pdf_upload', toPhone: '01012345678', messageText: 'x', msgType: 'SMS' }).link_id, null)
  assert.equal(O.buildSmsOutboxQueueRow({ staffId: STAFF_ID, linkId: 'not-uuid', linkKind: 'pdf_upload', toPhone: '01012345678', messageText: 'x', msgType: 'SMS' }).link_id, null)
  // 잘못된 값
  for (const bad of [
    { staffId: 'staff-1' },
    { staffId: STAFF_ID, linkKind: 'phishing' },
    { staffId: STAFF_ID, msgType: 'MMS' },
    { staffId: STAFF_ID, toPhone: '011-1234-5678' },
    { staffId: STAFF_ID, toPhone: '' },
    { staffId: STAFF_ID, messageText: '   ' },
    { staffId: STAFF_ID, messageText: '가'.repeat(2001) }
  ]) {
    const r = O.buildSmsOutboxQueueRow({
      staffId: STAFF_ID,
      linkKind: 'hyphen_auth',
      toPhone: '01012345678',
      messageText: '문구',
      msgType: 'LMS',
      ...bad
    })
    assert.equal(r, null, JSON.stringify(bad).slice(0, 80))
  }
  assert.equal(O.SMS_QUEUE_WAITING_TEXT, '📡 PC 워커로 문자 보내는 중… (잠시만요)')
  assert.equal(O.isTerminalSmsOutboxStatus('sent'), true)
  assert.equal(O.isTerminalSmsOutboxStatus('pending'), false)
})

test('공용 솔라피 인증 헤더 형식 — 엣지(WebCrypto)와 워커(node:crypto)가 같은 문자열', () => {
  const signature = createHmac('sha256', 'test-secret').update('2026-12-27T00:00:00.000Zabcdef0123456789abcdef0123456789').digest('hex')
  const header = R.buildSolapiAuthHeader({
    apiKey: 'test-key',
    date: '2026-12-27T00:00:00.000Z',
    salt: 'abcdef0123456789abcdef0123456789',
    signature
  })
  assert.equal(header, `HMAC-SHA256 apiKey=test-key, date=2026-12-27T00:00:00.000Z, salt=abcdef0123456789abcdef0123456789, signature=${signature}`)
})

// ── 2) 엣지 함수 실제 실행 ──────────────────────────────────────────────────────

const edgeBundle = await build({
  entryPoints: [join(root, 'supabase/functions/send-hira-link-sms/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-edge-supabase',
      setup(b) {
        b.onResolve({ filter: /^jsr:/ }, (a) => ({ path: a.path, namespace: 'edge-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'edge-stub' }, () => ({
          loader: 'js',
          contents: 'export const createClient = (url, key) => globalThis.__edgeCreateClient(url, key)'
        }))
      }
    }
  ]
})
const edgeFile = join(dir, 'edge.mjs')
await writeFile(edgeFile, edgeBundle.outputFiles[0].text, 'utf8')

const BASE_ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  SOLAPI_API_KEY: 'test-key',
  SOLAPI_API_SECRET: 'test-secret',
  SOLAPI_SENDER_PHONE: '02-1234-5678'
}
const EDGE_ENV = { ...BASE_ENV }
let edgeHandler = null
globalThis.Deno = { env: { get: (k) => EDGE_ENV[k] }, serve: (h) => { edgeHandler = h } }
await import(pathToFileURL(edgeFile).href)

function resetEnv() {
  for (const k of Object.keys(EDGE_ENV)) delete EDGE_ENV[k]
  Object.assign(EDGE_ENV, BASE_ENV)
}

/** 인메모리 가짜 Supabase — profiles 조회 · sms_outbox_queue insert · staff_sms_usage_logs insert 기록. */
function makeBackend(opts = {}) {
  const state = { queueInserts: [], usageInserts: [] }
  class Query {
    constructor(table) {
      this.table = table
      this.filters = []
      this.single = false
      this.insertRow = undefined
    }
    insert(row) {
      this.insertRow = row
      return this
    }
    select() {
      return this
    }
    eq(k, v) {
      this.filters.push([k, v])
      return this
    }
    maybeSingle() {
      this.single = true
      return this
    }
    run() {
      if (this.table === 'staff_sms_usage_logs') {
        if (this.insertRow) state.usageInserts.push(this.insertRow)
        return { data: null, error: null }
      }
      if (this.table === 'sms_outbox_queue') {
        if (this.insertRow) {
          if (opts.queueInsertError) return { data: null, error: opts.queueInsertError }
          state.queueInserts.push(this.insertRow)
          return { data: { id: opts.queueId ?? '99999999-8888-4777-8666-555555555555' }, error: null }
        }
        return { data: null, error: null }
      }
      if (this.table === 'profiles') {
        const raw = opts.profile === undefined ? { role: 'fc', status: 'active' } : opts.profile
        const profile = raw ? { id: opts.callerId ?? STAFF_ID, ...raw } : null
        const match = profile && this.filters.every(([k, v]) => profile[k] === v)
        return { data: match ? profile : null, error: null }
      }
      return { data: null, error: null }
    }
    then(resolveFn, rejectFn) {
      try {
        return Promise.resolve(this.run()).then(resolveFn, rejectFn)
      } catch (e) {
        return Promise.reject(e).catch(rejectFn)
      }
    }
  }
  const admin = { from: (t) => new Query(t) }
  const caller = {
    auth: {
      getUser: async () => ({ data: { user: opts.callerId === null ? null : { id: opts.callerId ?? STAFF_ID } } })
    }
  }
  globalThis.__edgeCreateClient = (_url, key) => (key === 'service-key' ? admin : caller)
  return state
}

function edgeRequest(body, headers = { Authorization: 'Bearer staff-jwt' }) {
  return new Request('https://edge.test/send-hira-link-sms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
}

/** 가짜 솔라피 fetch — 외부로 나가지 않는다. */
function installFetch(mode = 'ok') {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null })
    if (mode === 'ip403') {
      return { ok: false, status: 403, json: async () => ({ errorMessage: '허용되지 않은 IP 입니다.', errorCode: 'NotAllowedIP' }) }
    }
    if (mode === 'ip400-code-only') {
      return { ok: false, status: 400, json: async () => ({ errorCode: 'NotAllowedIP', errorMessage: 'not allowed' }) }
    }
    if (mode === 'ip-korean') {
      return { ok: false, status: 403, json: async () => ({ errorMessage: 'IP주소가 허용되지 않았습니다. (IP: 1.2.3.4)' }) }
    }
    if (mode === '400') return { ok: false, status: 400, json: async () => ({ errorMessage: 'invalid receiver 01012345678 / 010-1234-5678' }) }
    if (mode === '403-key') return { ok: false, status: 403, json: async () => ({ errorMessage: 'Invalid API key' }) }
    if (mode === '500') return { ok: false, status: 500, json: async () => ({ errorMessage: 'internal error' }) }
    return { ok: true, status: 200, json: async () => ({ messageId: 'msg-1', groupId: 'grp-1', statusCode: '2000' }) }
  }
  return calls
}

async function captureLogs(fn) {
  const logs = []
  const origLog = console.log
  const origErr = console.error
  const origWarn = console.warn
  console.log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  console.error = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  console.warn = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  try {
    const result = await fn()
    return { result, logs }
  } finally {
    console.log = origLog
    console.error = origErr
    console.warn = origWarn
  }
}

test('엣지 — 직접 발송 경로 유지: 200 성공, 대기열에 넣지 않는다', async () => {
  resetEnv()
  const state = makeBackend()
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.ok, true)
  assert.equal(j.queued, undefined)
  assert.equal(calls.length, 1)
  assert.equal(state.queueInserts.length, 0)
  assert.equal(state.usageInserts.length, 1)
})

test('엣지 — 솔라피 IP 거절(403 허용되지 않은 IP) → 202 queued + 대기열 1행(pending · 원문 번호 잠시 보관)', async () => {
  resetEnv()
  const state = makeBackend()
  installFetch('ip403')
  const { result: res, logs } = await captureLogs(() =>
    edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL, customerName: '홍길동' }))
  )
  assert.equal(res.status, 202)
  const j = await res.json()
  assert.equal(j.ok, true)
  assert.equal(j.queued, true)
  assert.equal(j.queueId, '99999999-8888-4777-8666-555555555555')
  assert.equal(j.recipientMasked, '010-****-5678')
  assert.equal(j.maskedPhone, '010-****-5678')
  assert.equal(j.kind, 'hyphen_auth')
  assert.equal(j.type, 'LMS')
  const raw = JSON.stringify(j)
  assert.ok(!raw.includes('01012345678') && !raw.includes('1234-5678'), '응답에 번호 원문 금지')
  assert.ok(!raw.includes(TOKEN), '응답에 토큰 금지')

  // 대기열 1행 — pending · 원문 번호(숫자만) · 마스킹 · 문구는 확정 문구 그대로(이름 없음) + 링크
  assert.equal(state.queueInserts.length, 1)
  const row = state.queueInserts[0]
  assert.equal(row.staff_id, STAFF_ID)
  assert.equal(row.link_id, RID)
  assert.equal(row.link_kind, 'hyphen_auth')
  assert.equal(row.recipient_masked, '010-****-5678')
  assert.equal(row.recipient_to, '01012345678')
  assert.equal(row.msg_type, 'LMS')
  assert.equal(row.status, 'pending')
  assert.ok(row.message_text.startsWith('삼성화재금융서비스 | SJ INVEST\n'))
  assert.ok(row.message_text.endsWith(`\n${AUTH_URL}`))
  assert.ok(row.message_text.includes('아래 보안 페이지에서 본인 확인을 완료해 주세요.'))
  assert.ok(!row.message_text.includes('홍길동') && !row.message_text.includes('홍○동'))
  for (const gone of ['24시간', '상병코드', '카카오톡 [확인]']) {
    assert.ok(!row.message_text.includes(gone), `이전 문구가 남지 않는다: ${gone}`)
  }

  // 대기열로 넘긴 건은 엣지가 사용량 원장을 쓰지 않는다(워커가 sent 확인 뒤 정확히 1행)
  assert.equal(state.usageInserts.length, 0)

  // 로그에도 번호 원문·토큰·고객 이름 없음
  const logged = logs.join('\n')
  assert.ok(logged.includes('010-****-5678'))
  assert.ok(!logged.includes('01012345678') && !logged.includes('1234-5678'))
  assert.ok(!logged.includes(TOKEN))
  assert.ok(!logged.includes('홍길동'))
})

test('엣지 — IP 거절은 errorCode(NotAllowedIP)만 와도, 한국어 "IP주소가 허용되지 않았습니다"도 대기열로', async () => {
  for (const mode of ['ip400-code-only', 'ip-korean']) {
    resetEnv()
    const state = makeBackend()
    installFetch(mode)
    const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: UPLOAD_URL }))
    assert.equal(res.status, 202, mode)
    const j = await res.json()
    assert.equal(j.queued, true, mode)
    assert.equal(j.kind, 'pdf_upload', mode)
    assert.equal(state.queueInserts.length, 1, mode)
    assert.equal(state.queueInserts[0].link_kind, 'pdf_upload', mode)
  }
})

test('엣지 — SOLAPI_RELAY_MODE=worker 이면 솔라피를 부르지 않고 항상 대기열로 (엣지 키가 없어도 202)', async () => {
  resetEnv()
  EDGE_ENV.SOLAPI_RELAY_MODE = 'worker'
  delete EDGE_ENV.SOLAPI_API_KEY
  delete EDGE_ENV.SOLAPI_API_SECRET
  delete EDGE_ENV.SOLAPI_SENDER_PHONE
  const state = makeBackend()
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest({ toPhone: '010-9876-5432', url: AUTH_URL }))
  assert.equal(res.status, 202)
  const j = await res.json()
  assert.equal(j.ok, true)
  assert.equal(j.queued, true)
  assert.equal(j.recipientMasked, '010-****-5432')
  assert.equal(calls.length, 0, '릴레이 모드에서는 솔라피를 직접 부르지 않는다')
  assert.equal(state.queueInserts.length, 1)
  assert.equal(state.queueInserts[0].recipient_to, '01098765432')
  assert.equal(state.usageInserts.length, 0)

  // 키가 있어도 릴레이 모드면 직접 부르지 않는다
  resetEnv()
  EDGE_ENV.SOLAPI_RELAY_MODE = 'worker'
  const state2 = makeBackend()
  const calls2 = installFetch('ok')
  const res2 = await edgeHandler(edgeRequest({ toPhone: '010-9876-5432', url: AUTH_URL }))
  assert.equal(res2.status, 202)
  assert.equal(calls2.length, 0)
  assert.equal(state2.queueInserts.length, 1)
})

test('엣지 — IP 가 아닌 솔라피 오류(400 수신번호 · 403 키 오류 · 500)는 502 그대로, 대기열에 넣지 않는다', async () => {
  for (const mode of ['400', '403-key', '500']) {
    resetEnv()
    const state = makeBackend()
    installFetch(mode)
    const { result: res } = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL })))
    assert.equal(res.status, 502, mode)
    const j = await res.json()
    assert.equal(j.code, 'SOLAPI_SEND_FAILED', mode)
    assert.equal(j.ok, false, mode)
    assert.equal(state.queueInserts.length, 0, mode)
    if (mode === '400') {
      assert.ok(!j.error.includes('01012345678'))
      assert.ok(j.error.includes('010-****-5678'))
    }
  }
})

test('엣지 — 대기열 insert 실패 → 502 SOLAPI_SEND_FAILED 대신 솔직한 SMS_QUEUE_FAILED (원문 번호 없음)', async () => {
  resetEnv()
  makeBackend({ queueInsertError: { code: '42P01', message: 'relation "sms_outbox_queue" does not exist' } })
  installFetch('ip403')
  const { result: res, logs } = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL })))
  assert.equal(res.status, 502)
  const j = await res.json()
  assert.equal(j.ok, false)
  assert.equal(j.code, 'SMS_QUEUE_FAILED')
  assert.ok(j.error.includes('수동 모드'))
  assert.ok(!JSON.stringify(j).includes('01012345678'))
  assert.ok(logs.join('\n').includes('sms_outbox_queue'))
  assert.ok(!logs.join('\n').includes('01012345678'))
})

// ── 3) PC 워커 ─────────────────────────────────────────────────────────────────

const workerBundle = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/smsOutboxWorker.ts'
      export * from './workers/kb-automation/src/sjClient.ts'
      export * from './workers/kb-automation/src/logger.ts'
      export * from './src/shared/insurance/hiraLinkSms.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      name: 'stub-playwright',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'playwright-stub', namespace: 'pwstub' }))
        b.onLoad({ filter: /.*/, namespace: 'pwstub' }, () => ({
          contents:
            'export const chromium = { launchPersistentContext: async () => { throw new Error("playwright stub: 브라우저 실행 안 함") } }; export default {}',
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
const workerFile = join(dir, 'worker.mjs')
await writeFile(workerFile, workerBundle.outputFiles[0].text, 'utf8')
const W = await import(pathToFileURL(workerFile).href)

const RELAY_ENV = {
  SOLAPI_API_KEY: 'wk-key-123456',
  SOLAPI_API_SECRET: 'wk-secret-abcdef',
  SOLAPI_SENDER_PHONE: '02-1234-5678'
}
const RELAY_CFG = W.smsOutboxRelayConfigFromEnv(RELAY_ENV, '집PC')
const ITEM = {
  id: 'aaaaaaaa-1111-4111-8111-111111111111',
  staffId: STAFF_ID,
  linkId: RID,
  linkKind: 'hyphen_auth',
  recipientMasked: '010-****-5678',
  recipientTo: '01012345678',
  messageText: `삼성화재금융서비스 | SJ INVEST\n\n원활한 상담을 위해 건강보험심사평가원(심평원)\n진료기록 확인을 요청드립니다.\n\n병원 기록을 바탕으로 누락된 보험금이 있는지\n점검하여 상세히 설명드리겠습니다.\n\n아래 보안 페이지에서 본인 확인을 완료해 주세요.\n${AUTH_URL}`,
  msgType: 'LMS',
  status: 'sending',
  attempts: 1,
  createdAt: '2026-12-27T00:00:00Z',
  claimedAt: '2026-12-27T00:00:01Z',
  completedAt: null,
  expiresAt: '2026-12-27T00:10:00Z'
}

test('워커 설정 — .env 3개 키가 모두 있어야 동작, 없으면 null(건너뜀 · 죽지 않음)', () => {
  assert.equal(W.smsOutboxRelayConfigFromEnv({}, '집PC'), null)
  assert.equal(W.smsOutboxRelayConfigFromEnv({ SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's' }, '집PC'), null)
  assert.equal(W.smsOutboxRelayConfigFromEnv({ ...RELAY_ENV, SOLAPI_SENDER_PHONE: '123' }, '집PC'), null)
  assert.equal(W.smsOutboxRelayConfigFromEnv({ ...RELAY_ENV, SOLAPI_API_KEY: '   ' }, '집PC'), null)
  assert.deepEqual(RELAY_CFG, {
    apiKey: 'wk-key-123456',
    apiSecret: 'wk-secret-abcdef',
    senderPhone: '0212345678',
    workerName: '집PC',
    smsUnitCost: 20,
    lmsUnitCost: 50
  })
  const custom = W.smsOutboxRelayConfigFromEnv({ ...RELAY_ENV, SOLAPI_SMS_UNIT_COST: '25', SOLAPI_LMS_UNIT_COST: '60' }, '')
  assert.equal(custom.smsUnitCost, 25)
  assert.equal(custom.lmsUnitCost, 60)
  assert.equal(custom.workerName, 'worker')
})

test('워커 — 솔라피 HMAC 헤더(node:crypto)와 본문 형식이 엣지 함수와 같다', async () => {
  const header = W.solapiAuthHeaderNode('wk-key-123456', 'wk-secret-abcdef', '2026-12-27T00:00:00.000Z', 'abcdef0123456789abcdef0123456789')
  const m = /^HMAC-SHA256 apiKey=wk-key-123456, date=2026-12-27T00:00:00.000Z, salt=abcdef0123456789abcdef0123456789, signature=([0-9a-f]{64})$/.exec(header)
  assert.ok(m, header)
  assert.equal(m[1], createHmac('sha256', 'wk-secret-abcdef').update('2026-12-27T00:00:00.000Zabcdef0123456789abcdef0123456789').digest('hex'))

  const calls = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) })
    return { ok: true, status: 200, json: async () => ({ messageId: 'MSG-REAL', groupId: 'GRP-1' }) }
  }
  try {
    const res = await W.sendSolapiSmsNode(
      { to: '01012345678', from: '0212345678', text: ITEM.messageText, type: 'LMS', subject: '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내' },
      RELAY_CFG
    )
    assert.equal(res.ok, true)
    assert.equal(res.providerMessageId, 'MSG-REAL')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://api.solapi.com/messages/v4/send')
    assert.match(calls[0].init.headers.Authorization, /^HMAC-SHA256 apiKey=wk-key-123456, date=.+, salt=[0-9a-f]{32}, signature=[0-9a-f]{64}$/)
    assert.deepEqual(calls[0].body, {
      message: { to: '01012345678', from: '0212345678', type: 'LMS', text: ITEM.messageText, subject: '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내' }
    })
  } finally {
    globalThis.fetch = origFetch
  }
})

test('워커 실행 — claim → 솔라피 발송 → finish sent (원문 번호는 서버가 지우고 사용량 원장 1행 · 로그에 원문 없음)', async () => {
  const logger = W.createLogger({ prefix: 'KB' })
  const finished = []
  const sendCalls = []
  let claimCount = 0
  const gateway = {
    claimNext: async (workerName) => {
      sendCalls.push(workerName)
      claimCount += 1
      return claimCount === 1 ? ITEM : null
    },
    finish: async (input) => {
      finished.push(input)
      return true
    }
  }
  const summary = await W.runSmsOutboxOnce({
    cfg: RELAY_CFG,
    gateway,
    logger,
    sendSms: async (req) => {
      sendCalls.push(req)
      return { ok: true, providerMessageId: 'MSG-W1', httpStatus: 200 }
    }
  })
  assert.equal(summary.claimed, 1)
  assert.equal(summary.sent, 1)
  assert.equal(summary.failed, 0)
  assert.equal(sendCalls[0], '집PC')
  assert.equal(sendCalls[1].to, '01012345678')
  assert.equal(sendCalls[1].from, '0212345678')
  assert.equal(sendCalls[1].type, 'LMS')
  assert.equal(sendCalls[1].text, ITEM.messageText)
  assert.equal(sendCalls[1].subject, '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내', 'LMS 제목도 확정 제목')
  assert.equal(W.smsOutboxSubject('hyphen_auth'), '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내')
  assert.equal(W.smsOutboxSubject('pdf_upload'), '심평원 PDF 업로드')
  assert.deepEqual(finished, [
    {
      id: ITEM.id,
      status: 'sent',
      providerMessageId: 'MSG-W1',
      errorMessage: null,
      smsUnitCost: 20,
      lmsUnitCost: 50
    }
  ])
  const logged = logger.lines.join('\n')
  assert.ok(logged.includes('010-****-5678'))
  assert.ok(logged.includes('솔라피 발송 완료'))
  assert.ok(!logged.includes('01012345678') && !logged.includes('1234-5678'), '로그에 번호 원문 금지')
  assert.ok(!logged.includes(TOKEN), '로그에 링크 토큰 금지')
  assert.ok(!logged.includes('wk-key-123456') && !logged.includes('wk-secret-abcdef'), '로그에 키 금지')
})

test('워커 실행 — IP 차단 등 영구 오류는 바로 failed(재시도 없음) · 오류 문구에 원문 번호·키 없음', async () => {
  const logger = W.createLogger({ prefix: 'KB' })
  const finished = []
  let claimedOnce = false
  const gateway = {
    claimNext: async () => {
      if (claimedOnce) return null
      claimedOnce = true
      return ITEM
    },
    finish: async (input) => {
      finished.push(input)
      return true
    }
  }
  let sends = 0
  const summary = await W.runSmsOutboxOnce({
    cfg: RELAY_CFG,
    gateway,
    logger,
    sendSms: async () => {
      sends += 1
      return {
        ok: false,
        httpStatus: 403,
        errorText: '허용되지 않은 IP 입니다. (수신 01012345678 · key wk-key-123456)'
      }
    }
  })
  assert.equal(summary.claimed, 1)
  assert.equal(summary.failed, 1)
  assert.equal(summary.retried, 0)
  assert.equal(finished.length, 1)
  assert.equal(finished[0].status, 'failed')
  assert.equal(finished[0].providerMessageId, null)
  assert.match(finished[0].errorMessage, /^\[IP 차단\]/)
  assert.ok(!finished[0].errorMessage.includes('01012345678'), 'error_message 에 번호 원문 금지')
  assert.ok(finished[0].errorMessage.includes('010-****-5678'))
  assert.ok(!finished[0].errorMessage.includes('wk-key-123456'), 'error_message 에 키 금지')
  assert.ok(finished[0].errorMessage.length <= 280)
  assert.equal(sends, 1, '영구 오류는 재시도하지 않는다')
  const logged = logger.lines.join('\n')
  assert.ok(!logged.includes('01012345678'))
  assert.ok(!logged.includes('wk-key-123456') && !logged.includes('wk-secret-abcdef'))

  // 대기열이 비었을 때(claim null)는 아무것도 하지 않는다
  const empty = await W.runSmsOutboxOnce({
    cfg: RELAY_CFG,
    gateway: { claimNext: async () => null, finish: async () => true },
    logger: W.createLogger(),
    sendSms: async () => {
      throw new Error('should not be called')
    }
  })
  assert.equal(empty.claimed, 0)
  assert.equal(empty.sent, 0)
})

test('워커 실행 — 일시적 네트워크 오류만 1초 뒤 1회 재시도(성공하면 sent · 두 번 실패면 failed)', async () => {
  const logger = W.createLogger({ prefix: 'KB' })
  const sleeps = []
  const finished = []
  let claims = 0
  const gateway = {
    claimNext: async () => {
      claims += 1
      return claims === 1 ? ITEM : null
    },
    finish: async (input) => {
      finished.push(input)
      return true
    }
  }
  let sends = 0
  const summary = await W.runSmsOutboxOnce({
    cfg: RELAY_CFG,
    gateway,
    logger,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    sendSms: async () => {
      sends += 1
      if (sends === 1) return { ok: false, networkError: true, errorText: 'fetch failed' }
      return { ok: true, providerMessageId: 'MSG-RETRY', httpStatus: 200 }
    }
  })
  assert.equal(sends, 2)
  assert.equal(summary.retried, 1)
  assert.deepEqual(sleeps, [1000])
  assert.equal(summary.sent, 1)
  assert.equal(finished[0].status, 'sent')
  assert.equal(finished[0].providerMessageId, 'MSG-RETRY')

  // 두 번 다 네트워크 오류 → failed, 더 이상 재시도하지 않는다
  const finished2 = []
  let sends2 = 0
  const s2 = await W.runSmsOutboxOnce({
    cfg: RELAY_CFG,
    gateway: {
      claimNext: async () => (sends2 === 0 ? ITEM : null),
      finish: async (i) => {
        finished2.push(i)
        return true
      }
    },
    logger,
    sleep: async () => undefined,
    sendSms: async () => {
      sends2 += 1
      return { ok: false, networkError: true, errorText: 'ETIMEDOUT' }
    }
  })
  assert.equal(sends2, 2)
  assert.equal(s2.retried, 1)
  assert.equal(s2.failed, 1)
  assert.equal(finished2[0].status, 'failed')
  assert.match(finished2[0].errorMessage, /ETIMEDOUT/)

  // 받는 번호가 없거나 형식이 틀린 행은 솔라피를 부르지 않고 failed
  const finished3 = []
  let sends3 = 0
  const bad = { ...ITEM, recipientTo: '01199998888' }
  let claimedBad = false
  await W.runSmsOutboxOnce({
    cfg: RELAY_CFG,
    gateway: {
      claimNext: async () => {
        if (claimedBad) return null
        claimedBad = true
        return bad
      },
      finish: async (i) => {
        finished3.push(i)
        return true
      }
    },
    logger,
    sendSms: async () => {
      sends3 += 1
      return { ok: true, providerMessageId: 'x' }
    }
  })
  assert.equal(sends3, 0)
  assert.equal(finished3[0].status, 'failed')
  assert.ok(!finished3[0].errorMessage.includes('01199998888'))
})

test('sjClient — claim_next_sms_outbox · finish_sms_outbox RPC 연결과 행 매핑', async () => {
  const rpcCalls = []
  const rpcImpl = {
    async claim_next_sms_outbox(args) {
      if (args.p_worker === 'empty') return { data: [], error: null }
      return {
        data: [
          {
            id: ITEM.id,
            staff_id: STAFF_ID,
            link_id: RID,
            link_kind: 'hyphen_auth',
            recipient_masked: '010-****-5678',
            recipient_to: '01012345678',
            message_text: ITEM.messageText,
            msg_type: 'LMS',
            status: 'sending',
            attempts: 1,
            created_at: ITEM.createdAt,
            claimed_at: ITEM.claimedAt,
            completed_at: null,
            expires_at: ITEM.expiresAt
          }
        ],
        error: null
      }
    },
    async finish_sms_outbox(args) {
      if (args.p_status === 'duplicate') return { data: [], error: null }
      return { data: [{ id: args.p_id, status: args.p_status }], error: null }
    }
  }
  const client = {
    from: () => ({}),
    rpc: async (fn, args) => {
      rpcCalls.push({ fn, args })
      if (fn === 'claim_next_sms_outbox' && rpcImpl.claim_next_sms_outbox) return rpcImpl[fn](args)
      if (fn === 'finish_sms_outbox') return rpcImpl.finish_sms_outbox(args)
      return { data: null, error: { code: '42883', message: 'function does not exist' } }
    },
    storage: { from: () => ({ upload: async () => ({ error: null }) }) }
  }
  const sj = W.createSjClient({ client, dryRun: false, staffId: STAFF_ID, functionsUrl: 'https://x.test', anonKey: 'anon' })

  const item = await sj.claimNextSmsOutbox('집PC')
  assert.equal(rpcCalls[0].fn, 'claim_next_sms_outbox')
  assert.deepEqual(rpcCalls[0].args, { p_worker: '집PC' })
  assert.equal(item.id, ITEM.id)
  assert.equal(item.recipientTo, '01012345678')
  assert.equal(item.recipientMasked, '010-****-5678')
  assert.equal(item.linkKind, 'hyphen_auth')
  assert.equal(item.msgType, 'LMS')
  assert.equal(item.status, 'sending')
  assert.equal(item.attempts, 1)
  assert.equal(item.linkId, RID)

  assert.equal(await sj.claimNextSmsOutbox('empty'), null)

  const ok = await sj.finishSmsOutbox({
    id: ITEM.id,
    status: 'sent',
    providerMessageId: 'MSG-9',
    errorMessage: null,
    smsUnitCost: 20,
    lmsUnitCost: 55
  })
  assert.equal(ok, true)
  const finishArgs = rpcCalls.find((c) => c.fn === 'finish_sms_outbox').args
  assert.deepEqual(finishArgs, {
    p_id: ITEM.id,
    p_status: 'sent',
    p_provider_message_id: 'MSG-9',
    p_error_message: null,
    p_sms_unit_cost: 20,
    p_lms_unit_cost: 55
  })
  // 이미 마감된 행(0행) → false
  assert.equal(await sj.finishSmsOutbox({ id: ITEM.id, status: 'duplicate' }), false)

  // 함수가 없는 DB → 안내 메시지
  const sjMissing = W.createSjClient({
    client: { from: () => ({}), rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.claim_next_sms_outbox' } }), storage: { from: () => ({}) } },
    dryRun: false,
    staffId: STAFF_ID,
    functionsUrl: 'https://x.test',
    anonKey: 'anon'
  })
  await assert.rejects(() => sjMissing.claimNextSmsOutbox('PC'), /20261227_sms_outbox_queue\.sql/)
})

// ── 4) 화면 — 대기열 폴링 · 1줄 발송 · reducer ─────────────────────────────────

function fakeClock() {
  let t = 0
  const sleeps = []
  return {
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms)
      t += ms
    },
    sleeps,
    elapsed: () => t
  }
}

test('폴링 — queued → sent: 1.5초마다 읽어 sent 면 가린 번호와 함께 완료', async () => {
  const clock = fakeClock()
  let calls = 0
  const res = await P.pollSmsOutboxQueue('q-1', {
    now: clock.now,
    sleep: clock.sleep,
    fetchRow: async (id) => {
      assert.equal(id, 'q-1')
      calls += 1
      if (calls < 3) return { ok: true, status: calls === 1 ? 'pending' : 'sending', recipientMasked: '010-****-5678' }
      return { ok: true, status: 'sent', recipientMasked: '010-****-5678' }
    }
  })
  assert.equal(res.outcome, 'sent')
  assert.equal(res.recipientMasked, '010-****-5678')
  assert.equal(res.polls, 3)
  assert.deepEqual(clock.sleeps, [1500, 1500], '1.5초 간격')
  assert.equal(clock.elapsed(), 3000)
})

test('폴링 — failed / expired: 서버 이유를 담아 실패로 끝낸다', async () => {
  const clock = fakeClock()
  const failed = await P.pollSmsOutboxQueue('q-2', {
    now: clock.now,
    sleep: clock.sleep,
    fetchRow: async () => ({ ok: true, status: 'failed', errorMessage: '[IP 차단] 솔라피가 이 PC 발신 IP 를 허용하지 않았어요.' })
  })
  assert.equal(failed.outcome, 'failed')
  assert.equal(failed.code, 'SMS_QUEUE_FAILED')
  assert.ok(failed.error.includes('[IP 차단]'))
  assert.ok(failed.error.includes('수동 모드'))
  assert.equal(failed.polls, 1)

  const clock2 = fakeClock()
  const expired = await P.pollSmsOutboxQueue('q-3', {
    now: clock2.now,
    sleep: clock2.sleep,
    fetchRow: async () => ({ ok: true, status: 'expired' })
  })
  assert.equal(expired.outcome, 'failed')
  assert.ok(expired.error.includes('10분'))
  assert.ok(expired.error.includes('수동 모드'))
})

test('폴링 — 18초 동안 pending/sending 이면 시간 초과(최대 18초 · 1.5초 간격 13번)', async () => {
  const clock = fakeClock()
  let polls = 0
  const res = await P.pollSmsOutboxQueue('q-4', {
    now: clock.now,
    sleep: clock.sleep,
    fetchRow: async () => {
      polls += 1
      return { ok: true, status: 'pending' }
    }
  })
  assert.equal(res.outcome, 'timeout')
  assert.equal(res.code, 'SMS_QUEUE_TIMEOUT')
  assert.ok(res.error.includes('18초'))
  assert.ok(res.error.includes('수동 모드'))
  assert.equal(res.polls, 13)
  assert.equal(polls, 13)
  assert.equal(clock.elapsed(), 18000, '18초에서 멈춘다')
  assert.ok(clock.sleeps.every((ms) => ms === 1500))
  assert.equal(P.SMS_QUEUE_POLL_INTERVAL_MS, 1500)
  assert.equal(P.SMS_QUEUE_POLL_TIMEOUT_MS, 18000)

  // 상태 읽기가 일시적으로 실패해도(throw) 계속 다시 읽는다
  const clock2 = fakeClock()
  let n = 0
  const flaky = await P.pollSmsOutboxQueue('q-5', {
    now: clock2.now,
    sleep: clock2.sleep,
    fetchRow: async () => {
      n += 1
      if (n === 1) throw new Error('network')
      if (n === 2) return { ok: false, error: '일시 오류' }
      return { ok: true, status: 'sent', recipientMasked: '010-****-5678' }
    }
  })
  assert.equal(flaky.outcome, 'sent')
  assert.equal(flaky.polls, 3)
})

test('1줄 발송 — sendHiraLinkSms 가 queued:true 를 돌려주면 결과에 queueId·같은 링크가 남는다', async () => {
  const calls = { sendSms: [] }
  const deps = {
    createLink: async () => ({ ok: true, url: AUTH_URL }),
    sendSms: async (input) => {
      calls.sendSms.push(input)
      return { ok: true, queued: true, queueId: 'q-77', recipientMasked: '010-****-5678' }
    }
  }
  const out = await Q.quickSendHyphenLink(deps, { phone: '010-1234-5678', customerName: '', appOrigin: 'https://sj-invest.pages.dev', brandName: 'SJ INVEST' })
  assert.equal(out.ok, true)
  assert.equal(out.queued, true)
  assert.equal(out.queueId, 'q-77')
  assert.equal(out.maskedPhone, '010-****-5678')
  assert.equal(out.linkUrl, AUTH_URL)
  assert.ok(out.shareText.includes(AUTH_URL))
  assert.equal(out.suggestManual, false)
  assert.equal(calls.sendSms.length, 1)
})

test('폴링 결과 반영 — sent 는 완료 문구, failed/timeout 은 오류 + [수동 모드] + 같은 링크 유지', () => {
  const queuedOutcome = {
    ok: true,
    queued: true,
    queueId: 'q-1',
    maskedPhone: '010-****-5678',
    linkUrl: AUTH_URL,
    shareText: `안내 ${AUTH_URL}`,
    suggestManual: false
  }
  const sent = P.applySmsPollToOutcome(queuedOutcome, { outcome: 'sent', recipientMasked: '010-****-5678' })
  assert.equal(sent.ok, true)
  assert.equal(sent.queued, false)
  assert.equal(sent.suggestManual, false)
  assert.equal(sent.linkUrl, AUTH_URL)
  assert.equal(R.hiraLinkSmsSentText('hyphen_auth', sent.maskedPhone), '✅ 010-****-5678로 발송 완료! 고객님 인증 끝나면 여기로 바로 알림 와요')

  for (const polled of [
    { outcome: 'failed', code: 'SMS_QUEUE_FAILED', error: 'PC 워커가 문자를 보내지 못했어요 — IP 차단. 아래 [수동 모드]에서 같은 링크로 바로 보내 주세요.' },
    { outcome: 'timeout', code: 'SMS_QUEUE_TIMEOUT', error: 'PC 워커가 18초 안에 발송을 확인하지 못했어요. 아래 [수동 모드]에서 같은 링크로 바로 보내 주세요.' }
  ]) {
    const o = P.applySmsPollToOutcome(queuedOutcome, polled)
    assert.equal(o.ok, false)
    assert.equal(o.queued, false)
    assert.equal(o.suggestManual, true, '실패·시간 초과면 [수동 모드] 자동 펼침')
    assert.equal(o.code, polled.code)
    assert.equal(o.error, polled.error)
    assert.equal(o.linkUrl, AUTH_URL, '같은 링크를 그대로 유지 — 중복 링크 발급 없음')
    assert.equal(o.shareText, `안내 ${AUTH_URL}`)
  }
})

test('reducer — 워커 대기 중(queued)에는 번호 변경·재확인을 막고 완료/실패를 받는다', () => {
  let s = U.initialHiraLinkSmsUi('010-1234-5678')
  s = U.hiraLinkSmsUiReducer(s, { type: 'ask' })
  s = U.hiraLinkSmsUiReducer(s, { type: 'start' })
  s = U.hiraLinkSmsUiReducer(s, { type: 'queue', maskedPhone: '010-****-5678' })
  assert.equal(s.phase, 'queued')
  assert.equal(s.maskedPhone, '010-****-5678')
  // queued 중에는 번호·확인 요청을 무시한다(중복 발송 방지)
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'ask' }).phase, 'queued')
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'phone', value: '010-9999-8888' }).phone, '010-1234-5678')
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'cancel' }).phase, 'queued')
  // 완료·실패 모두 받는다
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'done', maskedPhone: '010-****-5678' }).phase, 'sent')
  const failed = U.hiraLinkSmsUiReducer(s, { type: 'fail', error: '시간 초과', code: 'SMS_QUEUE_TIMEOUT' })
  assert.equal(failed.phase, 'error')
  assert.equal(failed.code, 'SMS_QUEUE_TIMEOUT')
})

// ── 컴포넌트 첫 렌더 + 소스 불변식 ───────────────────────────────────────────────

const uiEntry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import HiraQuickSendBar from './src/renderer/src/components/health-record/HiraQuickSendBar'
import HealthLinkSmsSend from './src/renderer/src/components/health-record/HealthLinkSmsSend'
export const renderQuickBar = (props) => renderToStaticMarkup(h(HiraQuickSendBar, props))
export const renderSmsBox = (props) => renderToStaticMarkup(h(HealthLinkSmsSend, props))
`
const uiOut = await build({
  stdin: { contents: uiEntry, loader: 'tsx', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  tsconfig: join(root, 'tsconfig.web.json'),
  jsx: 'automatic',
  logLevel: 'silent',
  loader: { '.ttf': 'text', '.png': 'text', '.jpg': 'text', '.svg': 'text' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
})
const uiFile = join(dir, 'ui.cjs')
await writeFile(uiFile, uiOut.outputFiles[0].text)
const { createRequire } = await import('node:module')
const { renderQuickBar, renderSmsBox } = createRequire(import.meta.url)(uiFile)

test('컴포넌트 첫 렌더 — 1줄 바·문자 발송 칸은 그대로(대기 URL·버튼 유지, 대기 문구는 누르기 전엔 없음)', () => {
  const bar = renderQuickBar({ customerName: '', customerPhone: '', kind: 'medical-history' })
  assert.ok(bar.includes('data-testid="hira-quick-send-bar"'))
  assert.ok(bar.includes('⚡ 문자로 바로 보내기'))
  assert.ok(!bar.includes('PC 워커로 문자 보내는 중'))
  assert.ok(!bar.includes('data-testid="hira-quick-queued"'))
  const box = renderSmsBox({ kind: 'hyphen_auth', url: AUTH_URL, customerName: '홍길동', defaultPhone: '01012345678' })
  assert.ok(box.includes('data-testid="hira-sms-send-hyphen_auth"'))
  assert.ok(box.includes('⚡ 문자로 바로 발송'))
  assert.ok(!box.includes('PC 워커로 문자 보내는 중'))
})

test('소스 불변식 — UI 폴링 · 수동 모드 자동 펼침 · 같은 링크 재사용 · 번호 원문 로그 없음', async () => {
  const bar = await readFile(join(root, 'src/renderer/src/components/health-record/HiraQuickSendBar.tsx'), 'utf8')
  assert.ok(bar.includes(`'queued'`), '대기 중 단계')
  assert.ok(bar.includes('pollSmsOutboxQueue'))
  assert.ok(bar.includes('getSmsOutboxRow'))
  assert.ok(bar.includes('applySmsPollToOutcome'))
  assert.ok(bar.includes('SMS_QUEUE_WAITING_TEXT'), '📡 PC 워커로 문자 보내는 중… (잠시만요)')
  assert.ok(bar.includes('data-testid="hira-quick-queued"'))
  assert.ok(bar.includes("'PC 워커로 보내는 중…'"))
  assert.ok(bar.includes('setManualOpen(true)'), '실패·시간 초과면 수동 모드 자동 펼침')
  assert.ok(bar.includes('existingHyphenLink='), '이미 만든 링크를 수동 모드에 넘긴다(중복 링크 없음)')
  assert.ok(bar.includes('const busy = sending || phase === \'queued\''), '대기 중 중복 발송 잠금')
  assert.ok(!/console\.log/.test(bar))

  const box = await readFile(join(root, 'src/renderer/src/components/health-record/HealthLinkSmsSend.tsx'), 'utf8')
  assert.ok(box.includes('pollSmsOutboxQueue'))
  assert.ok(box.includes('SMS_QUEUE_WAITING_TEXT'))
  assert.ok(box.includes("type: 'queue'"))
  assert.ok(box.includes('res.queued && res.queueId'))
  assert.ok(!/console\.log/.test(box))

  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/hiraLinkSmsService.ts'), 'utf8')
  assert.ok(svc.includes('SMS_OUTBOX_TABLE'))
  assert.ok(svc.includes('getSmsOutboxRow'))
  assert.ok(svc.includes('data.queued === true'))
  assert.ok(svc.includes('data.queueId'))
  assert.ok(svc.includes('recipient_masked'))
  assert.ok(!/console\.log/.test(svc))

  const fn = await readFile(join(root, 'supabase/functions/send-hira-link-sms/index.ts'), 'utf8')
  assert.ok(fn.includes(`from '../../../src/shared/insurance/smsOutbox.ts'`))
  assert.ok(fn.includes('isSolapiIpError'))
  assert.ok(fn.includes('isWorkerRelayMode'))
  assert.ok(fn.includes('SMS_RELAY_MODE_ENV_KEY'))
  assert.ok(fn.includes('queueForWorker'))
  assert.ok(fn.includes("code: 'SMS_QUEUE_FAILED'"))
  assert.ok(fn.includes('queued: true, queueId'))
  assert.ok(fn.includes('202'))
  // 대기열로 넘기는 함수 안에서는 사용량 원장을 쓰지 않는다(워커가 sent 확인 뒤 1행)
  const queueBlock = fn.slice(fn.indexOf('const queueForWorker'), fn.indexOf("if (relayMode) return await queueForWorker"))
  assert.ok(!queueBlock.includes('staff_sms_usage_logs') && !queueBlock.includes('SMS_USAGE_TABLE'))
  assert.ok(!/console\.(log|error)\([^\n]*\btoPhone\b(?!:)/.test(fn.replace(/toPhone: toPhone/g, '')), '로그에 번호 원문 금지')

  const worker = await readFile(join(root, 'workers/kb-automation/src/index.ts'), 'utf8')
  assert.ok(worker.includes('runSmsOutboxOnce'))
  assert.ok(worker.includes('smsOutboxRelayConfigFromEnv'))
  assert.ok(worker.includes('SMS_OUTBOX_POLL_INTERVAL_MS'), '3초 타이머')
  assert.ok(worker.includes("[문자 릴레이] OFF"), '키가 없으면 안내 한 줄만 남기고 건너뛴다')
  assert.ok(worker.includes('smsOutboxGatewayFrom'))
  const workerMod = await readFile(join(root, 'workers/kb-automation/src/smsOutboxWorker.ts'), 'utf8')
  assert.equal(W.SMS_OUTBOX_POLL_INTERVAL_MS, 3000)
  assert.ok(workerMod.includes('claim_next_sms_outbox') || workerMod.includes('claimNext'))
  assert.ok(workerMod.includes('createHmac'), 'node:crypto HMAC — 새 npm 의존성 없음')
  assert.ok(!/from 'axios'|from 'node-fetch'/.test(workerMod), 'zero new npm dependencies')

  const envExample = await readFile(join(root, 'workers/kb-automation/.env.example'), 'utf8')
  for (const k of ['SOLAPI_API_KEY=', 'SOLAPI_API_SECRET=', 'SOLAPI_SENDER_PHONE=']) {
    assert.ok(envExample.includes(k), `.env.example 에 ${k}`)
  }
  const migration = await readFile(join(root, 'supabase/migrations/20261227_sms_outbox_queue.sql'), 'utf8')
  assert.ok(migration.includes('for update skip locked'))
  assert.ok(migration.includes('sms_outbox_queue_scrub_check'))
  assert.ok(migration.includes('staff_sms_usage_logs'))
})
