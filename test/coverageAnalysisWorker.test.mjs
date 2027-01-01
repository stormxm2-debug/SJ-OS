/**
 * KB 보장분석 자동 받기(PC 워커) + 화면 기록 가리기 테스트.
 * 실행: node --test test/coverageAnalysisWorker.test.mjs
 * 실제 KB·Supabase·판독 서버에는 연결하지 않는다(합성 값만).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const built = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/analysisFlow.ts'
      export * from './workers/kb-automation/src/coverageAnalysis.ts'
      export * from './workers/kb-automation/src/coverageAnalysisStore.ts'
      export * from './workers/kb-automation/src/recordMask.ts'
      export { birthShown, customerNameShown } from './workers/kb-automation/src/customerValues.ts'
      export { createWorkerLease, parseWorkerSlot } from './workers/kb-automation/src/workerLease.ts'
      export { createLogger } from './workers/kb-automation/src/logger.ts'
      export { KbOtpTimeoutError, PortalNotOpenedError, WrongCustomerError } from './workers/kb-automation/src/autoRegister.ts'
      export { registrationWorkerSupports, parseRegistrationWorkerSlot } from './src/renderer/src/services/commercial/registrationWorkerStatus.ts'
      export { coverageJobView, COVERAGE_ANALYSIS_FEATURE } from './src/shared/insurance/coverageAnalysisJob.ts'
      export { mergePolicyChunks, CHUNK_OVER_PAGES } from './src/shared/insurance/coverageChunks.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  external: ['pdf-lib'],
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      name: 'stubs',
      setup(b) {
        b.onResolve({ filter: /^playwright$|files\/pdfFill$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const chromium = {}; export const fillPdf = async () => {}',
          loader: 'js'
        }))
      }
    }
  ]
})
// pdf-lib 는 저장소의 것을 쓰므로 저장소 안에서 읽을 수 있는 자리에 둔다
const dir = await mkdtemp(join(root, 'node_modules', '.sj-coverage-'))
await writeFile(join(dir, 'bundle.mjs'), built.outputFiles[0].text)
const m = await import(join(dir, 'bundle.mjs'))
test.after(async () => (await import('node:fs/promises')).rm(dir, { recursive: true, force: true }))

const FLOW = {
  version: 1,
  insurerKey: 'kb손해',
  frameUrlIncludes: 'example.test',
  steps: [{ click: '#menu' }, { fill: 'rrnFront', into: '#rrn' }, { verifyCustomer: '#who' }],
  pdf: { click: '#print', manualSave: true }
}
const NOW = Date.parse('2026-12-28T10:00:00Z')
const ago = (min) => new Date(NOW - min * 60_000).toISOString()
const job = (over = {}) => ({
  id: 'job-1',
  staffId: 'staff-1',
  customerId: 'cust-1',
  insurerKey: 'kb손해',
  status: 'requested',
  attempts: 0,
  startedAt: '',
  updatedAt: ago(0),
  customer: { name: '홍길동', rrn: '800101-1234567', phone: '010-1234-5678' },
  ...over
})
const DOC = { insurer: '샘플손해', product: '건강보험', monthlyPremium: 30000, contractDate: null, items: [{ label: '암진단비', category: '암진단', amountText: '3,000만원', amountManwon: 3000, premium: null }] }

async function pdfOf(pages) {
  const d = await PDFDocument.create()
  for (let i = 0; i < pages; i += 1) d.addPage([200, 200])
  return Buffer.from(await d.save())
}

async function setup({ jobs = [job()], dryRun = false, session, extract, claim = true, begin = true, save = { ok: true }, attach } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'sj-coverage-'))
  const cfg = { dryRun, outDir: join(base, 'out'), downloadDir: base }
  const logger = m.createLogger({ prefix: 'T' })
  const calls = { finish: [], claim: 0, sessions: [], extract: [], saved: [], requests: [], begin: 0, end: 0, attached: [] }
  const store = {
    openJobs: async () => jobs,
    request: async (r) => (calls.requests.push(r), { ok: true, created: true }),
    claim: async () => ((calls.claim += 1), claim),
    finish: async (id, patch) => (calls.finish.push({ id, ...patch }), { ok: true }),
    extract: async (i) => (calls.extract.push(i), extract ? extract(calls.extract.length, i) : { ok: true, docs: [DOC] }),
    saveAnalysis: async (s) => (calls.saved.push(s), save),
    ...(attach ? { attachPdf: async (a) => (calls.attached.push(a), attach(a)) } : {})
  }
  const coverage = m.createCoverageAnalysis({
    cfg,
    logger,
    store,
    lease: { begin: async () => ((calls.begin += 1), begin), end: async () => void (calls.end += 1) },
    insurer: { key: 'kb손해', name: 'KB손해보험', slug: 'kb' },
    registrationFlow: { version: 1, login: {}, registerOnly: true, autoRegister: { x: 1 } },
    flow: FLOW,
    flowFileName: 'kb-analysis.flow.json',
    waitForOtp: async () => '123456',
    fileNameFor: (n) => `KB보장분석_${n}_1.pdf`,
    now: () => new Date(NOW),
    sleep: async () => undefined,
    runSession: async (input) => {
      calls.sessions.push(input)
      if (session) return session(input)
      const rawPdfPath = join(base, 'raw.pdf')
      await writeFile(rawPdfPath, await pdfOf(2))
      return { rawPdfPath }
    }
  })
  return { coverage, calls, logger, cfg, base, text: () => logger.lines.join('\n') }
}

test('고객 이름 확인 — 가운데를 가린 이름은 같고, 비슷한 다른 이름은 다르다', () => {
  for (const ok of ['홍길동', '홍길동님', '홍길동 고객님', '고객명: 홍*동 (남)', '홍**', '[홍 길 동]']) assert.equal(m.customerNameShown(ok, '홍길동'), true, ok)
  for (const no of ['', '***', '홍길순', '홍길동이', '남궁홍길동', '김*동']) assert.equal(m.customerNameShown(no, '홍길동'), false, no)
  assert.equal(m.customerNameShown('김철수', '김철'), false)
  assert.equal(m.customerNameShown('아무개', ''), false)
})

test('화면 순서 파일 — 이름 확인 단계가 없으면 받지 않고, 없는 파일은 조용히 꺼진다', async () => {
  assert.deepEqual(m.validateAnalysisFlow(FLOW), [])
  assert.match(m.validateAnalysisFlow({ ...FLOW, steps: [{ click: '#a' }] }).join(), /verifyCustomer/)
  assert.match(m.validateAnalysisFlow({ ...FLOW, steps: [...FLOW.steps, { verifyCustomer: '#w', optional: true }] }).join(), /건너뛸 수 없습니다/)
  assert.match(m.validateAnalysisFlow({ ...FLOW, steps: [...FLOW.steps, { click: '#a', waitFor: '#b' }] }).join(), /하나만/)
  assert.match(m.validateAnalysisFlow({ ...FLOW, steps: [...FLOW.steps, { fill: 'password', into: '#a' }] }).join(), /고객 칸 이름/)
  assert.match(m.validateAnalysisFlow({ ...FLOW, pdf: {} }).join(), /pdf\.click/)
  assert.ok(m.validateAnalysisFlow(null).length > 0)

  const d = await mkdtemp(join(tmpdir(), 'sj-flow-'))
  assert.equal(m.loadAnalysisFlow(join(d, 'none.json')).status, 'missing')
  await writeFile(join(d, 'bad.json'), '{')
  assert.equal(m.loadAnalysisFlow(join(d, 'bad.json')).status, 'invalid')
  await writeFile(join(d, 'ok.json'), JSON.stringify(FLOW))
  assert.equal(m.loadAnalysisFlow(join(d, 'ok.json')).status, 'ok')
})

test('생년월일 확인 — 여섯 자리·여덟 자리만 같다고 보고, 다른 세기·나이·가린 값은 다르다', () => {
  for (const ok of ['800101', '1980-01-01', '1980.01.01', '80/01/01']) assert.equal(m.birthShown(ok, '800101-1234567'), true, ok)
  for (const no of ['', '46', '2080-01-01', '1980-01-02', '1980-**-**', '홍길동 800101']) assert.equal(m.birthShown(no, '800101-1234567'), false, no)
  assert.equal(m.birthShown('2005-03-02', '050302-3234567'), true)
  assert.equal(m.birthShown('800101', ''), false)
})

test('저장소의 KB 보장분석 순서 파일 — 형식이 맞고, 바뀌는 칸 번호나 개인정보가 없다', async () => {
  const path = join(root, 'workers/kb-automation/flows/kb-analysis.flow.json')
  const loaded = m.loadAnalysisFlow(path)
  assert.equal(loaded.status, 'ok', JSON.stringify(loaded))
  assert.doesNotMatch((await readFile(path, 'utf8')).replace(/"timeoutMs": \d+/g, ''), /1kauj|wq_uuid|MAIN_\d+|\d{6,}/)
  const confirm = new RegExp(loaded.flow.pdf.acceptConfirm)
  assert.ok(confirm.test('PDF로 저장하시겠습니까?'))
  for (const no of ['고객에게 발송하시겠습니까?', '저장 후 전송하시겠습니까?', '계속하시겠습니까?']) assert.equal(confirm.test(no), false, no)
  assert.match(m.validateAnalysisFlow({ ...FLOW, steps: [{ pickCustomer: 'tr', optional: true }] }).join(), /건너뛸 수 없습니다/)
  assert.match(m.validateAnalysisFlow({ ...FLOW, pdf: { click: '#a', acceptConfirm: '(' } }).join(), /acceptConfirm/)
})

test('보장분석 흐름은 로그인만 빌려 쓰고 등록·저장 단계로 가지 않는다', () => {
  const f = m.analysisSessionFlow({ version: 1, login: { id: '#i' }, registerOnly: true, autoRegister: { a: 1 }, submit: { click: '#s' } }, FLOW)
  assert.equal(f.registerOnly, false)
  assert.equal(f.autoRegister, undefined)
  assert.equal(f.login.id, '#i')
  assert.equal(f.downloadConsentPdf.beforeRegister, true)
  assert.equal(f.downloadConsentPdf.document.name, '보장분석표')
  assert.equal(f.downloadConsentPdf.steps[0].frameUrlIncludes, 'example.test')
})

test('작업 고르기 — 다시 할 시각 전이면 건너뛰고, 오래 멈춘 작업은 다시 집는다', () => {
  const pick = (j) => m.pickCoverageJob([j], 'kb손해', NOW)?.id ?? null
  assert.equal(pick(job()), 'job-1')
  assert.equal(pick(job({ attempts: 1, updatedAt: ago(1) })), null)
  assert.equal(pick(job({ attempts: 1, updatedAt: ago(2) })), 'job-1')
  assert.equal(pick(job({ attempts: 2, updatedAt: ago(9) })), null)
  assert.equal(pick(job({ attempts: 2, updatedAt: ago(10) })), 'job-1')
  assert.equal(pick(job({ status: 'running', attempts: 1, startedAt: ago(19) })), null)
  assert.equal(pick(job({ status: 'running', attempts: 1, startedAt: ago(20) })), 'job-1')
  assert.equal(pick(job({ insurerKey: 'db손해' })), null)
})

test('정상 — PDF 를 out 폴더에 두고, 읽은 증권을 이전(기존) 보험으로 저장한다', async () => {
  const s = await setup({ extract: () => ({ ok: true, docs: [DOC, { ...DOC, insurer: '빈증권', items: [] }] }) })
  assert.equal(await s.coverage.runOnce(), 'done')
  assert.equal(s.calls.sessions[0].flow.downloadConsentPdf.document.fileTag, 'analysis')
  assert.deepEqual(await readdir(s.cfg.outDir), ['KB보장분석_홍길동_1.pdf'])
  assert.equal(existsSync(join(s.base, 'raw.pdf')), false, '받은 원본은 옮긴 뒤 남기지 않는다')
  const saved = s.calls.saved[0]
  assert.equal(saved.id, 'kb-auto-job-1')
  assert.equal(saved.customerId, 'cust-1')
  assert.equal(saved.docs.length, 1, '담보가 없는 증권은 넣지 않는다')
  assert.equal(saved.docs[0].kind, 'before')
  assert.equal(s.calls.extract[0].fileName.includes('홍길동'), false, '판독 서버에 이름이 든 파일 이름을 보내지 않는다')
  assert.deepEqual(s.calls.finish, [{ id: 'job-1', status: 'done', note: null, analysisId: 'kb-auto-job-1' }])
  assert.equal(s.calls.begin, s.calls.end)
  assert.doesNotMatch(s.text(), /홍길동|800101|1234567|010-1234/, '로그에 고객 정보가 없어야 한다')
})

test('시험 모드 — 작업을 집지도 만들지도 않는다', async () => {
  const s = await setup({ dryRun: true })
  assert.equal(await s.coverage.runOnce(), 'idle')
  assert.equal(await s.coverage.runOnce(), 'idle')
  await s.coverage.requestAfterRegistration({ id: 'r', customerId: 'c' }, 'kb손해')
  assert.deepEqual([s.calls.claim, s.calls.sessions.length, s.calls.finish.length, s.calls.requests.length, s.calls.begin], [0, 0, 0, 0, 0])
  assert.equal(s.text().match(/DRY_RUN/g).length, 1, '같은 안내를 되풀이하지 않는다')
})

test('화면이 안 열리거나 인증번호가 늦으면 다시 대기로, 세 번째에는 실패로', async () => {
  const portal = () => {
    throw new m.PortalNotOpenedError('보험사 화면이 열리지 않았습니다.')
  }
  const first = await setup({ session: portal })
  assert.equal(await first.coverage.runOnce(), 'retry')
  assert.equal(first.calls.finish[0].status, 'requested')
  assert.match(first.calls.finish[0].note, /2분 뒤 다시 합니다\(1\/3\)/)

  const second = await setup({
    jobs: [job({ attempts: 1, updatedAt: ago(5) })],
    session: () => {
      throw new m.KbOtpTimeoutError('인증번호가 오지 않았습니다.')
    }
  })
  assert.equal(await second.coverage.runOnce(), 'retry')
  assert.match(second.calls.finish[0].note, /10분 뒤 다시 합니다\(2\/3\)/)

  const third = await setup({ jobs: [job({ attempts: 2, updatedAt: ago(30) })], session: portal })
  assert.equal(await third.coverage.runOnce(), 'failed')
  assert.equal(third.calls.finish[0].status, 'failed')

  // 도중에 꺼지기만 되풀이한 작업도 세 번에서 멈춘다
  const stale = await setup({ jobs: [job({ status: 'running', attempts: 3, startedAt: ago(60) })] })
  assert.equal(await stale.coverage.runOnce(), 'failed')
  assert.equal(stale.calls.sessions.length, 0)
})

test('다른 고객이 보이면 바로 실패로 알리고 이름은 남기지 않는다', async () => {
  const s = await setup({
    session: () => {
      throw new m.WrongCustomerError('화면에 보이는 이름이 이 고객(홍길동)과 달라 받지 않았습니다.')
    }
  })
  assert.equal(await s.coverage.runOnce(), 'failed')
  assert.equal(s.calls.extract.length, 0)
  assert.equal(s.calls.finish[0].status, 'failed')
  assert.doesNotMatch(s.calls.finish[0].note + s.text(), /홍길동/)
})

test('읽기 실패 — 끊긴 것은 한 번 더 읽고, 그래도 안 되면 PDF 자리를 알려 준다', async () => {
  const again = await setup({ extract: (n) => (n === 1 ? { ok: false, retry: true, error: '연결 끊김' } : { ok: true, docs: [DOC] }) })
  assert.equal(await again.coverage.runOnce(), 'done')
  assert.equal(again.calls.extract.length, 2)

  const failed = await setup({ extract: () => ({ ok: false, retry: false, error: '판독 시간이 초과되었습니다.' }) })
  assert.equal(await failed.coverage.runOnce(), 'failed')
  assert.equal(failed.calls.extract.length, 1)
  assert.match(failed.calls.finish[0].note, /out 폴더/)
  assert.deepEqual(await readdir(failed.cfg.outDir), ['KB보장분석_홍길동_1.pdf'])

  const unsaved = await setup({ save: { ok: false, error: '권한 없음' } })
  assert.equal(await unsaved.coverage.runOnce(), 'failed')
  assert.match(unsaved.calls.finish[0].note, /저장하지 못했습니다/)
})

test('긴 PDF 는 나눠 읽고, 한 부분이라도 실패하면 일부만 저장하지 않는다', async () => {
  const pdf = await pdfOf(m.CHUNK_OVER_PAGES + 5)
  const seen = []
  const ok = await m.readCoveragePdf(pdf, async (i) => (seen.push(i.chunk), { ok: true, docs: [DOC] }))
  assert.equal(ok.ok, true)
  assert.ok(seen.length > 1 && seen.every(Boolean))
  const chunks = seen.length
  const bad = await m.readCoveragePdf(pdf, async () => (seen.push(true) === chunks + 2 ? { ok: false, retry: false, error: 'X' } : { ok: true, docs: [DOC] }))
  assert.equal(bad.ok, false)
  assert.match(bad.error, /읽지 못했습니다 — X/)
  const none = await m.readCoveragePdf(await pdfOf(1), async () => ({ ok: true, docs: [{ ...DOC, items: [] }] }))
  assert.match(none.error, /담보를 찾지 못했습니다/)
})

test('다른 PC 가 먼저 집었거나 이 PC 차례가 아니면 KB 를 열지 않는다', async () => {
  const taken = await setup({ claim: false })
  assert.equal(await taken.coverage.runOnce(), 'idle')
  assert.equal(taken.calls.sessions.length, 0)
  assert.equal(taken.calls.end, 1)
  const rest = await setup({ begin: false })
  assert.equal(await rest.coverage.runOnce(), 'lease_lost')
  assert.equal(rest.calls.claim, 0)
  const noTable = await setup({ jobs: null })
  assert.equal(await noTable.coverage.runOnce(), 'idle')
})

test('등록이 끝나면 KB 고객만 작업을 만든다', async () => {
  const s = await setup()
  await s.coverage.requestAfterRegistration({ id: 'reg-1', customerId: 'cust-1' }, 'KB손해보험')
  await s.coverage.requestAfterRegistration({ id: 'reg-2', customerId: 'cust-2' }, 'db손해')
  assert.deepEqual(s.calls.requests, [{ customerId: 'cust-1', registrationId: 'reg-1', insurerKey: 'kb손해' }])
})

/** Supabase 질의 흉내 — 부른 순서를 남기고 정해진 답을 돌려준다. */
function fakeClient(answer) {
  const log = []
  const client = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    from(table) {
      const q = { table, steps: [] }
      log.push(q)
      const p = new Proxy(
        {},
        {
          get: (_t, k) =>
            k === 'then'
              ? (res, rej) => Promise.resolve(answer(q)).then(res, rej)
              : (...args) => (q.steps.push([k, ...args]), p)
        }
      )
      return p
    }
  }
  return { client, log }
}

