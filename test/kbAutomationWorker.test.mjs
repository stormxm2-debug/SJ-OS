/**
 * KB손해보험 고객등록 자동화 워커 테스트.
 * 실행: node --test test/kbAutomationWorker.test.mjs
 *
 * 검증 범위:
 *  1) KB손해보험 대기 필터 (status='requested' + 정규화 키 kb손해, KB라이프·KB생명 제외)
 *  2) DRY_RUN 기본값 (true) · DRY_RUN 시 최종 제출 클릭/팩스/상태변경 차단
 *  3) OTP 만료·신규(수신 시각) 필터
 *  4) 13슬롯 동의서 PDF 실제 채움 (1쪽 3 · 2쪽 4 · 3쪽 2 V체크 + 작성일 3 + 서명 1)
 *  5) 민감값 로그 마스킹 (주민번호 뒷자리·비밀번호·OTP·서명 이미지)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, PDFArray, decodePDFRawStream } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const bundled = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/config.ts'
      export * from './workers/kb-automation/src/logger.ts'
      export * from './workers/kb-automation/src/customerValues.ts'
      export * from './workers/kb-automation/src/kbFlow.ts'
      export * from './workers/kb-automation/src/sjClient.ts'
      export * from './workers/kb-automation/src/pdfStamp.ts'
      export * from './workers/kb-automation/src/kbInput.ts'
      export { REGISTRATION_CONSENT_SLOTS } from './src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts'
      export {
        REGISTRATION_CONSENT_KB_TARGET,
        REGISTRATION_FAX_DEFAULTS,
        registrationConsentFaxDigitsForTarget
      } from './src/shared/insurance/registrationConsentFax.ts'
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
      // 앱의 브라우저용 pdfFill(?url 폰트 에셋)은 워커가 쓰지 않는다 — 지연 import stub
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
const bundleDir = await mkdtemp(join(tmpdir(), 'sj-kb-worker-'))
const bundleFile = join(bundleDir, 'mod.mjs')
await writeFile(bundleFile, bundled.outputFiles[0].text, 'utf8')
const mod = await import(bundleFile)

const {
  parseDryRun,
  loadConfig,
  parseDotEnv,
  maskSensitive,
  createLogger,
  buildCustomerValues,
  splitRrn,
  splitPhone,
  splitZipFromAddress,
  KB_FLOW_MISSING_GUIDANCE,
  loadKbFlow,
  validateKbFlow,
  parseKbFlow,
  shouldClickSubmit,
  isLiveRunBlocked,
  filterPendingKbRegistrations,
  isKbPendingRegistration,
  otherInsurersInRegistration,
  pickFreshOtp,
  createSjClient,
  buildStaffCredentials,
  explainStaffLoginFailure,
  KB_CONSENT_TARGET,
  KB_CONSENT_FAX,
  KB_CONSENT_FAX_DIGITS,
  buildStampItems,
  stampConsentPdf,
  REGISTRATION_CONSENT_SLOTS,
  REGISTRATION_CONSENT_KB_TARGET,
  REGISTRATION_FAX_DEFAULTS,
  registrationConsentFaxDigitsForTarget
} = mod

const FONT_PATH = resolve(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf')

// ═══════════════════════════════════════════════════════════════════
// 1) KB손해보험 대기 필터
// ═══════════════════════════════════════════════════════════════════

test('KB 대기 필터 — status=requested + kb손해만 (KB라이프·KB생명·타 보험사·완료 제외)', () => {
  const rows = [
    { id: 'a', status: 'requested', insurers: ['KB손해보험'] },
    { id: 'b', status: 'requested', insurers: ['삼성화재', 'KB손보'] },
    { id: 'c', status: 'requested', insurers: ['KB라이프생명'] },
    { id: 'd', status: 'requested', insurers: ['KB생명'] },
    { id: 'e', status: 'done', insurers: ['KB손해보험'] },
    { id: 'f', status: 'requested', insurers: ['삼성화재', 'DB손해보험'] },
    { id: 'g', status: 'requested', insurers: [] }
  ]
  const picked = filterPendingKbRegistrations(rows).map((r) => r.id)
  assert.deepEqual(picked, ['a', 'b'])
  assert.equal(isKbPendingRegistration(rows[0]), true)
  assert.equal(isKbPendingRegistration(rows[1]), true)
  assert.equal(isKbPendingRegistration(rows[2]), false)
  assert.equal(isKbPendingRegistration(rows[3]), false)
  assert.equal(isKbPendingRegistration(rows[4]), false)
  assert.equal(isKbPendingRegistration(null), false)
  assert.deepEqual(filterPendingKbRegistrations(undefined), [])
})

test('KB 외 다른 보험사 감지 — 같은 요청에 KB 말고 다른 보험사가 섞였는지', () => {
  assert.deepEqual(otherInsurersInRegistration(['KB손해보험']), [])
  assert.deepEqual(otherInsurersInRegistration(['KB손해보험', '기타']), [])
  assert.deepEqual(otherInsurersInRegistration(['kb손보', '삼성화재']), ['삼성화재'])
})

// ═══════════════════════════════════════════════════════════════════
// 2) DRY_RUN 기본값 · 제출/팩스 차단
// ═══════════════════════════════════════════════════════════════════

test('DRY_RUN — 기본값은 항상 true, "false" 를 명시했을 때만 해제', () => {
  assert.equal(parseDryRun(undefined), true)
  assert.equal(parseDryRun(''), true)
  assert.equal(parseDryRun('true'), true)
  assert.equal(parseDryRun('TRUE'), true)
  assert.equal(parseDryRun('yes'), true)
  assert.equal(parseDryRun('아무값'), true)
  assert.equal(parseDryRun('false'), false)
  assert.equal(parseDryRun(' FALSE '), false)
  assert.equal(parseDryRun('0'), false)
  assert.equal(parseDryRun('off'), false)
  assert.equal(parseDryRun(false), false)
  assert.equal(parseDryRun(true), true)
})

test('loadConfig — DRY_RUN 기본 true · 폴링 15초 · 다운로드 감시 폴더 · --dry-run 강제', () => {
  const baseDir = join(bundleDir, 'worker-base')
  const cfg = loadConfig({}, { baseDir })
  assert.equal(cfg.dryRun, true)
  assert.equal(cfg.pollIntervalMs, 15000)
  assert.equal(cfg.downloadDir, join(baseDir, 'downloads'))
  assert.equal(cfg.flowPath, join(baseDir, 'kb-flow.json'))
  assert.equal(cfg.browserChannel, 'chrome')
  assert.equal(cfg.headless, false)
  // env 로 live 를 요청해도 CLI --dry-run(forceDryRun) 이 이긴다
  const forced = loadConfig({ DRY_RUN: 'false', POLL_INTERVAL_MS: '5000' }, { baseDir, forceDryRun: true })
  assert.equal(forced.dryRun, true)
  assert.equal(forced.pollIntervalMs, 5000)
  const live = loadConfig({ DRY_RUN: 'false' }, { baseDir })
  assert.equal(live.dryRun, false)
  // 잘못된 폴링 간격은 기본값으로
  assert.equal(loadConfig({ POLL_INTERVAL_MS: 'abc' }, { baseDir }).pollIntervalMs, 15000)
})

test('parseDotEnv — 주석·따옴표·빈 줄 처리', () => {
  const env = parseDotEnv('# 주석\nA=1\n\nB="따옴표 값"\nC=\'single\'\n#D=4\n')
  assert.deepEqual(env, { A: '1', B: '따옴표 값', C: 'single' })
})

test('shouldClickSubmit — DRY_RUN=true 이면 최종 제출 클릭 금지', () => {
  assert.equal(shouldClickSubmit(true), false)
  assert.equal(shouldClickSubmit(false), true)
})

function explodingClient() {
  return new Proxy(
    {},
    {
      get() {
        throw new Error('DRY_RUN 에서는 Supabase 클라이언트에 접근하면 안 됩니다')
      }
    }
  )
}

test('DRY_RUN=true — 팩스 발송·상태 변경(메모/완료)은 클라이언트/네트워크를 전혀 건드리지 않는다', async () => {
  const sj = createSjClient({
    client: explodingClient(),
    dryRun: true,
    functionsUrl: 'https://example.invalid/functions/v1',
    anonKey: 'anon',
    fetchFn: async () => {
      throw new Error('DRY_RUN 에서는 fetch 하면 안 됩니다')
    }
  })
  const fax = await sj.sendConsentFaxSolapi({
    pdfBytes: new Uint8Array([1, 2, 3]),
    fileName: 'KB고객등록동의서_홍길동.pdf',
    customerId: 'cust-1',
    customerName: '홍길동'
  })
  assert.equal(fax.ok, true)
  assert.equal(fax.skipped, true)
  assert.equal(fax.reason, 'DRY_RUN')
  assert.equal(fax.fax, '0505-136-4943')
  assert.equal(fax.target, REGISTRATION_CONSENT_KB_TARGET)

  const done = await sj.markRegistrationDone({ id: 'reg-1', customerId: 'cust-1', customerName: '홍길동', insurers: ['KB손해보험'], status: 'requested', requestedAt: '' })
  assert.equal(done.ok, true)
  assert.equal(done.skipped, true)
  const note = await sj.markRegistrationNote('reg-1', '메모')
  assert.equal(note.ok, true)
  assert.equal(note.skipped, true)
})

test('KB 동의서 전용 대상 — 공유 화이트리스트 상수와 일치하고 FAX 는 0505-136-4943', () => {
  assert.equal(KB_CONSENT_TARGET, REGISTRATION_CONSENT_KB_TARGET)
  assert.equal(KB_CONSENT_TARGET, 'KB손해보험 고객등록동의서')
  assert.equal(KB_CONSENT_FAX, '0505-136-4943')
  assert.equal(KB_CONSENT_FAX_DIGITS, '05051364943')
  assert.equal(regstConsentDigits(KB_CONSENT_TARGET), '05051364943')
  assert.equal(REGISTRATION_FAX_DEFAULTS.KB손해보험.fax, '0505-136-4943')
  // 임의의 다른 대상에는 번호를 주지 않는다(서버 화이트리스트)
  assert.equal(regstConsentDigits('KB손해보험'), '')
  assert.equal(regstConsentDigits('05051364943'), '')
})
function regstConsentDigits(t) {
  return registrationConsentFaxDigitsForTarget(t)
}

function makeFakeSupabase({ ops, customers = { registered_insurers: ['삼성화재'] } } = {}) {
  const record = ops ?? []
  const dataset = {
    maybe: { customers },
    single: { claim_fax_submissions: { id: 'sub-1' } }
  }
  function builder(table) {
    const api = {
      select(cols) {
        record.push({ op: 'select', table, cols })
        return api
      },
      insert(row) {
        record.push({ op: 'insert', table, row })
        return api
      },
      update(patch) {
        record.push({ op: 'update', table, patch })
        return api
      },
      eq(col, val) {
        record.push({ op: 'eq', table, col, val })
        return api
      },
      order() {
        return api
      },
      limit() {
        return api
      },
      maybeSingle: async () => ({ data: dataset.maybe[table] ?? null, error: null }),
      single: async () => ({ data: dataset.single[table] ?? null, error: null }),
      then(resolveP, rejectP) {
        return Promise.resolve({ data: null, error: null }).then(resolveP, rejectP)
      }
    }
    return api
  }
  return {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'user-1' }, access_token: 'token-1' } } })
    },
    storage: {
      from: (bucket) => ({
        upload: async (path, file, opts) => {
          record.push({ op: 'upload', bucket, path, contentType: opts?.contentType, size: file?.byteLength ?? file?.length ?? 0 })
          return { error: null }
        }
      })
    },
    from: builder
  }
}

test('live 팩스 발송 — send-claim-fax 에 전용 대상만 보내고 FAX 번호는 보내지 않는다', async () => {
  const ops = []
  const calls = []
  const sj = createSjClient({
    client: makeFakeSupabase({ ops }),
    dryRun: false,
    functionsUrl: 'https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1',
    anonKey: 'anon-key',
    fetchFn: async (url, init) => {
      calls.push({ url, init })
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, results: [{ insurer: REGISTRATION_CONSENT_KB_TARGET, ok: true }] })
      }
    }
  })
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49]) // %PDF-1
  const result = await sj.sendConsentFaxSolapi({
    pdfBytes,
    fileName: 'KB고객등록동의서_홍길동.pdf',
    customerId: 'cust-1',
    customerName: '홍길동',
    note: 'KB손해보험 고객등록 3쪽 동의서'
  })
  assert.equal(result.ok, true)
  assert.equal(result.skipped, undefined)
  assert.equal(result.submissionId, 'sub-1')
  assert.equal(result.fax, '0505-136-4943')
  assert.equal(result.target, REGISTRATION_CONSENT_KB_TARGET)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].url.endsWith('/functions/v1/send-claim-fax'))
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.submissionId, 'sub-1')
  assert.equal(body.targets.length, 1)
  assert.equal(body.targets[0].insurer, REGISTRATION_CONSENT_KB_TARGET)
  assert.equal(body.files.length, 1)
  assert.equal(body.files[0].mediaType, 'application/pdf')
  assert.deepEqual([...Buffer.from(body.files[0].data, 'base64')], [...pdfBytes])
  // 클라이언트는 목적지 FAX 번호를 보내지 않는다 (서버가 화이트리스트로 정한다)
  assert.equal(calls[0].init.body.includes('0505'), false)
  assert.equal(calls[0].init.body.includes('05051364943'), false)
  assert.equal(calls[0].init.headers.Authorization, 'Bearer token-1')
  assert.equal(calls[0].init.headers.apikey, 'anon-key')

  const upload = ops.find((o) => o.op === 'upload')
  assert.equal(upload.bucket, 'claim-fax')
  assert.equal(upload.contentType, 'application/pdf')
  const subInsert = ops.find((o) => o.op === 'insert' && o.table === 'claim_fax_submissions').row
  assert.equal(subInsert.consent, true)
  assert.equal(subInsert.staff_id, 'user-1')
  assert.equal(subInsert.documents[0].docType, '고객등록동의서')
  const tgtInsert = ops.find((o) => o.op === 'insert' && o.table === 'claim_fax_targets').row
  assert.equal(tgtInsert.insurer, REGISTRATION_CONSENT_KB_TARGET)
  assert.equal(tgtInsert.status, 'queued')
  assert.equal(tgtInsert.fax, '')
})

test('live 완료 처리 — KB 단독 요청은 고객 보험사 병합 + done, 다른 보험사가 섞이면 메모만', async () => {
  const ops = []
  const sj = createSjClient({
    client: makeFakeSupabase({ ops }),
    dryRun: false,
    functionsUrl: 'https://example.invalid/functions/v1',
    anonKey: 'anon-key',
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ success: true }) })
  })
  const reg = { id: 'reg-1', customerId: 'cust-1', customerName: '홍길동', insurers: ['KB손해보험'], status: 'requested', requestedAt: '' }
  const done = await sj.markRegistrationDone(reg, '[KB자동화] 완료')
  assert.equal(done.ok, true)
  assert.equal(done.rowDone, true)
  const custUpdate = ops.find((o) => o.op === 'update' && o.table === 'customers').patch
  assert.deepEqual(custUpdate.registered_insurers, ['삼성화재', 'KB손해보험'])
  const regUpdate = ops.find((o) => o.op === 'update' && o.table === 'customer_registrations').patch
  assert.equal(regUpdate.status, 'done')
  assert.equal(regUpdate.processed_by, 'user-1')
  assert.equal(regUpdate.note, '[KB자동화] 완료')

  // 다른 보험사가 같은 요청에 섞인 경우 — 상태를 done 으로 바꾸지 않고 메모만
  const ops2 = []
  const sj2 = createSjClient({
    client: makeFakeSupabase({ ops: ops2 }),
    dryRun: false,
    functionsUrl: 'https://example.invalid/functions/v1',
    anonKey: 'anon-key',
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ success: true }) })
  })
  const mixed = await sj2.markRegistrationDone(
    { ...reg, id: 'reg-2', insurers: ['KB손해보험', '삼성화재'] },
    '[KB자동화] 완료'
  )
  assert.equal(mixed.ok, true)
  assert.equal(mixed.rowDone, false)
  assert.deepEqual(mixed.otherInsurers, ['삼성화재'])
  assert.equal(ops2.some((o) => o.op === 'update' && o.table === 'customers'), false)
  const noteUpdate = ops2.find((o) => o.op === 'update' && o.table === 'customer_registrations').patch
  assert.equal(noteUpdate.status, undefined)
  assert.ok(noteUpdate.note.includes('삼성화재'))
})

// ═══════════════════════════════════════════════════════════════════
// 3) OTP 만료 · 신규 필터
// ═══════════════════════════════════════════════════════════════════

const OTP_BASE = Date.parse('2026-12-23T12:00:00.000Z')
function otpRow(id, code, createdOffsetSec, expiresOffsetSec) {
  return {
    id,
    code,
    created_at: new Date(OTP_BASE + createdOffsetSec * 1000).toISOString(),
    expires_at: new Date(OTP_BASE + expiresOffsetSec * 1000).toISOString()
  }
}

test('pickFreshOtp — sinceIso 이후 · expires_at > now 인 최신 1건만', () => {
  const sinceIso = new Date(OTP_BASE - 30_000).toISOString()
  const rows = [
    otpRow('old-before-since', '111111', -60, 1000), // since 이전 수신 → 제외
    otpRow('expired', '222222', -20, 0), // now 와 같은 만료 시각 = 이미 만료 → 제외
    otpRow('expired-past', '333333', -15, -1), // 만료 → 제외
    otpRow('live-older', '444444', -10, 200),
    otpRow('live-newest', '555555', -5, 175),
    otpRow('empty-code', '   ', -1, 175) // 빈 코드 → 제외
  ]
  const picked = pickFreshOtp(rows, { sinceIso, now: OTP_BASE })
  assert.equal(picked?.id, 'live-newest')
  assert.equal(picked?.code, '555555')
  // live-newest 가 만료되는 경계에서는 그 이전 수신분
  assert.equal(pickFreshOtp(rows, { sinceIso, now: OTP_BASE + 175_000 })?.id, 'live-older')
  // 전부 만료되면 null
  assert.equal(pickFreshOtp(rows, { sinceIso, now: OTP_BASE + 10_000_000 }), null)
  // since 이후 수신분이 없으면 null
  assert.equal(pickFreshOtp(rows, { sinceIso: new Date(OTP_BASE).toISOString(), now: OTP_BASE }), null)
  // 경계: created_at === sinceIso 는 포함
  const boundary = pickFreshOtp([otpRow('exact', '666666', 0, 100)], { sinceIso: new Date(OTP_BASE).toISOString(), now: OTP_BASE })
  assert.equal(boundary?.id, 'exact')
  // 잘못된 시각·빈 목록
  assert.equal(pickFreshOtp([], { sinceIso, now: OTP_BASE }), null)
  assert.equal(pickFreshOtp([{ ...otpRow('bad', '777777', -1, 100), expires_at: 'not-a-date' }], { sinceIso, now: OTP_BASE }), null)
  assert.equal(pickFreshOtp(rows, { sinceIso: 'not-a-date', now: OTP_BASE }), null)
})

test('waitForFreshOtp — 빈 응답 후 새 OTP 수신 시 반환, 코드는 로그에 남지 않는다', async () => {
  const sinceIso = new Date(OTP_BASE - 2000).toISOString()
  const responses = [
    [],
    [otpRow('fresh', '654321', 0, 180)]
  ]
  let call = 0
  const client = {
    from: (table) => {
      assert.equal(table, 'otp_codes')
      const api = {
        select() {
          return api
        },
        gte() {
          return api
        },
        gt() {
          return api
        },
        order() {
          return api
        },
        limit() {
          return api
        },
        then(resolveP, rejectP) {
          const rows = responses[Math.min(call, responses.length - 1)]
          call += 1
          return Promise.resolve({ data: rows, error: null }).then(resolveP, rejectP)
        }
      }
      return api
    },
    storage: { from: () => ({ upload: async () => ({}) }) }
  }
  const sinkLines = []
  const logger = createLogger({ sink: (l) => sinkLines.push(l) })
  const sleeps = []
  const sj = createSjClient({
    client,
    dryRun: true,
    functionsUrl: 'https://example.invalid/functions/v1',
    anonKey: 'anon',
    now: () => new Date(OTP_BASE),
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    otpPollMs: 1500,
    logger
  })
  const res = await sj.waitForFreshOtp({ sinceIso, timeoutMs: 60_000 })
  assert.equal(res?.code, '654321')
  assert.equal(res?.id, 'fresh')
  assert.equal(call, 2)
  assert.equal(sleeps.length, 1)
  assert.equal(sleeps[0], 1500)
  assert.equal(sinkLines.join('\n').includes('654321'), false)
  // 타임아웃 시 null
  const sjEmpty = createSjClient({
    client: { ...client, from: () => ({ select() { return this }, gte() { return this }, gt() { return this }, order() { return this }, limit() { return this }, then: (r) => Promise.resolve({ data: [], error: null }).then(r) }) },
    dryRun: true,
    functionsUrl: 'https://example.invalid/functions/v1',
    anonKey: 'anon',
    now: () => new Date(OTP_BASE),
    sleep: async () => undefined,
    otpPollMs: 200
  })
  assert.equal(await sjEmpty.waitForFreshOtp({ sinceIso, timeoutMs: 0 }), null)
})

// ═══════════════════════════════════════════════════════════════════
// 4) 13슬롯 동의서 PDF 채움
// ═══════════════════════════════════════════════════════════════════

const DUMMY_SIG_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

async function makeBlank3PagePdf() {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 3; i += 1) doc.addPage([595.28, 841.89])
  return new Uint8Array(await doc.save())
}

function contentStreamText(doc, pageIndex) {
  const page = doc.getPage(pageIndex)
  const contents = page.node.Contents()
  if (!contents) return ''
  const streams = []
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i += 1) streams.push(doc.context.lookup(contents.get(i)))
  } else {
    streams.push(contents)
  }
  let text = ''
  for (const s of streams) {
    if (!s) continue
    try {
      text += Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')
    } catch {
      /* 스트림을 못 읽으면 빈 내용으로 둠 */
    }
  }
  return text
}
function contentStreamLength(doc, pageIndex) {
  return contentStreamText(doc, pageIndex).length
}
function opCount(text, op) {
  return text.split(/\s+/).filter((t) => t === op).length
}