test('서버 — 본인 작업만 읽고, 겹친 요청은 성공으로, 표가 없으면 쉰다', async () => {
  const row = { id: 'j', staff_id: 'me', customer_id: 'c', insurer_key: 'kb손해', status: 'requested', attempts: 0, customer: { name: '홍길동', rrn: '8001011234567' } }
  const f = fakeClient((q) => {
    const op = q.steps[0][0]
    if (op === 'select') return { data: [row, { ...row, id: 'x', staff_id: 'other' }], error: null }
    if (op === 'insert') return { data: null, error: { code: '23505', message: 'dup' } }
    if (op === 'update') return { data: [{ id: 'j' }], error: null }
    return { data: null, error: null }
  })
  const store = m.createCoverageAnalysisStore({ client: f.client, staffId: 'me', functionsUrl: 'https://f', anonKey: 'anon', now: () => new Date(NOW) })
  const jobs = await store.openJobs()
  assert.deepEqual(jobs.map((j) => j.id), ['j'])
  assert.deepEqual(await store.request({ customerId: 'c', insurerKey: 'kb손해' }), { ok: true, created: false })
  assert.equal(await store.claim(jobs[0]), true)
  const claim = f.log.at(-1).steps
  assert.equal(claim[0][1].attempts, 1)
  assert.deepEqual(claim.filter((s) => s[0] === 'eq').map((s) => s[1]), ['id', 'status', 'attempts'])
  assert.deepEqual(await store.saveAnalysis({ id: 'a', customerId: 'c', customerName: '홍길동', docs: [] }), { ok: true })
  const up = f.log.at(-1)
  assert.equal(up.table, 'coverage_ba_analyses')
  assert.equal(up.steps[0][1].owner_staff_id, 'me')

  const missing = fakeClient(() => ({ data: null, error: { code: 'PGRST205', message: 'x' } }))
  assert.equal(await m.createCoverageAnalysisStore({ client: missing.client, staffId: 'me', functionsUrl: '', anonKey: '' }).openJobs(), null)
})