test('13슬롯 항목 — 앱 실측 좌표 그대로 · 1쪽 V체크3 · 2쪽 V체크4 · 3쪽 V체크2 · 작성일 3칸', () => {
  assert.equal(REGISTRATION_CONSENT_SLOTS.length, 13)
  const { items, dateValues } = buildStampItems(new Date(2026, 11, 23))
  assert.deepEqual(dateValues, { registrationYYYY: '26', registrationMM: '12', registrationDD: '23' })
  // 서명 1칸은 PNG 바이트로 따로 그리므로 items 12개 = V체크 9 + 작성일 3
  assert.equal(items.length, 12)
  const checks = items.filter((i) => i.kind === 'check')
  const texts = items.filter((i) => i.kind === 'text')
  assert.equal(checks.length, 9)
  assert.equal(texts.length, 3)
  assert.deepEqual(
    [0, 1, 2].map((p) => checks.filter((c) => c.page === p).length),
    [3, 4, 2]
  )
  // 앱 실측 좌표(REGISTRATION_CONSENT_SLOTS)와 완전히 동일
  items.forEach((it, i) => {
    const slot = REGISTRATION_CONSENT_SLOTS[i]
    assert.equal(it.page, slot.page)
    assert.equal(it.xf, slot.xf)
    assert.equal(it.yf, slot.yf)
  })
  assert.deepEqual(
    texts.map((t) => t.text),
    ['26', '12', '23']
  )
  assert.ok(texts.every((t) => t.page === 2))
  // 동의 체크를 끄면 V체크는 빠지고 작성일은 남는다
  const noConsent = buildStampItems(new Date(2026, 11, 23), { consentChecks: false })
  assert.equal(noConsent.items.length, 3)
  assert.equal(noConsent.items.every((i) => i.kind === 'text'), true)
})

test('stampConsentPdf — 빈 3쪽 PDF 에 V체크9·작성일3·서명1 을 실제로 그리고 3쪽 PDF 로 돌려준다', async () => {
  const blank = await makeBlank3PagePdf()
  const blankDoc = await PDFDocument.load(blank)
  assert.equal(contentStreamLength(blankDoc, 0), 0)
  assert.equal(contentStreamLength(blankDoc, 2), 0)

  const res = await stampConsentPdf(blank, {
    date: new Date(2026, 11, 23),
    signaturePng: new Uint8Array(DUMMY_SIG_PNG),
    fontPath: FONT_PATH
  })
  assert.equal(res.pageCount, 3)
  assert.equal(res.signatureIncluded, true)
  assert.equal(res.warning, undefined)
  assert.deepEqual(res.counts, { total: 13, check: 9, text: 3, signature: 1 })
  assert.deepEqual(res.dateValues, { registrationYYYY: '26', registrationMM: '12', registrationDD: '23' })
  assert.ok(res.bytes.length > blank.length)

  const outDoc = await PDFDocument.load(res.bytes)
  assert.equal(outDoc.getPageCount(), 3)
  // 원본 페이지 크기는 그대로
  for (let p = 0; p < 3; p += 1) {
    const { width, height } = outDoc.getPage(p).getSize()
    assert.ok(Math.abs(width - 595.28) < 0.5)
    assert.ok(Math.abs(height - 841.89) < 0.5)
  }
  // 각 쪽에 실제로 그린 내용이 content stream 에 들어갔다
  // (V체크 1곳 = 선 2개 → 선 긋기 op 'l' 2개)
  const p0 = contentStreamText(outDoc, 0)
  const p1 = contentStreamText(outDoc, 1)
  const p2 = contentStreamText(outDoc, 2)
  assert.equal(opCount(p0, 'l'), 6, '1쪽 V체크 3곳 = 선 6개')
  assert.equal(opCount(p1, 'l'), 8, '2쪽 V체크 4곳 = 선 8개')
  assert.equal(opCount(p2, 'l'), 4, '3쪽 V체크 2곳 = 선 4개')
  assert.equal(opCount(p2, 'Tj'), 3, '3쪽 작성일 3칸(26·12·23) 텍스트')
  assert.equal(opCount(p2, 'Do'), 1, '3쪽 서명 이미지 1개')
  assert.equal(opCount(p0, 'Do') + opCount(p1, 'Do'), 0, '서명 이미지는 3쪽에만')
})