test('판독 — 로그인 표를 붙여 보내고, 시간 초과(504)는 바로 다시 보내지 않는다', async () => {
  const sent = []
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body })
  const make = (res) =>
    m.createCoverageAnalysisStore({
      client: fakeClient(() => ({ error: null })).client,
      staffId: 'me',
      functionsUrl: 'https://f',
      anonKey: 'anon',
      fetchFn: async (url, init) => (sent.push({ url, init }), res)
    })
  const ok = await make(reply(200, { success: true, policies: [{ insurer: 'A', items: [{ label: '암', amountManwon: 100 }] }] })).extract({ fileName: 'a.pdf', pdf: Buffer.from('x'), chunk: true })
  assert.equal(ok.ok, true)
  assert.equal(ok.docs[0].items.length, 1)
  assert.equal(sent[0].url, 'https://f/coverage-extract')
  assert.equal(sent[0].init.headers.Authorization, 'Bearer tok')
  assert.equal(JSON.parse(sent[0].init.body).chunk, true)
  assert.equal((await make(reply(504, {})).extract({ fileName: 'a', pdf: Buffer.from('x'), chunk: false })).retry, false)
  assert.equal((await make(reply(500, { error: '잠시 오류' })).extract({ fileName: 'a', pdf: Buffer.from('x'), chunk: false })).retry, true)
})