test('stampConsentPdf — 서명 파일이 없으면 서명 칸을 비우고 경고, 12개 항목만 채운다', async () => {
  const blank = await makeBlank3PagePdf()
  const res = await stampConsentPdf(blank, { date: new Date(2026, 11, 23), fontPath: FONT_PATH })
  assert.equal(res.signatureIncluded, false)
  assert.deepEqual(res.counts, { total: 12, check: 9, text: 3, signature: 0 })
  assert.match(res.warning ?? '', /서명/)
  const outDoc = await PDFDocument.load(res.bytes)
  assert.equal(outDoc.getPageCount(), 3)
  assert.ok(contentStreamLength(outDoc, 2) > 0)
})

test('stampConsentPdf — 빈 PDF 입력은 거부', async () => {
  await assert.rejects(() => stampConsentPdf(new Uint8Array(), { fontPath: FONT_PATH }), /비어 있습니다/)
})

// ═══════════════════════════════════════════════════════════════════
// 5) 민감값 로그 마스킹
// ═══════════════════════════════════════════════════════════════════

test('maskSensitive — 주민번호 뒷자리 · 비밀번호 · OTP · 서명 이미지를 평문으로 남기지 않는다', () => {
  const otp = '482913'
  const pw = 'kb!Passw0rd'
  const secrets = new Map([
    [otp, '[OTP]'],
    [pw, '[비밀번호]']
  ])
  const text = `로그인 시도: id=user1 password=${pw} · OTP: ${otp} · 주민 900101-1234567 · 주민(붙임) 9001011234567 · 서명 data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB`
  const masked = maskSensitive(text, secrets)
  assert.equal(masked.includes('1234567'), false)
  assert.equal(masked.includes('9001011234567'), false)
  assert.equal(masked.includes('900101-1234567'), false)
  assert.equal(masked.includes(otp), false)
  assert.equal(masked.includes(pw), false)
  assert.equal(masked.includes('iVBORw0KGgo'), false)
  assert.ok(masked.includes('[주민번호]'))
  assert.ok(masked.includes('[OTP]'))
  assert.ok(masked.includes('[비밀번호]'))
  assert.ok(masked.includes('[서명 이미지]'))
  // 라벨에 OTP 숫자가 직접 붙은 경우도 마스킹
  assert.equal(maskSensitive('인증번호 135790 입력', new Map()), '인증번호 [OTP] 입력')
  assert.equal(maskSensitive('password: hunter22', new Map()), 'password: [비밀번호]')
  assert.equal(maskSensitive(''), '')
})