test('PC 상태 표시 — 할 수 있는 기능을 적고, 앱은 그 표시가 있을 때만 단추를 보여 준다', async () => {
  const claimWith = async (features) => {
    let value = null
    const store = {
      readWorkerSlot: async () => ({ value, exists: value !== null }),
      writeWorkerSlot: async (_row, v) => ((value = v), true)
    }
    const lease = m.createWorkerLease({ store, name: 'PC', staffId: 's', dryRun: false, logger: m.createLogger({ prefix: 'T' }), features })
    assert.equal(await lease.begin(), true)
    await lease.end()
    await lease.release()
    return value
  }
  assert.equal(JSON.parse(await claimWith([])).feat, undefined, '기능이 없으면 예전과 같은 값을 쓴다')
  const parsed = m.parseWorkerSlot(await claimWith(['coverage-analysis']))
  assert.deepEqual(parsed.feat, ['coverage-analysis'], '일을 시작·끝내고 꺼도 표시가 남는다')
  const raw = JSON.stringify(parsed)
  assert.equal(m.registrationWorkerSupports(raw, m.COVERAGE_ANALYSIS_FEATURE), true)
  assert.ok(m.parseRegistrationWorkerSlot(raw), '기존 배지도 그대로 읽는다')
  for (const no of [null, '', '{', 'null', JSON.stringify({ v: 1, feat: 'x' })]) assert.equal(m.registrationWorkerSupports(no, m.COVERAGE_ANALYSIS_FEATURE), false)
})