test('createLogger — 등록한 비밀값(OTP·비밀번호·주민번호)과 서명은 로그 줄 어디에도 평문으로 안 나간다', () => {
  const captured = []
  const logger = createLogger({ sink: (line) => captured.push(line), now: () => new Date('2026-12-23T12:00:00.000Z') })
  const otp = '739142'
  const pw = 'MySecret!23'
  logger.secret(otp, '[OTP]')
  logger.secret(pw, '[비밀번호]')
  logger.secret('900101-1234567', '[주민번호]')
  logger.secret('9001011234567', '[주민번호]')
  logger.secret('1234567', '[주민번호]') // 워커가 주민번호 뒷자리도 따로 등록한다
  logger.info(`KB 로그인 비밀번호 ${pw} 입력 · OTP ${otp} 수신 · 주민번호 900101-1234567 · 서명 data:image/png;base64,QUJDREVGRw==`)
  logger.warn(`재시도: password=${pw}`)
  logger.error('OTP: 111222 만료')

  const all = captured.join('\n') + '\n' + logger.lines.join('\n')
  assert.equal(all.includes(pw), false)
  assert.equal(all.includes(otp), false)
  assert.equal(all.includes('1234567'), false)
  assert.equal(all.includes('QUJDREVGRw'), false)
  assert.equal(all.includes('111222'), false)
  assert.ok(all.includes('[OTP]'))
  assert.ok(all.includes('[비밀번호]'))
  assert.ok(all.includes('[주민번호]'))
  assert.ok(all.includes('[서명 이미지]'))

  // 실제 고객 값 분해 결과(주민번호 앞/뒤)도 그대로 로그에 찍지 않는다
  const values = buildCustomerValues({
    name: '홍길동',
    rrn: '900101-1234567',
    phone: '010-9945-8675',
    address: '(62457) 광주광역시 광산구 소촌동 123',
    email: 'hong@example.com'
  })
  assert.equal(values.rrnFront, '900101')
  assert.equal(values.rrnBack, '1234567')
  assert.equal(values.phone1, '010')
  assert.equal(values.phone3, '8675')
  assert.equal(values.zip, '62457')
  assert.equal(values.emailId, 'hong')
  assert.equal(values.emailDomain, 'example.com')
  logger.info(`채움 필드: rrnBack=${values.rrnBack}`)
  assert.equal(logger.lines.join('\n').includes('1234567'), false)
})