test('화면 문구 — 기능이 없으면 숨기고, 진행 중에는 단추를 없앤다', () => {
  const on = { supported: true, online: true }
  assert.equal(m.coverageJobView(null, { supported: false, online: true }), null)
  assert.equal(m.coverageJobView(null, on).action, 'KB에서 자동으로 받기')
  const j = (status, note = null) => ({ id: '1', status, note, analysisId: null, finishedAt: null })
  assert.equal(m.coverageJobView(j('requested'), on).action, null)
  assert.match(m.coverageJobView(j('running'), { supported: true, online: false }).detail, /꺼져/)
  assert.equal(m.coverageJobView(j('failed', '이유'), on).detail, '이유')
  assert.equal(m.coverageJobView(j('failed'), { supported: false, online: false }).action, null)
})

test('나눠 읽은 증권을 합쳐도 납입완료 표시가 남는다', () => {
  const part = (over) => ({ ...DOC, contractDate: '2010-01-01', ...over })
  const [merged] = m.mergePolicyChunks([[part({ paidUp: true })], [part({ items: [{ ...DOC.items[0], label: '뇌졸중진단비' }] })]])
  assert.equal(merged.paidUp, true)
  assert.equal('paidUp' in m.mergePolicyChunks([[part({})], [part({})]])[0], false)
})