test('고객 값 분해 — splitRrn/splitPhone/splitZipFromAddress 경계', () => {
  assert.deepEqual(splitRrn('9001011234567'), { front: '900101', back: '1234567' })
  assert.deepEqual(splitRrn('900101-1234567'), { front: '900101', back: '1234567' })
  assert.equal(splitRrn('900101-*******'), null)
  assert.equal(splitRrn(''), null)
  assert.deepEqual(splitPhone('010-9945-8675').parts, ['010', '9945', '8675'])
  assert.deepEqual(splitPhone('02-1234-5678').parts, ['02', '1234', '5678'])
  assert.equal(splitPhone('12345'), null)
  assert.deepEqual(splitZipFromAddress('(62457) 광주광역시 광산구'), { zip: '62457', address: '광주광역시 광산구' })
  assert.deepEqual(splitZipFromAddress('광주광역시'), { zip: '', address: '광주광역시' })
})

// ═══════════════════════════════════════════════════════════════════
// 6) kb-flow.json 로딩·검증
// ═══════════════════════════════════════════════════════════════════

test('kb-flow.json 이 없으면 npm run record 안내와 함께 실패한다', () => {
  assert.throws(
    () => loadKbFlow(join(bundleDir, 'no-such-kb-flow.json')),
    (err) => err.name === 'KbFlowMissingError' && err.message.includes('npm run record') && err.message.includes(KB_FLOW_MISSING_GUIDANCE)
  )
})