test('화면 기록 가리기 — 이름·입력값·긴 숫자는 지우고 버튼 위치는 남긴다', () => {
  const out = m.maskRecording(
    String.raw`await page.goto('https://sfa.example.test/main.do?token=abcd&u=9');
await page.locator('#mf_wfm_1234567_ibx_userId').fill('agent007');
await page.getByRole('textbox', { name: '비밀번호' }).fill('p\'w!23');
await page.getByRole('textbox', { name: '인증번호' }).fill('482913');
await page.getByRole('button', { name: '3' }).click();
await page.locator('#nm').fill('홍길동');
await page.getByRole('row', { name: '1 홍길동 800101-1****** 010-1234-5678 홍*동' }).click();
await page.locator('div').filter({ hasText: /^홍길동 \(1980\.01\.01\)$/ }).click();
await page.getByText('김 설 계 님 agent007').click();
await page.locator('#birth').selectOption('1980');
await page.locator('#row_800101-1234567').click();
await page.getByText('1980년 1월 1일 a.b@c.co.kr 123,456원').click();
await page.locator('tr:nth-child(2) > td').click();`,
    { hide: ['김설계'] }
  )
  assert.doesNotMatch(out, /홍길동|홍\*동|설\s*계|agent007|w!23|482913|800101|1980|5678|abcd|a\.b@|123,456|name: '3'/)
  assert.match(out, /#mf_wfm_1234567_ibx_userId/)
  assert.match(out, /name: '비밀번호'/)
  assert.match(out, /\(숫자 6자리\)/)
  assert.match(out, /tr:nth-child\(2\) > td/)
  assert.equal(out.split('\n').length, 13)
  assert.equal(m.hasRecordedActions("await page.goto('x')"), false)
  assert.equal(m.hasRecordedActions("await page.locator('a').click()"), true)
})

test('올리면 안 되는 기록은 저장소에서 빠지고, 화면 순서 파일만 올라간다', async () => {
  const lines = (await readFile(join(root, 'workers/kb-automation/.gitignore'), 'utf8')).split('\n')
  assert.ok(lines.indexOf('flows/*') < lines.indexOf('!flows/*-analysis.flow.json'))
  assert.ok(!lines.some((l) => l.startsWith('!') && /recorded|masked/.test(l)))
})

test('받은 KB 보장분석 PDF 를 고객 첨부 서류로 올리고, 실패해도 분석은 계속한다', async () => {
  const ok = await setup({ attach: () => ({ ok: true }) })
  assert.equal(await ok.coverage.runOnce(), 'done')
  assert.equal(ok.calls.attached.length, 1)
  assert.equal(ok.calls.attached[0].customerId, 'cust-1')
  assert.ok(ok.calls.attached[0].pdf.byteLength > 0)
  assert.match(ok.text(), /첨부 서류에 올렸습니다/)

  const bad = await setup({ attach: () => ({ ok: false, error: '홍길동 권한 없음' }) })
  assert.equal(await bad.coverage.runOnce(), 'done', '첨부 실패는 보장분석 저장을 막지 않는다')
  assert.equal(bad.calls.saved.length, 1)
  assert.doesNotMatch(bad.text(), /홍길동/, '실패 안내에도 고객 이름을 남기지 않는다')
})

test('KB 보장분석 첨부 — 예전 것은 새 것으로 바꾸고, 첨부가 꽉 차면 붙이지 않는다', () => {
  const next = { path: 'me/new.pdf', name: 'KB보장분석_홍길동_20270101.pdf', kind: 'pdf' }
  const cur = [
    { path: 'me/a.jpg', name: '신분증.jpg', kind: 'image' },
    { path: 'me/old.pdf', name: 'KB보장분석_홍길동_20261201.pdf', kind: 'pdf' }
  ]
  const r = m.withKbAnalysisAttachment(cur, next)
  assert.deepEqual(r.list.map((a) => a.path), ['me/a.jpg', 'me/new.pdf'])
  assert.deepEqual(r.removed, ['me/old.pdf'])
  assert.deepEqual(m.withKbAnalysisAttachment(null, next).list, [next])
  const full = Array.from({ length: m.MAX_CUSTOMER_ATTACHMENTS }, (_, i) => ({ path: `me/${i}`, name: `f${i}`, kind: 'image' }))
  assert.equal(m.withKbAnalysisAttachment(full, next), null)
  assert.notEqual(m.withKbAnalysisAttachment([...full.slice(1), cur[1]], next), null, '예전 KB 것을 바꾸는 자리는 센다')
})