test('kb-flow.example.json 은 유효하고, 셀렉터가 빠지면 검증에 걸린다', async () => {
  const raw = JSON.parse(await readFile(resolve(root, 'workers/kb-automation/kb-flow.example.json'), 'utf8'))
  const check = validateKbFlow(raw)
  assert.equal(check.ok, true, JSON.stringify(check.errors))
  const parsed = parseKbFlow(raw)
  assert.equal(parsed.version, 1)
  assert.ok(Array.isArray(parsed.login.id))

  const broken = JSON.parse(JSON.stringify(raw))
  delete broken.login.id
  const bad = validateKbFlow(broken)
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((e) => e.includes('login.id')))
  assert.throws(() => parseKbFlow(broken), (err) => err.name === 'KbFlowInvalidError')

  const noName = JSON.parse(JSON.stringify(raw))
  delete noName.fillCustomer.fields.name
  const bad2 = validateKbFlow(noName)
  assert.equal(bad2.ok, false)
  assert.ok(bad2.errors.some((e) => e.includes('fillCustomer.fields.name')))
})

test('kb-flow.json — 주민번호 조회 화면(성명 칸 없음)·생년월일·클릭 순서 목록을 허용한다', () => {
  const flow = {
    version: 1,
    dryRunOnly: true,
    login: { id: '#id', password: '#pw', birth: '#birth', submit: '#go' },
    otp: { beforeClicks: ['#phoneAuth'], input: '#otp', submit: '#ok' },
    openCustomerRegister: { click: '#menu' },
    fillCustomer: { beforeClicks: ['#path', 'text=소개'], fields: { rrnFull: '#rrn' } },
    downloadConsentPdf: { beforeRegister: true, manualSave: true, beforeClicks: ['#consent'], fields: { rrnFull: '#rrn' }, click: '#print' },
    submit: { click: '#save' }
  }
  assert.deepEqual(validateKbFlow(flow), { ok: true, errors: [] })
  assert.equal(validateKbFlow({ ...flow, fillCustomer: { fields: { phone: '#p' } } }).ok, false)
  assert.equal(validateKbFlow({ ...flow, otp: { ...flow.otp, beforeClicks: '#phoneAuth' } }).ok, false)
  assert.equal(validateKbFlow({ ...flow, dryRunOnly: 'true' }).ok, false)
})

test('dryRunOnly — 시험 실행 전용 흐름은 DRY_RUN=false 로 실행할 수 없다', () => {
  assert.equal(isLiveRunBlocked({ dryRunOnly: true }, false), true)
  assert.equal(isLiveRunBlocked({ dryRunOnly: true }, true), false)
  assert.equal(isLiveRunBlocked({}, false), false)
})

test('SJ-OS 로그인 — 휴대폰 번호를 앱과 같은 +8210 형식으로 보내고 이메일보다 우선한다', () => {
  for (const staffPhone of ['01000000000', '010-0000-0000', '+821000000000']) {
    assert.deepEqual(buildStaffCredentials({ staffPhone, staffEmail: 'a@example.com', staffPassword: 'pw' }), {
      phone: '+821000000000',
      password: 'pw'
    })
  }
  assert.deepEqual(buildStaffCredentials({ staffEmail: 'a@example.com', staffPassword: 'pw' }), { email: 'a@example.com', password: 'pw' })
  assert.throws(() => buildStaffCredentials({ staffPhone: '123', staffPassword: 'pw' }), /SJ_STAFF_PHONE/)
  assert.throws(() => buildStaffCredentials({ staffPhone: '01000000000', staffPassword: '' }), /SJ_STAFF_PASSWORD/)
})

test('SJ-OS 로그인 실패 안내 — 번호 미등록과 암호 불일치를 구분하고, 마스킹에 깨지거나 값을 노출하지 않는다', () => {
  assert.match(explainStaffLoginFailure('not-registered', 'x'), /등록되어 있지 않습니다/)
  assert.match(explainStaffLoginFailure('inactive', 'x'), /비활성/)
  assert.match(explainStaffLoginFailure('needs-setup', 'x'), /먼저 만들어/)
  const ok = explainStaffLoginFailure('attempt', 'abcd1234')
  assert.match(ok, /번호는 SJ-OS 에 등록되어 있습니다/)
  assert.doesNotMatch(ok, /규칙|공백/)
  const odd = explainStaffLoginFailure('attempt', '9999 #1')
  assert.match(odd, /규칙/)
  assert.match(odd, /공백이나 #/)
  assert.ok(!odd.includes('9999'))
  for (const gate of ['not-registered', 'inactive', 'needs-setup', 'attempt', null]) {
    const text = explainStaffLoginFailure(gate, 'abc')
    assert.equal(maskSensitive(text), text)
  }
})

test('stampConsentPdf — 보안(암호화) PDF 는 채웠다고 하지 않고 안내와 함께 멈춘다', async () => {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 3; i += 1) doc.addPage([595, 842])
  doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 })
  const bytes = await doc.save({ useObjectStreams: false })
  await assert.rejects(() => stampConsentPdf(bytes, { fontPath: FONT_PATH }), /보안이 걸린 PDF.*Microsoft Print to PDF/)
})

// ═══════════════════════════════════════════════════════════════════
// 고객 서명 — 휴대폰에서 받은 그 고객의 동의·서명만 쓴다
// ═══════════════════════════════════════════════════════════════════

const SIGN_ROW = {
  registration_id: 'reg-1',
  signer_name: '홍길동',
  agreed_items: [1, 4, 9],
  signature_png: 'data:image/png;base64,iVBORw0KGgo=',
  signed_at: '2026-12-23T05:00:00Z'
}
/** 테이블별로 정해 둔 응답을 돌려주는 가짜 클라이언트 */
const tableClient = (results) => {
  const calls = []
  const from = (table) => {
    const q = new Proxy({}, {
      get: (_t, k) => (k === 'then' ? (r) => Promise.resolve(results[table]).then(r) : (...a) => (calls.push([table, k, ...a]), q))
    })
    return q
  }
  return { calls, client: { from } }
}
const signSj = (client, dryRun = false) =>
  mod.createSjClient({ client, dryRun, functionsUrl: 'https://example.invalid/functions/v1', anonKey: 'anon', now: () => new Date('2026-12-24T01:00:00Z') })
const lookupWith = (row, state = [{ consent_faxed_at: null }], name = '홍길동') =>
  signSj(tableClient({ customer_registrations: { data: state, error: null }, registration_pre_consents: { data: row ? [row] : [], error: null } }).client)
    .fetchPreConsent({ id: 'reg-1', customerName: name })

test('fetchPreConsent — 서명 있음·없음·팩스 접수됨·이름 바뀜·조회 실패를 구분한다', async () => {
  const ok = await lookupWith(SIGN_ROW)
  assert.equal(ok.status, 'ok')
  assert.deepEqual(ok.consent.agreedItems, [1, 4, 9])
  assert.equal((await lookupWith(null)).status, 'none')
  assert.equal((await lookupWith(SIGN_ROW, [{ consent_faxed_at: '2026-12-24T00:00:00Z' }])).status, 'faxed')
  assert.equal((await lookupWith(SIGN_ROW, undefined, '김철수')).status, 'invalid')
  const down = tableClient({ customer_registrations: { data: null, error: { message: 'x' } } })
  assert.equal((await signSj(down.client).fetchPreConsent({ id: 'reg-1', customerName: '홍길동' })).status, 'invalid')
})

test('서명이 준비된 요청만 진행하고, 나머지는 이유와 함께 보류한다', () => {
  assert.equal(mod.consentHoldReason({ status: 'ok', consent: {} }), null)
  assert.match(mod.consentHoldReason({ status: 'none' }), /서명 대기/)
  assert.match(mod.consentHoldReason({ status: 'faxed' }), /승인/)
  assert.match(mod.consentHoldReason({ status: 'invalid', reason: '조회 실패.' }), /보류/)
})

test('markConsentFaxed — DRY_RUN 은 건드리지 않고, 그 요청에만 시각을 남기며, 0건은 실패로 본다', async () => {
  assert.equal((await signSj(explodingClient(), true).markConsentFaxed('reg-1')).skipped, true)
  const hit = tableClient({ customer_registrations: { data: [{ id: 'reg-1' }], error: null } })
  assert.equal((await signSj(hit.client).markConsentFaxed('reg-1')).ok, true)
  assert.deepEqual(hit.calls.find((c) => c[1] === 'update')[2], { consent_faxed_at: '2026-12-24T01:00:00.000Z' })
  assert.ok(hit.calls.some((c) => c[1] === 'eq' && c[2] === 'id' && c[3] === 'reg-1'))
  for (const r of [{ data: [], error: null }, { data: null, error: { message: 'x' } }]) {
    assert.equal((await signSj(tableClient({ customer_registrations: r }).client).markConsentFaxed('reg-1')).ok, false)
  }
})

test('stampConsentPdf — 고객이 동의한 항목만 V체크하고 나머지는 비운다', async () => {
  const res = await stampConsentPdf(await makeBlank3PagePdf(), {
    date: new Date(2026, 11, 23),
    agreedItems: [1, 4, 9],
    signerName: '홍길동',
    signaturePng: new Uint8Array(DUMMY_SIG_PNG),
    fontPath: FONT_PATH
  })
  assert.deepEqual(res.counts, { total: 7, check: 3, text: 3, signature: 1 })
  const doc = await PDFDocument.load(res.bytes)
  assert.deepEqual([0, 1, 2].map((p) => opCount(contentStreamText(doc, p), 'l')), [2, 2, 2])
})

test('typeAndVerify — 칸을 누르고 키로 입력하며, 덜 들어가면 다시 넣는다', async () => {
  const field = (show) => {
    const calls = []
    let typed = 0
    return {
      calls,
      click: async () => calls.push('click'),
      fill: async (v) => calls.push(`fill:${v}`),
      pressSequentially: async () => ((typed += 1), calls.push('type')),
      press: async (k) => calls.push(k),
      inputValue: async () => show(typed)
    }
  }
  const ok = field(() => '800101-1234567')
  assert.equal(await mod.typeAndVerify(ok, '8001011234567', 0), true)
  assert.deepEqual(ok.calls, ['click', 'fill:', 'type', 'Tab'])
  assert.equal(await mod.typeAndVerify(field(() => '800101-1******'), '8001011234567', 0), true)
  const second = field((n) => (n < 2 ? '800' : '8001011234567'))
  assert.equal(await mod.typeAndVerify(second, '8001011234567', 0), true)
  assert.equal(second.calls.filter((c) => c === 'type').length, 2)
  assert.equal(await mod.typeAndVerify(field(() => ''), '8001011234567', 0), false)
})
