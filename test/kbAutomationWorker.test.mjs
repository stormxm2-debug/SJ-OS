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
 *  6) 겹침 방지 — 워커를 두 대에서 켜도 나중에 켠 한 대만 일한다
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
      export * from './workers/kb-automation/src/insurerConfig.ts'
      export * from './workers/kb-automation/src/faxGate.ts'
      export * from './workers/kb-automation/src/enfaxSender.ts'
      export * from './workers/kb-automation/src/workerLease.ts'
      export * from './workers/kb-automation/src/kbRunner.ts'
      export { parseCliArgs, processRegistration } from './workers/kb-automation/src/index.ts'
      export * from './src/shared/insurance/registrationInsurerRegistry.ts'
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
      // 엔팩스 발송기(Playwright)는 단위 테스트에서 브라우저를 띄우지 않는다 — 모듈 로드만 stub.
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
  parseFaxMode,
  describeConfig,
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
  registrationConsentFaxDigitsForTarget,
  loadInsurerConfigs,
  parseInsurersConfig,
  legacyKbInsurerConfig,
  enabledInsurers,
  sendConsentFaxIfEnabled,
  sendEnfaxFax,
  clipEnfaxTitle,
  ENFAX_ORIGIN,
  isEnfaxCompleteMessage,
  isEnfaxFailureMessage,
  isSecurityLoginPrompt,
  isEnfaxLoginUrl,
  isEnfaxSendUrl,
  createWorkerLease,
  parseWorkerSlot,
  parseWorkerName,
  WORKER_SLOT_KEY,
  WORKER_SLOT_PREFIX,
  workerSlotKey,
  mapKbRegistrationRow,
  registrationInsurerDef,
  registrationInsurerFromTarget,
  registrationInsurerBySlug,
  registrationTargetForInsurer,
  REGISTRATION_INSURER_DEFS,
  isPendingRegistrationFor,
  filterPendingRegistrationsFor,
  // 팩스 승인 후 고객등록(registerOnly) · 제출 전 사람 확인
  parseCliArgs,
  processRegistration,
  runRegistrationSession,
  waitForEnterConfirmation,
  REGISTER_CONFIRM_PROMPT,
  isRegisterOnlyRun,
  registrationStepsFor,
  registrationModeForLookup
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
    let op = null
    let sawSelectAfterWrite = false
    const api = {
      select(cols) {
        record.push({ op: 'select', table, cols })
        if (op === 'update' || op === 'insert') sawSelectAfterWrite = true
        return api
      },
      insert(row) {
        op = 'insert'
        record.push({ op: 'insert', table, row })
        return api
      },
      update(patch) {
        op = 'update'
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
        // `.update(...).select('id')` — 바뀐 행 1건을 돌려준다(0행이면 권한 없음으로 보는 검사용)
        const data = sawSelectAfterWrite ? [{ id: 'row-1' }] : null
        return Promise.resolve({ data, error: null }).then(resolveP, rejectP)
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

test('pickFreshOtp — insurer 필터: 해당 보험사 OTP만 · 별칭 흡수 · KB라이프 제외 · 폴백 없음', () => {
  const sinceIso = new Date(OTP_BASE - 30_000).toISOString()
  const withInsurer = (id, code, insurer, createdOffsetSec, sender = '문자') => ({
    ...otpRow(id, code, createdOffsetSec, 200),
    insurer,
    sender
  })
  const mixed = [
    withInsurer('db-newest', '285632', 'DB손해보험', -2), // 더 최근이지만 다른 보험사 → 제외
    withInsurer('kb-newest', '111222', 'KB손해보험', -10),
    withInsurer('kb-older', '333444', 'KB손보', -60),
    withInsurer('kb-life', '555666', 'KB라이프', -1), // KB 생명 계열 → 제외
    withInsurer('kb-null', '777888', null, -3) // 보험사 미상 → 제외
  ]
  assert.equal(pickFreshOtp(mixed, { sinceIso, now: OTP_BASE, insurer: 'KB손해보험' })?.id, 'kb-newest')
  assert.equal(pickFreshOtp(mixed, { sinceIso, now: OTP_BASE, insurer: 'KB' })?.id, 'kb-newest')
  assert.equal(pickFreshOtp(mixed, { sinceIso, now: OTP_BASE, insurer: 'kb손해' })?.id, 'kb-newest')
  assert.equal(pickFreshOtp(mixed, { sinceIso, now: OTP_BASE, insurer: 'DB손해보험' })?.id, 'db-newest')
  // 해당 보험사 OTP가 없으면 다른 보험사 번호로 폴백하지 않고 null
  assert.equal(pickFreshOtp(mixed, { sinceIso, now: OTP_BASE, insurer: '삼성화재' }), null)
  assert.equal(pickFreshOtp([withInsurer('only-db', '285632', 'DB손해보험', -2)], { sinceIso, now: OTP_BASE, insurer: 'KB손해보험' }), null)
  // insurer 를 생략하면 기존처럼 보험사 무관 최신 1건(하위 호환)
  assert.equal(pickFreshOtp(mixed, { sinceIso, now: OTP_BASE })?.id, 'kb-life')
  // insurer 가 null 이어도 sender 에 보험사명이 있으면 매칭
  const senderOnly = [{ ...otpRow('s1', '999000', -1, 200), insurer: null, sender: 'KB손해보험' }]
  assert.equal(pickFreshOtp(senderOnly, { sinceIso, now: OTP_BASE, insurer: 'KB손해보험' })?.id, 's1')
  assert.equal(pickFreshOtp(senderOnly, { sinceIso, now: OTP_BASE, insurer: 'DB손해보험' }), null)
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
        eq() {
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
    staffId: 'staff-a',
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
    client: { ...client, from: () => ({ select() { return this }, eq() { return this }, gte() { return this }, gt() { return this }, order() { return this }, limit() { return this }, then: (r) => Promise.resolve({ data: [], error: null }).then(r) }) },
    dryRun: true,
    staffId: 'staff-a',
    functionsUrl: 'https://example.invalid/functions/v1',
    anonKey: 'anon',
    now: () => new Date(OTP_BASE),
    sleep: async () => undefined,
    otpPollMs: 200
  })
  assert.equal(await sjEmpty.waitForFreshOtp({ sinceIso, timeoutMs: 0 }), null)
})

test('waitForFreshOtp — insurer 를 주면 그 보험사 OTP만 반환(다른 보험사 번호로 폴백하지 않음)', async () => {
  const sinceIso = new Date(OTP_BASE - 60_000).toISOString()
  const rows = [
    { ...otpRow('db-newest', '285632', 0, 180), insurer: 'DB손해보험', sender: '문자' },
    { ...otpRow('kb', '111222', -5, 180), insurer: 'KB손해보험', sender: '문자' },
    { ...otpRow('kb-life', '555666', -1, 180), insurer: 'KB라이프', sender: '문자' }
  ]
  const client = {
    from: (table) => {
      assert.equal(table, 'otp_codes')
      const api = {
        select(sql) {
          // insurer 필터에 필요한 컬럼(insurer·sender)을 실제로 select 하는지 확인
          assert.ok(String(sql).includes('insurer') && String(sql).includes('sender'))
          return api
        },
        eq() {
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
          return Promise.resolve({ data: rows, error: null }).then(resolveP, rejectP)
        }
      }
      return api
    },
    storage: { from: () => ({ upload: async () => ({}) }) }
  }
  const make = () =>
    createSjClient({
      client,
      dryRun: true,
      staffId: 'staff-a',
      functionsUrl: 'https://example.invalid/functions/v1',
      anonKey: 'anon',
      now: () => new Date(OTP_BASE),
      sleep: async () => undefined,
      otpPollMs: 200
    })
  const kb = await make().waitForFreshOtp({ sinceIso, timeoutMs: 0, insurer: 'KB손해보험' })
  assert.equal(kb?.id, 'kb')
  assert.equal(kb?.code, '111222')
  const db = await make().waitForFreshOtp({ sinceIso, timeoutMs: 0, insurer: 'DB손해보험' })
  assert.equal(db?.id, 'db-newest')
  // 해당 보험사 OTP가 없으면 null (다른 보험사 최신 번호를 집어오지 않는다)
  assert.equal(await make().waitForFreshOtp({ sinceIso, timeoutMs: 0, insurer: '삼성화재' }), null)
  // insurer 생략 시 기존처럼 최신 1건(하위 호환)
  assert.equal((await make().waitForFreshOtp({ sinceIso, timeoutMs: 0 }))?.id, 'db-newest')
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

test('주민번호만 적힌 예전 KB 설정 파일이면 이름·휴대폰 칸을 채우고, 적어 둔 칸과 다른 화면은 그대로 둔다', async () => {
  const raw = JSON.parse(await readFile(resolve(root, 'workers/kb-automation/kb-flow.example.json'), 'utf8'))
  const rrnFull = '[id*="POPUP_CU01_0005P"][id$="_iptCustIdno"]'
  const fieldsOf = (fields) => parseKbFlow({ ...raw, fillCustomer: { ...raw.fillCustomer, fields } }).fillCustomer.fields

  const old = fieldsOf({ rrnFull })
  assert.deepEqual(Object.keys(old), ['rrnFull', 'name', 'phone2', 'phone3'])
  assert.match(old.name, /_iptCustNm"\]$/)
  assert.match(old.phone2, /_iptHndphExchNo"\]$/)
  assert.match(old.phone3, /_iptHndphSeq"\]$/)

  assert.deepEqual(fieldsOf({ name: '#n', phone: '#p', rrnFull }), { rrnFull, name: '#n', phone: '#p' })
  assert.deepEqual(fieldsOf({ rrnFull: '#other' }), { rrnFull: '#other' })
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
  signed_at: '2026-12-24T00:00:00Z'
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

test('fetchPreConsent — 만 14세 미만은 부모 서명이 있어야 하고, 부모 서명만 있는 기록은 어른에게 쓰지 않는다', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  const guardian = { guardian_name: '김부모', guardian_relation: '모', guardian_signature_png: PNG }
  const look = (row, rrn) =>
    signSj(tableClient({ customer_registrations: { data: [{ consent_faxed_at: null }], error: null }, registration_pre_consents: { data: [{ ...SIGN_ROW, ...row }], error: null } }).client)
      .fetchPreConsent({ id: 'reg-1', customerName: '홍길동', customer: { rrn } })
  const child = `${String(new Date().getFullYear() - 5).slice(2)}0101-3000000`
  const none = await look({}, child)
  assert.equal(none.status, 'invalid')
  assert.match(none.reason, /부모 서명/)
  const ok = await look({ ...guardian, signature_png: null }, child)
  assert.equal(ok.status, 'ok')
  assert.deepEqual(ok.consent.guardian, { name: '김부모', relation: '모', signatureDataUrl: PNG })
  assert.equal(ok.consent.signatureDataUrl, '')
  assert.equal((await look({ ...guardian, signature_png: null }, '900101-1000000')).status, 'invalid')
  assert.equal((await look({}, '900101-1000000')).status, 'ok')
  assert.equal((await look({ ...guardian, guardian_relation: '삼촌' }, child)).status, 'invalid')
})

test('fetchPreConsent — 일괄 서명 [1..12]는 KB·롯데 어느 보험사 워커든 그대로 쓴다(그 보험사에 없는 번호는 채울 때 무시)', async () => {
  const row12 = { ...SIGN_ROW, agreed_items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }
  const client = () =>
    tableClient({ customer_registrations: { data: [{ consent_faxed_at: null }], error: null }, registration_pre_consents: { data: [row12], error: null } }).client
  for (const key of ['롯데손해', 'KB손해', '하나손해', undefined]) {
    const r = await signSj(client()).fetchPreConsent({ id: 'reg-1', customerName: '홍길동' }, key)
    assert.equal(r.status, 'ok', `보험사 ${String(key)}`)
    assert.deepEqual(r.consent.agreedItems, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  }
  // 1~12 밖의 번호·빈 동의는 여전히 쓸 수 없다
  const bad = tableClient({ customer_registrations: { data: [{ consent_faxed_at: null }], error: null }, registration_pre_consents: { data: [{ ...SIGN_ROW, agreed_items: [1, 13] }], error: null } }).client
  assert.equal((await signSj(bad).fetchPreConsent({ id: 'reg-1', customerName: '홍길동' }, 'KB손해')).status, 'invalid')
})

test('오늘(한국시간) 받은 서명만 쓴다 — 지난 서명은 동의서 발급일과 어긋나 다시 받는다', async () => {
  // 지금 = 한국시간 12/24 10:00
  assert.equal((await lookupWith({ ...SIGN_ROW, signed_at: '2026-12-23T15:00:00Z' })).status, 'ok', '한국시간 24일 0시')
  const old = await lookupWith({ ...SIGN_ROW, signed_at: '2026-12-23T14:59:59Z' })
  assert.deepEqual(old, { status: 'old', signedOn: '12/23' })
  assert.match(mod.consentHoldReason(old), /서명한 날\(12\/23\).*다시 서명.*\[서명 지우고 다시 받기\]/)
  assert.equal((await lookupWith({ ...SIGN_ROW, signed_at: '2025-12-24T00:00:00Z' })).status, 'old', '작년 같은 날')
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

// ═══════════════════════════════════════════════════════════════════
// 7) 멀티 보험사 확장 — 레지스트리 · 설정 · 필터 · autoFax 가드 · 슬롯
// ═══════════════════════════════════════════════════════════════════

test('보험사 레지스트리 — INSURER_CATALOG 기반 key·slug·name·category·target (팩스번호 없음)', () => {
  assert.ok(REGISTRATION_INSURER_DEFS.length >= 42)
  assert.deepEqual(registrationInsurerDef('KB손해보험'), {
    key: 'kb손해',
    slug: 'kb',
    name: 'KB손해보험',
    category: '손해보험',
    target: 'KB손해보험 고객등록동의서'
  })
  assert.equal(registrationInsurerDef('KB손보').key, 'kb손해')
  assert.equal(registrationInsurerDef('KB라이프').key, 'kb라이프')
  assert.notEqual(registrationInsurerDef('KB라이프').key, 'kb손해')
  assert.deepEqual(registrationInsurerDef('삼성화재해상보험(주)'), {
    key: '삼성손해',
    slug: 'samsung',
    name: '삼성화재',
    category: '손해보험',
    target: '삼성화재 고객등록동의서'
  })
  assert.equal(registrationInsurerDef('삼성생명').key, '삼성생명')
  assert.notEqual(registrationInsurerDef('삼성생명').slug, 'samsung')
  assert.equal(registrationInsurerBySlug('samsung').key, '삼성손해')
  assert.equal(registrationTargetForInsurer('삼성화재'), '삼성화재 고객등록동의서')
  assert.equal(registrationTargetForInsurer('KB손보'), REGISTRATION_CONSENT_KB_TARGET)
  assert.equal(registrationTargetForInsurer('카탈로그에없는보험'), '')
  assert.equal(registrationInsurerFromTarget('삼성화재 고객등록동의서')?.key, '삼성손해')
  assert.equal(registrationInsurerFromTarget(REGISTRATION_CONSENT_KB_TARGET)?.key, 'kb손해')
  // 별칭·임의 변형은 화이트리스트 대상이 아니다
  assert.equal(registrationInsurerFromTarget('KB손보 고객등록동의서'), undefined)
  assert.equal(registrationInsurerFromTarget('KB손해보험'), undefined)

  const slugs = new Set()
  const keys = new Set()
  for (const d of REGISTRATION_INSURER_DEFS) {
    assert.equal(d.target, `${d.name} 고객등록동의서`)
    assert.match(d.slug, /^[a-z0-9]+$/, d.slug)
    assert.equal(slugs.has(d.slug), false, `슬러그 중복: ${d.slug}`)
    assert.equal(keys.has(d.key), false, `키 중복: ${d.key}`)
    slugs.add(d.slug)
    keys.add(d.key)
    // 레지스트리에는 팩스번호 같은 운영 데이터가 없다
    assert.equal(/\d{4}-\d{3}-\d{4}/.test(JSON.stringify(d)), false)
  }
})

test('멀티 보험사 대기 필터 — 보험사 키별 정확 매칭(삼성화재 vs 삼성생명, KB라이프 제외)', () => {
  const rows = [
    { id: 's1', status: 'requested', insurers: ['삼성화재'] },
    { id: 's2', status: 'requested', insurers: ['삼성화재해상보험(주)', 'KB손해보험'] },
    { id: 's3', status: 'requested', insurers: ['삼성생명'] },
    { id: 's4', status: 'requested', insurers: ['현대해상'] },
    { id: 's5', status: 'done', insurers: ['삼성화재'] },
    { id: 's6', status: 'requested', insurers: ['KB손해보험'] },
    { id: 's7', status: 'requested', insurers: ['기타'] },
    { id: 's8', status: 'requested', insurers: [] }
  ]
  assert.deepEqual(filterPendingRegistrationsFor(rows, '삼성손해').map((r) => r.id), ['s1', 's2'])
  assert.deepEqual(filterPendingRegistrationsFor(rows, '삼성생명').map((r) => r.id), ['s3'])
  assert.deepEqual(filterPendingRegistrationsFor(rows, 'kb손해').map((r) => r.id), ['s2', 's6'])
  assert.deepEqual(filterPendingRegistrationsFor(rows, 'kb라이프'), [])
  assert.equal(isPendingRegistrationFor(rows[0], '삼성손해'), true)
  assert.equal(isPendingRegistrationFor(rows[0], '삼성생명'), false)
  assert.equal(isPendingRegistrationFor(rows[4], '삼성손해'), false)
  assert.equal(isPendingRegistrationFor(rows[5], 'KB손해보험'), true)
  assert.equal(isPendingRegistrationFor(null, '삼성손해'), false)
  // 같은 요청에 섞인 다른 보험사 — 지정 보험사 기준으로 판단
  assert.deepEqual(otherInsurersInRegistration(['삼성화재', 'KB손해보험'], '삼성손해'), ['KB손해보험'])
  assert.deepEqual(otherInsurersInRegistration(['삼성화재', '기타'], '삼성손해'), [])
  assert.deepEqual(otherInsurersInRegistration(['삼성화재', 'KB손해보험'], 'kb손해'), ['삼성화재'])
  assert.deepEqual(otherInsurersInRegistration(['KB손해보험', '삼성화재']), ['삼성화재'])
})

test('KB 하위 호환 자동 합성 — insurers.config.json 이 없으면 .env KB_* + kb-flow.json 으로 KB 1항목', () => {
  const baseDir = join(bundleDir, 'legacy-kb-synth')
  const cfg = loadConfig(
    { KB_LOGIN_ID: 'kb-user', KB_LOGIN_PASSWORD: 'kb-pass', KB_LOGIN_BIRTH: '900101', KB_FLOW_PATH: './kb-flow.json' },
    { baseDir }
  )
  assert.equal(cfg.insurers.length, 1)
  const kb = cfg.insurers[0]
  assert.equal(kb.key, 'kb손해')
  assert.equal(kb.name, 'KB손해보험')
  assert.equal(kb.category, '손해보험')
  assert.equal(kb.target, REGISTRATION_CONSENT_KB_TARGET)
  assert.equal(kb.enabled, true)
  assert.equal(kb.flowPath, join(baseDir, 'kb-flow.json'))
  assert.equal(kb.autoFax, false, '솔라피 OFF 기본 — 명시적으로 켜기 전에는 발송하지 않는다')
  assert.equal(kb.loginId, 'kb-user')
  assert.equal(kb.loginPassword, 'kb-pass')
  assert.equal(kb.loginBirth, '900101')
  assert.equal(kb.loginIdEnv, 'KB_LOGIN_ID')
  assert.equal(kb.slots.length, 13)
  assert.deepEqual(kb.slots, REGISTRATION_CONSENT_SLOTS)
  assert.deepEqual(enabledInsurers(cfg.insurers).map((i) => i.key), ['kb손해'])
  // .env 의 KB_AUTO_FAX=true 로 기존 KB 솔라피 경로를 켤 수 있다
  assert.equal(legacyKbInsurerConfig(baseDir, { KB_AUTO_FAX: 'true' }).autoFax, true)
  assert.equal(legacyKbInsurerConfig(baseDir, { KB_AUTO_FAX: 'false' }).autoFax, false)
})

test('insurers.config.json — enabled 보험사만 · 신규 보험사 autoFax 기본 false · 관례 env · 슬롯 파일', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'sj-kb-insurers-'))
  const ssSlots = [
    { fieldKey: 'agree1', page: 0, kind: 'check', xf: 0.8, yf: 0.2, sizePt: 18 },
    { fieldKey: 'consentDate', page: 0, kind: 'text', xf: 0.2, yf: 0.5, sizePt: 10 },
    { fieldKey: 'signature', page: 0, kind: 'signature', xf: 0.3, yf: 0.7, widthF: 0.15, heightF: 0.05 }
  ]
  await writeFile(join(baseDir, 'samsung.slots.json'), JSON.stringify(ssSlots), 'utf8')
  const config = {
    version: 1,
    insurers: [
      {
        key: 'kb손해',
        enabled: true,
        flowPath: './kb-flow.json',
        autoFax: false,
        loginIdEnv: 'KB_LOGIN_ID',
        loginPasswordEnv: 'KB_LOGIN_PASSWORD',
        loginBirthEnv: 'KB_LOGIN_BIRTH'
      },
      {
        key: '삼성손해',
        enabled: true,
        flowPath: './flows/samsung.flow.json',
        slotsPath: './samsung.slots.json',
        loginIdEnv: 'REG_SAMSUNG_LOGIN_ID',
        loginPasswordEnv: 'REG_SAMSUNG_LOGIN_PASSWORD',
        loginBirthEnv: 'REG_SAMSUNG_LOGIN_BIRTH'
      },
      { key: '현대손해', enabled: false, flowPath: './flows/hyundai.flow.json' }
    ]
  }
  await writeFile(join(baseDir, 'insurers.config.json'), JSON.stringify(config), 'utf8')
  const env = {
    KB_LOGIN_ID: 'kb-id',
    KB_LOGIN_PASSWORD: 'kb-pw',
    REG_SAMSUNG_LOGIN_ID: 'ss-id',
    REG_SAMSUNG_LOGIN_PASSWORD: 'ss-pw',
    REG_SAMSUNG_LOGIN_BIRTH: '19800505'
  }
  const cfg = loadConfig(env, { baseDir })
  assert.equal(cfg.insurers.length, 3)
  const [kb, ss, hy] = cfg.insurers
  assert.equal(kb.autoFax, false)
  assert.equal(kb.slots.length, 13)
  assert.equal(kb.loginId, 'kb-id')

  assert.equal(ss.key, '삼성손해')
  assert.equal(ss.slug, 'samsung')
  assert.equal(ss.name, '삼성화재')
  assert.equal(ss.target, '삼성화재 고객등록동의서')
  assert.equal(ss.enabled, true)
  assert.equal(ss.autoFax, false, '신규 보험사 autoFax 기본 false')
  assert.equal(ss.flowPath, join(baseDir, 'flows', 'samsung.flow.json'))
  assert.equal(ss.loginId, 'ss-id')
  assert.equal(ss.loginPassword, 'ss-pw')
  assert.equal(ss.loginBirth, '19800505')
  assert.equal(ss.loginIdEnv, 'REG_SAMSUNG_LOGIN_ID')
  assert.deepEqual(ss.slots, ssSlots)

  // env 이름을 생략하면 관례(REG_<SLUG>_LOGIN_*)를 쓴다
  assert.equal(hy.autoFax, false)
  assert.equal(hy.loginIdEnv, 'REG_HYUNDAI_LOGIN_ID')
  assert.equal(hy.loginPasswordEnv, 'REG_HYUNDAI_LOGIN_PASSWORD')
  assert.equal(hy.loginBirthEnv, 'REG_HYUNDAI_LOGIN_BIRTH')
  assert.equal(hy.slots, null)
  assert.deepEqual(enabledInsurers(cfg.insurers).map((i) => i.key), ['kb손해', '삼성손해'])

  // 예시 파일(insurers.config.example.json)도 그대로 파싱된다
  const example = JSON.parse(await readFile(resolve(root, 'workers/kb-automation/insurers.config.example.json'), 'utf8'))
  const parsedExample = parseInsurersConfig(example, { baseDir, env: {} })
  assert.deepEqual(parsedExample.map((i) => i.key), [
    'kb손해',
    '농협손해',
    'db손해',
    '라이나손해',
    '롯데손해',
    '메리츠손해',
    '삼성손해',
    '하나손해',
    '한화손해',
    '현대손해',
    '흥국손해'
  ])
  assert.equal(parsedExample.length, 11)
  assert.equal(parsedExample[0].enabled, true, '예시에서 KB만 기존 셋업으로 켜져 있다')
  for (const i of parsedExample) {
    assert.equal(i.autoFax, false, `${i.name} autoFax 기본 false (솔라피 OFF)`)
  }
  for (const i of parsedExample.slice(1)) {
    assert.equal(i.enabled, false, `${i.name} 예시는 꺼진 상태`)
  }

  // credentials 객체 형태(예시 파일 구버전)도 받는다
  const legacyShape = parseInsurersConfig(
    { version: 1, insurers: [{ key: '삼성손해', credentials: { idEnv: 'MY_ID', passwordEnv: 'MY_PW', birthEnv: 'MY_BIRTH' } }] },
    { baseDir, env: { MY_ID: 'u', MY_PW: 'p', MY_BIRTH: 'b' } }
  )
  assert.equal(legacyShape[0].loginIdEnv, 'MY_ID')
  assert.equal(legacyShape[0].loginId, 'u')
  assert.equal(legacyShape[0].loginPassword, 'p')
  assert.equal(legacyShape[0].autoFax, false)

  // 잘못된 설정은 명확히 거부한다
  assert.throws(() => parseInsurersConfig({ version: 1, insurers: [{ key: '없는보험사' }] }, { baseDir, env: {} }), /카탈로그/)
  assert.throws(
    () => parseInsurersConfig({ version: 1, insurers: [{ key: 'kb손해' }, { key: 'kb손해' }] }, { baseDir, env: {} }),
    /중복/
  )
  assert.throws(
    () => parseInsurersConfig({ version: 1, insurers: [{ key: '삼성손해', slots: [{ fieldKey: 'x', page: 0, xf: 2, yf: 0.1 }] }] }, { baseDir, env: {} }),
    /xf/
  )
  assert.throws(() => parseInsurersConfig({ version: 2, insurers: [] }, { baseDir, env: {} }), /version/)
})

test('autoFax:false — 솔라피 호출을 아예 하지 않는다 (sendConsentFaxIfEnabled)', async () => {
  const calls = []
  const fakeSj = {
    sendConsentFaxSolapi: async (input) => {
      calls.push(input)
      return { ok: true, submissionId: 'sub-x', target: input.target }
    }
  }
  const insurerOff = { key: '삼성손해', name: '삼성화재', target: '삼성화재 고객등록동의서', autoFax: false }
  const off = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    faxMode: 'solapi',
    insurer: insurerOff,
    input: { pdfBytes: new Uint8Array([1, 2, 3]), fileName: '삼성화재고객등록동의서_홍길동.pdf' }
  })
  assert.equal(off.attempted, false)
  assert.equal(off.skipped, 'auto_fax_off')
  assert.equal(off.result, undefined)
  assert.equal(calls.length, 0, 'autoFax=false 이면 sendConsentFaxSolapi 를 호출하지 않는다')

  // autoFax:true 이면 그 보험사의 대상·이름을 실어 보낸다 (팩스번호는 보내지 않음)
  const on = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    faxMode: 'solapi',
    insurer: { ...insurerOff, autoFax: true },
    input: { pdfBytes: new Uint8Array([1]), fileName: 'f.pdf' }
  })
  assert.equal(on.attempted, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].target, '삼성화재 고객등록동의서')
  assert.equal(calls[0].insurerName, '삼성화재')
  assert.equal(calls[0].fax, undefined)
  assert.equal(JSON.stringify(calls[0]).includes('0505'), false)
})

test('보험사별 슬롯 — 임의 슬롯(체크 1·텍스트 3·서명 2곳)과 고객 정보 슬롯을 채운다', async () => {
  const slots = [
    { fieldKey: 'agree1', page: 0, kind: 'check', xf: 0.8, yf: 0.2, sizePt: 18 },
    { fieldKey: 'agree2', page: 0, kind: 'check', xf: 0.8, yf: 0.4, sizePt: 18 },
    { fieldKey: 'consentDate', page: 0, kind: 'text', xf: 0.2, yf: 0.6, sizePt: 10 },
    { fieldKey: 'customerName', page: 0, kind: 'text', xf: 0.2, yf: 0.7, sizePt: 10 },
    { fieldKey: 'customerPhone', page: 0, kind: 'text', xf: 0.2, yf: 0.75, sizePt: 10 },
    { fieldKey: 'signature', page: 0, kind: 'signature', xf: 0.2, yf: 0.8, widthF: 0.15, heightF: 0.05 },
    { fieldKey: 'signature2', page: 1, kind: 'signature', xf: 0.5, yf: 0.5, widthF: 0.15, heightF: 0.05 }
  ]
  const customer = { name: '홍길동', rrn: '900101-1234567', phone: '010-9945-8675', birthDate: '900101' }
  const { items } = buildStampItems(new Date(2026, 11, 24), {
    slots,
    agreedItems: [2],
    signerName: '홍길동',
    customer
  })
  assert.equal(items.filter((i) => i.kind === 'check').length, 1)
  assert.equal(items.filter((i) => i.kind === 'text').length, 3)
  const byKey = Object.fromEntries(items.filter((i) => i.kind === 'text').map((i) => [i.fieldKey, i.text]))
  assert.equal(byKey.consentDate, '2026-12-24')
  assert.equal(byKey.customerName, '홍길동')
  assert.equal(byKey.customerPhone, '010-9945-8675')

  const res = await stampConsentPdf(await makeBlank3PagePdf(), {
    slots,
    date: new Date(2026, 11, 24),
    agreedItems: [2],
    signerName: '홍길동',
    signaturePng: new Uint8Array(DUMMY_SIG_PNG),
    fontPath: FONT_PATH,
    customer
  })
  assert.equal(res.counts.check, 1)
  assert.equal(res.counts.text, 3)
  assert.equal(res.counts.signature, 2)
  assert.equal(res.signatureIncluded, true)
  assert.equal(res.counts.total, 6)
  const doc = await PDFDocument.load(res.bytes)
  const p0 = contentStreamText(doc, 0)
  const p1 = contentStreamText(doc, 1)
  assert.equal(opCount(p0, 'l'), 2, '체크 1곳 = 선 2개')
  assert.equal(opCount(p0, 'Tj'), 3, '텍스트 3칸')
  assert.equal(opCount(p0, 'Do'), 1, '1쪽 서명 1곳')
  assert.equal(opCount(p1, 'Do'), 1, '2쪽 서명 1곳')
  // 기본 KB 슬롯은 그대로 13슬롯(서명 제외 항목 12개) — 하위 호환
  assert.equal(buildStampItems(new Date(2026, 11, 23)).items.length, 12)
})

test('타 사업단 참조 0건 — 동의서·레지스트리·워커 소스에 원플러스/스마트사업단/0505-045-2387 이 없다', async () => {
  const files = [
    'src/shared/insurance/registrationConsentFax.ts',
    'src/shared/insurance/registrationInsurerRegistry.ts',
    'src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts',
    'workers/kb-automation/insurers.config.example.json',
    'workers/kb-automation/src/config.ts',
    'workers/kb-automation/src/insurerConfig.ts',
    'workers/kb-automation/src/faxGate.ts',
    'workers/kb-automation/src/workerLease.ts',
    'workers/kb-automation/src/index.ts',
    'workers/kb-automation/src/kbFlow.ts',
    'workers/kb-automation/src/kbRunner.ts',
    'workers/kb-automation/src/customerValues.ts',
    'workers/kb-automation/src/pdfStamp.ts',
    'workers/kb-automation/src/record.ts',
    'workers/kb-automation/src/sjClient.ts',
    'workers/kb-automation/src/logger.ts'
  ]
  const forbidden = /원플러스|스마트사업단|0505-045-2387|02-6916-5077/
  for (const rel of files) {
    const text = await readFile(resolve(root, rel), 'utf8')
    assert.equal(forbidden.test(text), false, `${rel} 에 타 사업단 참조가 남아 있습니다`)
  }
  // 공유 FAX 기본값 — 공식 동의서 인쇄값으로 확인한 8곳(확인 완료) + 미확인 3곳
  assert.deepEqual(Object.keys(REGISTRATION_FAX_DEFAULTS), [
    'KB손해보험',
    'NH농협손해보험',
    'DB손해보험',
    '라이나손해보험',
    '롯데손해보험',
    '삼성화재',
    '하나손해보험',
    '흥국화재',
    '메리츠화재',
    '한화손해보험',
    '현대해상'
  ])
  assert.equal(REGISTRATION_FAX_DEFAULTS.KB손해보험.fax, '0505-136-4943')
  assert.match(REGISTRATION_FAX_DEFAULTS.KB손해보험.memo, /0505-136-4943/)
  const confirmed = Object.values(REGISTRATION_FAX_DEFAULTS).filter((d) => d.confirmed)
  const unconfirmed = Object.values(REGISTRATION_FAX_DEFAULTS).filter((d) => !d.confirmed)
  assert.equal(confirmed.length, 8)
  assert.equal(unconfirmed.length, 3)
  for (const d of unconfirmed) assert.equal(d.fax, '')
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

test('fillNameIfEmpty — 비어 있을 때만 이름을 넣고, 보험사가 띄운 이름은 바꾸지 않는다', async () => {
  const field = ({ value = '', editable = true, loadsAfter = 0 } = {}) => {
    const f = { value, typed: 0, reads: 0 }
    return Object.assign(f, {
      click: async () => {},
      fill: async (v) => void (f.value = v),
      pressSequentially: async (v) => void ((f.typed += 1), (f.value += v)),
      press: async () => {},
      isEditable: async () => editable,
      inputValue: async () => ((f.reads += 1), loadsAfter && f.reads >= loadsAfter ? (f.value = '김영희') : f.value)
    })
  }
  const run = async (opts) => {
    const f = field(opts)
    return [await mod.fillNameIfEmpty(f, '홍길동', { lookupMs: 600, settleMs: 0 }), f.value, f.typed]
  }
  assert.deepEqual(await run(), ['typed', '홍길동', 1])
  assert.deepEqual(await run({ value: '김영희' }), ['kept', '김영희', 0])
  assert.deepEqual(await run({ loadsAfter: 3 }), ['kept', '김영희', 0], '늦게 불러온 이름도 기다린다')
  assert.deepEqual(await run({ editable: false }), ['locked', '', 0])
})

test('findNameField — 같은 팝업에서 하나로 정해지는 고객명 칸만 고른다', async (t) => {
  // 브라우저 없이 확인하려고 쓰는 최소 화면 흉내. 실제 크롬 확인은 별도로 한다.
  const el = (tag, props = {}, ...children) => {
    const node = {
      tag, id: '', title: '', placeholder: '', labels: [], own: '', shown: true, parentElement: null, ...props, children,
      ownerDocument: { getElementById: () => null },
      get textContent() { return this.own + this.children.map((c) => c.textContent).join('') },
      get previousElementSibling() { const s = this.parentElement?.children ?? []; return s[s.indexOf(this) - 1] ?? null },
      getAttribute: (k) => (k === 'type' && tag === 'input' ? 'text' : null),
      getBoundingClientRect: () => ({ width: node.shown ? 10 : 0, height: node.shown ? 10 : 0 }),
      matches: (q) => q.split(',').includes(tag),
      querySelectorAll: (q) => children.flatMap((c) => [...(c.matches(q) ? [c] : []), ...c.querySelectorAll(q)]),
      querySelector: (q) => node.querySelectorAll(q)[0] ?? null
    }
    for (const c of children) c.parentElement = node
    return node
  }
  const P = 'mf_POPUP_CU01_0109P_x_2_wframe_wfmUrl_'
  const row = (label, id, props = {}) => el('div', {}, el('span', { own: label }), el('input', { id, ...props }))
  const search = async (...rows) => {
    const rrn = el('input', { id: `${P}iptCustIdno` })
    el('body', {}, el('div', {}, el('span', { own: '주민등록번호' }), rrn), ...rows)
    return mod.findNameField({ evaluate: async (fn) => fn(rrn) })
  }
  globalThis.getComputedStyle = () => ({ visibility: 'visible' })
  t.after(() => delete globalThis.getComputedStyle)

  assert.equal((await search(row('고객명 *', `${P}iptA`), row('연락처', `${P}iptTel`))).id, `${P}iptA`)
  assert.equal((await search(row('', `${P}iptCustNm`))).id, `${P}iptCustNm`)
  assert.equal((await search(row('고객명', 'mf_wfm_main_iptCustNm'))).id, null, '뒤에 깔린 화면의 검색칸은 고르지 않는다')
  assert.equal((await search(row('고객명', `${P}iptA`), row('성명', `${P}iptB`))).id, null, '둘이면 넣지 않는다')
  assert.equal((await search(row('고객명', `${P}iptA`, { shown: false }))).id, null)
  const miss = await search(row('설계사명', `${P}iptEmpNm`, { value: '비밀값' }))
  assert.deepEqual(miss, { id: null, seen: ['iptEmpNm(설계사명)'] }, '칸의 값은 로그로 나가지 않는다')
})

// ── 겹침 방지 (workerLease.ts) ────────────────────────────────────────────────

/** 서버 app_settings 1줄 흉내 — 읽은 값 그대로일 때만 바뀐다. */
function makeSlotServer() {
  const server = {
    row: { exists: false, value: null },
    down: false,
    readOnly: false,
    writes: 0,
    async readWorkerSlot() {
      await null
      if (server.down) throw new Error('fetch failed')
      return { ...server.row }
    },
    async writeWorkerSlot(prev, value) {
      await null
      if (server.down) throw new Error('fetch failed')
      if (server.readOnly) return false
      if (prev.exists !== server.row.exists || prev.value !== server.row.value) return false
      server.row = { exists: true, value }
      server.writes += 1
      return true
    },
    slot: () => parseWorkerSlot(server.row.value)
  }
  return server
}

function makePc(server, name, clock, over = {}) {
  const logs = []
  const push = (m) => logs.push(m)
  const lease = createWorkerLease({
    store: server,
    name,
    dryRun: true,
    logger: { info: push, warn: push, error: push },
    now: () => clock.ms + (over.skewMs ?? 0),
    beatMs: 1_000_000,
    ...over
  })
  return { lease, logs, name }
}

const newClock = () => ({ ms: Date.parse('2026-12-24T09:00:00Z') })

test('겹침 방지 — 나중에 켠 PC 가 바로 이어받고, 먼저 켜진 PC 는 쉬며 스스로 돌아오지 않는다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const home = makePc(server, '집', clock)
  assert.equal(await home.lease.myTurn(), true)
  const idleWrites = server.writes
  assert.equal(await home.lease.myTurn(), true)
  assert.equal(server.writes, idleWrites, '놀고 있을 때는 읽기만 한다')

  const laptop = makePc(server, '노트북', clock)
  assert.equal(await laptop.lease.myTurn(), true)
  assert.match(laptop.logs.join('\n'), /'집'은\(는\) 쉽니다/)
  assert.equal(await home.lease.myTurn(), false)
  assert.equal(await home.lease.begin(), false)
  assert.equal(home.lease.isResting(), true)
  assert.match(home.logs.join('\n'), /'노트북'에서 워커를 켰습니다/)

  // 노트북을 꺼도 집은 저절로 다시 일하지 않는다 — 껐다 켜야 한다.
  await laptop.lease.release()
  assert.equal(server.slot().holder, null)
  assert.equal(await home.lease.myTurn(), false)
  const homeAgain = makePc(server, '집', clock)
  assert.equal(await homeAgain.lease.myTurn(), true)
})

test('겹침 방지 — 처리 중이면 그 고객이 끝난 뒤 이어받고, 먼저 켜진 PC 는 다음 고객을 시작하지 않는다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const home = makePc(server, '집', clock)
  const laptop = makePc(server, '노트북', clock)
  await home.lease.myTurn()
  assert.equal(await home.lease.begin(), true)

  assert.equal(await laptop.lease.myTurn(), false)
  assert.equal(laptop.lease.isWaitingForOther(), true)
  assert.equal(await laptop.lease.begin(), false)
  assert.equal(await home.lease.confirm(), true, '하던 고객은 끝까지 집이 맡는다')
  assert.equal(laptop.logs.length, 1, '같은 안내를 되풀이하지 않는다')

  await home.lease.end()
  assert.equal(await home.lease.begin(), false)
  assert.equal(await laptop.lease.begin(), true)
  assert.equal(await home.lease.confirm(), false)
})

test('겹침 방지 — 처리 중이던 PC 의 신호가 2분 끊기면 이어받고, 되살아난 PC 는 보내지 않는다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const home = makePc(server, '집', clock, { dryRun: false })
  // PC 시계가 3시간 어긋나 있어도 판단이 달라지지 않는다.
  const laptop = makePc(server, '노트북', clock, { dryRun: false, skewMs: 3 * 3600_000 })
  await home.lease.myTurn()
  await home.lease.begin()
  assert.equal(await laptop.lease.myTurn(), false)
  clock.ms += 100_000
  assert.equal(await home.lease.confirm(), true) // 신호가 다시 왔다 — 처음부터 다시 잰다
  assert.equal(await laptop.lease.myTurn(), false)
  clock.ms += 119_000
  assert.equal(await laptop.lease.myTurn(), false)
  clock.ms += 1_000
  assert.equal(await laptop.lease.myTurn(), true)
  assert.equal(await home.lease.confirm(), false)
  assert.match(home.logs.at(-1), /제출·팩스를 하지 않습니다/)
  await home.lease.end()
  assert.equal(server.slot().holder.name, '노트북', '늦게 끝난 PC 가 남의 표시를 지우지 않는다')
})

test('겹침 방지 — 여러 대를 동시에 켜도 한 대만 일한다', async () => {
  for (let round = 0; round < 20; round += 1) {
    const server = makeSlotServer()
    const clock = newClock()
    const pcs = ['집', '노트북', '사무실'].map((n) => makePc(server, n, clock))
    await Promise.all(pcs.map((p) => p.lease.myTurn()))
    const started = await Promise.all(pcs.map((p) => p.lease.begin()))
    assert.equal(started.filter(Boolean).length, 1)
  }
})

test('겹침 방지 — 기다리는 사이 더 늦게 켠 PC 가 있으면 그 PC 가 이어받는다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const [home, laptop, office] = ['집', '노트북', '사무실'].map((n) => makePc(server, n, clock))
  await home.lease.myTurn()
  await home.lease.begin()
  await laptop.lease.myTurn()
  await office.lease.myTurn()
  assert.equal(await laptop.lease.myTurn(), false)
  assert.equal(laptop.lease.isResting(), true)
  await home.lease.end()
  assert.equal(await office.lease.myTurn(), true)
})

test('겹침 방지 — 끄면 표시를 지우고, 기다리다 끄면 먼저 켜진 PC 가 계속 일한다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const home = makePc(server, '집', clock)
  const laptop = makePc(server, '노트북', clock)
  await home.lease.myTurn()
  await home.lease.begin()
  await laptop.lease.myTurn()
  await laptop.lease.stop()
  assert.equal(server.slot().next, null)
  await home.lease.end()
  assert.equal(await home.lease.begin(), true)

  // 처리 중에 끄라고 하면 하던 고객을 마친 뒤 표시를 지우고, 다음 고객은 시작하지 않는다.
  await home.lease.stop()
  assert.equal(server.slot().busy, true)
  await home.lease.end()
  assert.equal(server.slot().holder, null)
  assert.equal(await home.lease.begin(), false)
})

test('겹침 방지 — 표시를 못 남기면 시험 모드는 계속하고 실제 발송 모드는 멈춘다', async () => {
  for (const problem of ['down', 'readOnly']) {
    const server = makeSlotServer()
    server.row = { exists: true, value: null }
    server[problem] = true
    const trial = makePc(server, '집', newClock())
    assert.equal(await trial.lease.begin(), true)
    assert.match(trial.logs.join(), /시험 모드라 계속합니다/)
    const live = makePc(server, '집', newClock(), { dryRun: false })
    assert.equal(await live.lease.myTurn(), false)
    assert.equal(await live.lease.begin(), false)
    assert.equal(await live.lease.confirm(), false)
    assert.match(live.logs.join(), /두 번 보내지 않도록 멈춥니다/)
    if (problem === 'readOnly') assert.match(live.logs.join(), /재직 직원 계정으로 로그인 필요/)
    server[problem] = false
    assert.equal(await live.lease.myTurn(), true, '풀리면 다음 확인 때 다시 일한다')
  }
})

test('겹침 방지 — 팩스 직전에 서버를 확인하지 못하면 실제 발송 모드는 보내지 않는다', async () => {
  const server = makeSlotServer()
  const pc = makePc(server, '집', newClock(), { dryRun: false })
  await pc.lease.begin()
  server.down = true
  assert.equal(await pc.lease.confirm(), false)
  server.down = false
  assert.equal(await pc.lease.confirm(), true)
})

test('겹침 방지 — 서버 표시는 회원별 키로 읽은 값 그대로일 때만 쓰고, DRY_RUN 에서도 쓰며, 고객 정보는 없다', async () => {
  const calls = []
  const myKey = workerSlotKey('user-1')
  let updated = [{ key: myKey }]
  let insertError = null
  const client = {
    from: (table) => {
      const q = { table, filters: [] }
      const chain = {
        select: (cols) => ((q.select = cols), chain),
        insert: (row) => (calls.push({ ...q, insert: row }), Promise.resolve({ error: insertError })),
        update: (row) => ((q.update = row), chain),
        eq: (c, v) => (q.filters.push(['eq', c, v]), chain),
        is: (c, v) => (q.filters.push(['is', c, v]), chain),
        limit: () => chain,
        then: (ok) => (calls.push(q), ok({ data: q.update ? updated : [{ value: 'v0' }], error: null }))
      }
      return chain
    },
    storage: { from: () => ({}) }
  }
  const sj = createSjClient({ client, dryRun: true, staffId: 'user-1', functionsUrl: 'http://x', anonKey: 'k' })
  assert.deepEqual(await sj.readWorkerSlot(), { exists: true, value: 'v0' })
  assert.deepEqual(calls.at(-1).filters, [['eq', 'key', myKey]], '회원별 키(registration_worker_slot:<staff_id>)로 읽는다')
  assert.equal(await sj.writeWorkerSlot({ exists: true, value: 'v0' }, 'v1'), true)
  assert.deepEqual(calls.at(-1).filters, [['eq', 'key', myKey], ['eq', 'value', 'v0']])
  updated = []
  assert.equal(await sj.writeWorkerSlot({ exists: true, value: null }, 'v1'), false)
  assert.deepEqual(calls.at(-1).filters, [['eq', 'key', myKey], ['is', 'value', null]])
  assert.equal(await sj.writeWorkerSlot({ exists: false, value: null }, 'v1'), true)
  assert.equal(calls.at(-1).insert.key, myKey, '새 회원별 락 행도 자기 키로 만든다')
  insertError = { code: '23505', message: 'duplicate' }
  assert.equal(await sj.writeWorkerSlot({ exists: false, value: null }, 'v1'), false)
  insertError = { code: '42501', message: 'row-level security' }
  await assert.rejects(sj.writeWorkerSlot({ exists: false, value: null }, 'v1'), /재직 직원 계정으로 로그인 필요/)
  assert.ok(calls.every((c) => c.table === 'app_settings'))

  // staffId 가 없으면 회원별 락 키를 만들 수 없어 조회/저장을 거부한다(남의 락에 붙지 않게)
  const noStaff = createSjClient({ client: explodingClient(), dryRun: true, functionsUrl: 'http://x', anonKey: 'k' })
  await assert.rejects(() => noStaff.readWorkerSlot(), /직원 ID\(staff_id\)/)
  await assert.rejects(() => noStaff.writeWorkerSlot({ exists: false, value: null }, 'v1'), /직원 ID\(staff_id\)/)

  const server = makeSlotServer()
  await makePc(server, '집', newClock()).lease.begin()
  const saved = JSON.parse(server.row.value)
  assert.deepEqual(Object.keys(saved).sort(), ['beat', 'busy', 'holder', 'next', 'v'])
  assert.deepEqual(Object.keys(saved.holder).sort(), ['id', 'name', 'since'])
})

test('회원별 락 키 — workerSlotKey(staffId) 로 분리되고, 다른 회원의 워커는 서로 끄지 않는다', async () => {
  assert.equal(workerSlotKey('staff-a'), 'registration_worker_slot:staff-a')
  assert.equal(WORKER_SLOT_PREFIX, 'registration_worker_slot')
  assert.notEqual(workerSlotKey('staff-a'), workerSlotKey('staff-b'))
  assert.notEqual(workerSlotKey('staff-a'), WORKER_SLOT_KEY, '옛 공용 키를 쓰지 않는다')
  assert.throws(() => workerSlotKey('  '), /직원 ID\(staff_id\)/)

  // 회원별 키마다 따로 CAS 하는 서버
  const rows = new Map()
  const clock = newClock()
  const storeFor = (staffId) => {
    const key = workerSlotKey(staffId)
    return {
      async readWorkerSlot() {
        await null
        return { exists: rows.has(key), value: rows.has(key) ? rows.get(key) : null }
      },
      async writeWorkerSlot(prev, value) {
        await null
        const exists = rows.has(key)
        const cur = exists ? rows.get(key) : null
        if (prev.exists !== exists || prev.value !== cur) return false
        rows.set(key, value)
        return true
      }
    }
  }
  const pc = (staffId, name) =>
    createWorkerLease({ store: storeFor(staffId), name, staffId, dryRun: true, logger: { info: () => undefined, warn: () => undefined, error: () => undefined }, now: () => clock.ms, beatMs: 1_000_000 })

  const a1 = pc('staff-a', 'A집')
  const b1 = pc('staff-b', 'B집')
  assert.equal(await a1.myTurn(), true)
  assert.equal(await b1.myTurn(), true, 'B 회원이 워커를 켜도 A 와 별개로 일한다')
  const a2 = pc('staff-a', 'A노트북')
  assert.equal(await a2.myTurn(), true)
  assert.equal(await a1.myTurn(), false, '같은 회원 A 의 두 PC 끼리만 한 대가 일한다')
  assert.equal(a1.isResting(), true)
  assert.equal(await b1.myTurn(), true, 'A 의 두 번째 PC 가 켜져도 B 는 계속 일한다')
  assert.equal(b1.isResting(), false)
  assert.deepEqual([...rows.keys()].sort(), ['registration_worker_slot:staff-a', 'registration_worker_slot:staff-b'])
})

test('PC 워커 상태 — 일감이 없어 놀고 있어도 주기적으로 신호(beat)를 남긴다 · 기존 키·형식 그대로 · 끄면 멈춘다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const pc = makePc(server, '집', clock, { idleBeatMs: 20 })
  assert.equal(await pc.lease.myTurn(), true)
  const first = JSON.parse(server.row.value)
  assert.equal(first.busy, false)
  assert.equal(first.holder.name, '집')
  assert.equal(first.beat, new Date(clock.ms).toISOString())

  // 60초 뒤에도 아무 일 없이 켜져 있으면 신호가 새 시각으로 바뀐다 — busy 는 그대로 false.
  clock.ms += 60_000
  await new Promise((r) => setTimeout(r, 90))
  const second = JSON.parse(server.row.value)
  assert.equal(second.busy, false)
  assert.equal(second.holder.name, '집')
  assert.equal(second.beat, new Date(clock.ms).toISOString())
  assert.deepEqual(Object.keys(second).sort(), ['beat', 'busy', 'holder', 'next', 'v'], '슬롯 형식은 기존 그대로')
  assert.deepEqual(Object.keys(second.holder).sort(), ['id', 'name', 'since'])
  assert.equal(/고객|주민|phone|rrn/i.test(server.row.value), false, '고객 정보는 넣지 않는다')

  // 끄면 holder 가 지워지고 더는 신호를 쓰지 않는다.
  await pc.lease.release()
  const released = JSON.parse(server.row.value)
  assert.equal(released.holder, null)
  const stoppedWrites = server.writes
  clock.ms += 60_000
  await new Promise((r) => setTimeout(r, 90))
  assert.equal(server.writes, stoppedWrites, '끈 뒤에는 놀 때 신호도 멈춘다')
})

test('PC 워커 상태 — 고객을 처리하는 중에는 놀 때 신호를 멈추고, 처리가 끝나면 다시 놀 때 신호를 남긴다', async () => {
  const server = makeSlotServer()
  const clock = newClock()
  const pc = makePc(server, '집', clock, { idleBeatMs: 20, beatMs: 1_000_000 })
  assert.equal(await pc.lease.myTurn(), true)
  assert.equal(await pc.lease.begin(), true)
  clock.ms += 5_000
  await new Promise((r) => setTimeout(r, 60))
  const whileBusy = JSON.parse(server.row.value)
  assert.equal(whileBusy.busy, true)
  assert.equal(whileBusy.beat, new Date(clock.ms - 5_000).toISOString(), '처리 중에는 놀 때 신호가 돌지 않는다')

  await pc.lease.end()
  const afterEnd = JSON.parse(server.row.value)
  assert.equal(afterEnd.busy, false)
  assert.equal(afterEnd.beat, new Date(clock.ms).toISOString(), '끝나면 바로 대기(busy=false)로 남는다')
  clock.ms += 60_000
  await new Promise((r) => setTimeout(r, 90))
  assert.equal(JSON.parse(server.row.value).beat, new Date(clock.ms).toISOString(), '끝난 뒤에는 다시 놀 때 신호가 돈다')
  assert.equal(JSON.parse(server.row.value).busy, false)
})

// ═══════════════════════════════════════════════════════════════════
// 13) 회원별 격리 — 본인 요청 · 본인 OTP · 본인 요청만 갱신
// ═══════════════════════════════════════════════════════════════════

test('회원별 격리 — 대기 목록은 본인 staff_id 만 조회·반환하고, staffId 없으면 조회를 거부한다', async () => {
  const filters = []
  let selected = ''
  const rows = [
    { id: 'reg-a', staff_id: 'staff-a', customer_id: 'c1', insurers: ['KB손해보험'], status: 'requested', requested_at: '2026-12-24T00:00:00Z', customer: { id: 'c1', name: 'A고객' } },
    { id: 'reg-b', staff_id: 'staff-b', customer_id: 'c2', insurers: ['KB손해보험'], status: 'requested', requested_at: '2026-12-24T00:01:00Z', customer: { id: 'c2', name: 'B고객' } },
    { id: 'reg-a2', staff_id: 'staff-a', customer_id: 'c3', insurers: ['삼성화재'], status: 'requested', requested_at: '2026-12-24T00:02:00Z', customer: { id: 'c3', name: 'A고객2' } }
  ]
  const chain = {
    select(cols) {
      selected = String(cols)
      return chain
    },
    eq(col, val) {
      filters.push([col, val])
      return chain
    },
    order() {
      return chain
    },
    limit() {
      return chain
    },
    then(ok) {
      return ok({ data: rows, error: null })
    }
  }
  const client = { from: (t) => (assert.equal(t, 'customer_registrations'), chain), storage: { from: () => ({}) } }
  const sj = createSjClient({ client, dryRun: true, staffId: 'staff-a', functionsUrl: 'http://x', anonKey: 'k' })
  const kb = await sj.fetchPendingKbRegistrations()
  assert.match(selected, /staff_id/, 'staff_id 컬럼을 실제로 select 한다')
  assert.ok(filters.some(([c, v]) => c === 'staff_id' && v === 'staff-a'), '.eq(\'staff_id\', 내 id) 필수')
  assert.ok(filters.some(([c, v]) => c === 'status' && v === 'requested'))
  assert.deepEqual(kb.map((r) => r.id), ['reg-a'], '다른 회원(B)의 요청은 응답에 섞여 와도 걸러진다')
  assert.equal(kb[0].staffId, 'staff-a')
  assert.equal(mapKbRegistrationRow(rows[1]).staffId, 'staff-b')

  // staffId 없이 조회하면 남의 요청을 집을 수 있으므로 거부한다
  const noStaff = createSjClient({ client: explodingClient(), dryRun: true, functionsUrl: 'http://x', anonKey: 'k' })
  await assert.rejects(() => noStaff.fetchPendingKbRegistrations(), /직원 ID\(staff_id\)/)
  await assert.rejects(() => noStaff.fetchRequestedRegistrations(), /직원 ID\(staff_id\)/)
})

test('회원별 격리 — OTP 는 본인 staff_id 것만 집고(남의 OTP 가 더 최신이어도 제외), staffId 없으면 거부한다', async () => {
  const filters = []
  let selected = ''
  const sinceIso = new Date(OTP_BASE - 60_000).toISOString()
  const rows = [
    { ...otpRow('other-newest', '999999', -1, 180), staff_id: 'staff-b', insurer: 'KB손해보험', sender: '문자' },
    { ...otpRow('mine', '123456', -5, 180), staff_id: 'staff-a', insurer: 'KB손해보험', sender: '문자' },
    { ...otpRow('mine-db', '888888', -20, 180), staff_id: 'staff-b', insurer: 'KB손해보험', sender: '문자' }
  ]
  const chain = {
    select(cols) {
      selected = String(cols)
      return chain
    },
    eq(col, val) {
      filters.push([col, val])
      return chain
    },
    gte() {
      return chain
    },
    gt() {
      return chain
    },
    order() {
      return chain
    },
    limit() {
      return chain
    },
    then(ok) {
      return ok({ data: rows, error: null })
    }
  }
  const client = { from: (t) => (assert.equal(t, 'otp_codes'), chain), storage: { from: () => ({}) } }
  const sj = createSjClient({ client, dryRun: true, staffId: 'staff-a', functionsUrl: 'http://x', anonKey: 'k', now: () => new Date(OTP_BASE), sleep: async () => undefined })
  const res = await sj.waitForFreshOtp({ sinceIso, timeoutMs: 0, insurer: 'KB손해보험' })
  assert.equal(res?.id, 'mine')
  assert.equal(res?.code, '123456')
  assert.match(selected, /staff_id/, 'staff_id 를 실제로 select 한다')
  assert.ok(filters.some(([c, v]) => c === 'staff_id' && v === 'staff-a'), '.eq(\'staff_id\', 내 id) 필수')

  const noStaff = createSjClient({ client: explodingClient(), dryRun: true, functionsUrl: 'http://x', anonKey: 'k', now: () => new Date(OTP_BASE), sleep: async () => undefined })
  await assert.rejects(() => noStaff.waitForFreshOtp({ sinceIso, timeoutMs: 0 }), /직원 ID\(staff_id\)/)
})

test('회원별 격리 — 워커 갱신은 SECURITY DEFINER RPC 로 보낸다(메모·팩스 접수·완료+보험사 병합)', async () => {
  const rpcCalls = []
  let rpcData = true
  let rpcError = null
  const client = {
    rpc: async (fn, args) => {
      rpcCalls.push([fn, args])
      return { data: rpcError ? null : rpcData, error: rpcError }
    },
    from: () => {
      throw new Error('RPC 가 있으면 표를 직접 쓰지 않는다')
    },
    auth: { getSession: async () => ({ data: { session: { user: { id: 'staff-a' }, access_token: 't' } } }) },
    storage: { from: () => ({}) }
  }
  const sj = createSjClient({ client, dryRun: false, staffId: 'staff-a', functionsUrl: 'http://x', anonKey: 'k', now: () => new Date('2026-12-24T01:00:00Z') })
  const reg = { id: 'reg-1', staffId: 'staff-a', customerId: 'cust-1', customerName: '홍길동', insurers: ['KB손해보험'], status: 'requested', requestedAt: '' }

  const done = await sj.markRegistrationDone(reg, '[KB자동화] 완료')
  assert.equal(done.ok, true)
  assert.equal(done.rowDone, true)
  assert.deepEqual(rpcCalls.at(-1), [
    'registration_worker_mark_done',
    { p_registration_id: 'reg-1', p_note: '[KB자동화] 완료', p_insurer_name: 'KB손해보험' }
  ])
  assert.equal((await sj.markRegistrationNote('reg-1', '[KB자동화] 메모')).ok, true)
  assert.deepEqual(rpcCalls.at(-1), ['registration_worker_mark_note', { p_registration_id: 'reg-1', p_note: '[KB자동화] 메모' }])
  assert.equal((await sj.markConsentFaxed('reg-1')).ok, true)
  assert.deepEqual(rpcCalls.at(-1), ['registration_worker_mark_faxed', { p_registration_id: 'reg-1' }])
  // 메모를 안 넘기면 p_note=null (기존 메모 유지)
  await sj.markRegistrationDone(reg)
  assert.equal(rpcCalls.at(-1)[1].p_note, null)

  // RPC 가 false(남의 요청이라 바뀌지 않음) → 조용한 성공이 아니라 실패
  rpcData = false
  const denied = await sj.markRegistrationDone(reg, 'x')
  assert.equal(denied.ok, false)
  assert.match(denied.error, /바뀐 요청이 없습니다/) 
  assert.equal((await sj.markRegistrationNote('reg-1', '메모')).ok, false)
  assert.equal((await sj.markConsentFaxed('reg-1')).ok, false)
  assert.equal((await sj.markRegistrationDone(reg, 'x')).rowDone, undefined)

  // 42501 → 권한 안내
  rpcError = { code: '42501', message: 'permission denied' }
  const forbidden = await sj.markRegistrationNote('reg-1', '메모')
  assert.equal(forbidden.ok, false)
  assert.match(forbidden.error, /본인 또는 대표·관리자·총무/)

  // RPC 가 아직 없는 DB(42883/PGRST202) → 기존 표 UPDATE 로 내려가되 0행이면 실패로 본다
  for (const code of ['42883', 'PGRST202']) {
    const zeroClient = {
      rpc: async () => ({ data: null, error: { code, message: 'Could not find the function' } }),
      auth: { getSession: async () => ({ data: { session: { user: { id: 'staff-a' } } } }) },
      storage: { from: () => ({}) },
      from: () => {
        const chain = {
          select() { return chain },
          update() { return chain },
          eq() { return chain },
          order() { return chain },
          limit() { return chain },
          maybeSingle: async () => ({ data: { registered_insurers: [] }, error: null }),
          then: (ok) => ok({ data: [], error: null })
        }
        return chain
      }
    }
    const fb = createSjClient({ client: zeroClient, dryRun: false, staffId: 'staff-a', functionsUrl: 'http://x', anonKey: 'k' })
    const note = await fb.markRegistrationNote('reg-1', '메모')
    assert.equal(note.ok, false, `${code}: 0행 UPDATE 는 실패로 반환`)
    assert.match(note.error, /바뀐 요청이 없습니다/)
    const faxed = await fb.markConsentFaxed('reg-1')
    assert.equal(faxed.ok, false)
    const done0 = await fb.markRegistrationDone(reg, '완료')
    assert.equal(done0.ok, false)
    assert.match(done0.error, /바뀐 고객이 없습니다/)
  }
})

test('PC 이름 — WORKER_NAME 이 없으면 컴퓨터 이름을 쓰고, 깨진 표시는 빈 것으로 본다', () => {
  assert.equal(parseWorkerName(' 사무실  노트북\n', 'DESKTOP-1'), '사무실 노트북')
  assert.equal(parseWorkerName('', 'DESKTOP-1'), 'DESKTOP-1')
  assert.equal(parseWorkerName('가'.repeat(50), 'x').length, 30)
  assert.equal(loadConfig({ WORKER_NAME: '집' }, { baseDir: root }).workerName, '집')
  for (const broken of [null, '', '{', '[]', '"x"', '{"holder":{}}']) assert.equal(parseWorkerSlot(broken).holder, null)
})

// ═══════════════════════════════════════════════════════════════════
// 12) 엔팩스(EnFax) PC 웹 발송 모드 — 기본 꺼짐 · 확인 후 발송
// ═══════════════════════════════════════════════════════════════════

test('KB_FAX_MODE 파싱 — 기본 none · enfax · solapi · 모르는 값은 none', () => {
  assert.equal(parseFaxMode(undefined), 'none')
  assert.equal(parseFaxMode(''), 'none')
  assert.equal(parseFaxMode('none'), 'none')
  assert.equal(parseFaxMode('enfax'), 'enfax')
  assert.equal(parseFaxMode(' ENFAX '), 'enfax')
  assert.equal(parseFaxMode('solapi'), 'solapi')
  assert.equal(parseFaxMode('SOLAPI'), 'solapi')
  assert.equal(parseFaxMode('enfaxx'), 'none', '오타는 발송 안 함(none)으로 본다')
  assert.equal(parseFaxMode('true'), 'none')
})

test('엔팩스 설정 기본값 — KB_FAX_MODE=none · 발신번호 031-601-8448 · 전용 프로필 · confirmBeforeSend=true', () => {
  const baseDir = join(bundleDir, 'worker-enfax-base')
  const off = loadConfig({}, { baseDir })
  assert.equal(off.faxMode, 'none', 'KB_FAX_MODE 기본은 발송 안 함(none)')
  assert.equal(off.enfax.loginId, '')
  assert.equal(off.enfax.loginPassword, '')
  assert.equal(off.enfax.senderNumber, '031-601-8448', '비우면 엔팩스 기본 발신번호')
  assert.equal(off.enfax.chromeProfileDir, join(baseDir, '.chrome-profile-enfax'))
  assert.equal(off.enfax.confirmBeforeSend, true, '수동 확인 게이트 기본 ON')
  // KB 프로필과 분리된 전용 프로필
  assert.notEqual(off.enfax.chromeProfileDir, off.profileDir)

  // 발신번호를 비워도 기본값, 다른 번호는 그대로
  assert.equal(loadConfig({ ENFAX_SENDER_NUMBER: '   ' }, { baseDir }).enfax.senderNumber, '031-601-8448')
  assert.equal(loadConfig({ ENFAX_SENDER_NUMBER: '051-123-4567' }, { baseDir }).enfax.senderNumber, '051-123-4567')

  const on = loadConfig(
    {
      KB_FAX_MODE: 'enfax',
      ENFAX_LOGIN_ID: ' enfax-id ',
      ENFAX_LOGIN_PASSWORD: 'super-secret-pw',
      ENFAX_SENDER_NUMBER: '',
      ENFAX_CHROME_PROFILE_DIR: './my-enfax-profile',
      ENFAX_CONFIRM_BEFORE_SEND: 'false'
    },
    { baseDir }
  )
  assert.equal(on.faxMode, 'enfax')
  assert.equal(on.enfax.loginId, 'enfax-id')
  assert.equal(on.enfax.loginPassword, 'super-secret-pw')
  assert.equal(on.enfax.senderNumber, '031-601-8448')
  assert.equal(on.enfax.chromeProfileDir, join(baseDir, 'my-enfax-profile'))
  assert.equal(on.enfax.confirmBeforeSend, false, 'ENFAX_CONFIRM_BEFORE_SEND=false 일 때만 자동 클릭')

  // 대소문자·공백도 해석
  assert.equal(loadConfig({ ENFAX_CONFIRM_BEFORE_SEND: ' TRUE ' }, { baseDir }).enfax.confirmBeforeSend, true)
  assert.equal(loadConfig({ ENFAX_CONFIRM_BEFORE_SEND: '0' }, { baseDir }).enfax.confirmBeforeSend, false)
  assert.equal(loadConfig({ ENFAX_CONFIRM_BEFORE_SEND: '아무값' }, { baseDir }).enfax.confirmBeforeSend, true)

  // describeConfig — 비밀번호 원문 없이 설정 여부만(마스킹 요약)
  const summary = describeConfig(on)
  assert.match(summary, /팩스모드=enfax/)
  assert.match(summary, /엔팩스ID=설정됨/)
  assert.match(summary, /엔팩스비밀번호=설정됨\(마스킹\)/)
  assert.match(summary, /엔팩스발신번호=031-601-8448/)
  assert.equal(summary.includes('super-secret-pw'), false, '비밀번호는 요약에 절대 나오지 않는다')
  assert.equal(describeConfig(off).includes('엔팩스비밀번호='), false, '모드가 none 이면 엔팩스 항목을 늘어놓지 않는다')
  assert.match(describeConfig(off), /팩스모드=none/)
})

test('faxGate 3모드 — none 은 아무것도 안 보내고, solapi 는 기존 솔라피, enfax 는 autoFax+DRY_RUN=false 일 때만', async () => {
  const solapiCalls = []
  const enfaxCalls = []
  const fakeSj = {
    sendConsentFaxSolapi: async (input) => {
      solapiCalls.push(input)
      return { ok: true, submissionId: 'sub-1', target: input.target }
    }
  }
  const fakeEnfax = async (args) => {
    enfaxCalls.push(args)
    return { ok: true, detail: '발송 완료', via: 'manual' }
  }
  const insurer = { key: 'kb손해', name: 'KB손해보험', target: 'KB손해보험 고객등록동의서', autoFax: true }
  const enfaxCfg = {
    loginId: 'enfax-id',
    loginPassword: 'enfax-pw-secret',
    senderNumber: '031-601-8448',
    chromeProfileDir: '/tmp/cp',
    confirmBeforeSend: true
  }
  const input = { pdfBytes: new Uint8Array([1]), fileName: 'KB손해보험고객등록동의서_홍길동.pdf' }

  // ① none — autoFax=true · DRY_RUN=false 여도 발송하지 않는다 (기본)
  const none = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '0505-136-4943',
    faxMode: 'none',
    dryRun: false,
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/a.pdf',
    logDir: '/tmp/logs',
    sendEnfax: fakeEnfax,
    input
  })
  assert.deepEqual({ attempted: none.attempted, skipped: none.skipped }, { attempted: false, skipped: 'mode_none' })
  assert.equal(solapiCalls.length + enfaxCalls.length, 0)
  // faxMode 생략도 none(안전 기본값)
  const omitted = await sendConsentFaxIfEnabled({ sj: fakeSj, insurer, input })
  assert.equal(omitted.skipped, 'mode_none')

  // ② solapi — autoFax=false 면 건너뛰고, true 면 솔라피만 호출(enfax 호출 없음)
  const solOff = await sendConsentFaxIfEnabled({ sj: fakeSj, insurer: { ...insurer, autoFax: false }, faxMode: 'solapi', input })
  assert.equal(solOff.skipped, 'auto_fax_off')
  const solOn = await sendConsentFaxIfEnabled({ sj: fakeSj, insurer, faxMode: 'solapi', input })
  assert.equal(solOn.attempted, true)
  assert.equal(solOn.result.ok, true)
  assert.equal(solapiCalls.length, 1)
  assert.equal(enfaxCalls.length, 0, 'solapi 모드에서는 엔팩스를 부르지 않는다')

  // ③ enfax — autoFax=false → auto_fax_off
  const enOff = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer: { ...insurer, autoFax: false },
    fax: '0505-136-4943',
    faxMode: 'enfax',
    dryRun: false,
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/a.pdf',
    sendEnfax: fakeEnfax,
    input
  })
  assert.equal(enOff.skipped, 'auto_fax_off')
  // ③-1 enfax — DRY_RUN=true(기본) 또는 생략이면 실발송 안 함
  const enDry = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '0505-136-4943',
    faxMode: 'enfax',
    dryRun: true,
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/a.pdf',
    sendEnfax: fakeEnfax,
    input
  })
  assert.equal(enDry.skipped, 'dry_run')
  const enDryOmitted = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '0505-136-4943',
    faxMode: 'enfax',
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/a.pdf',
    sendEnfax: fakeEnfax,
    input
  })
  assert.equal(enDryOmitted.skipped, 'dry_run', 'dryRun 생략 시 안전하게 발송 안 함')
  assert.equal(enfaxCalls.length, 0)

  // ③-2 enfax — 공식 접수 FAX 번호가 없으면 보내지 않는다
  const enNoFax = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '',
    faxMode: 'enfax',
    dryRun: false,
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/a.pdf',
    sendEnfax: fakeEnfax,
    input
  })
  assert.deepEqual({ attempted: enNoFax.attempted, skipped: enNoFax.skipped }, { attempted: false, skipped: 'no_fax_target' })
  assert.equal(enfaxCalls.length, 0)

  // ③-3 enfax — PDF 경로가 없으면 실패로 돌려주고 부르지 않는다
  const enNoPdf = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '0505-136-4943',
    faxMode: 'enfax',
    dryRun: false,
    enfax: enfaxCfg,
    sendEnfax: fakeEnfax,
    input
  })
  assert.equal(enNoPdf.attempted, true)
  assert.equal(enNoPdf.result.ok, false)
  assert.equal(enfaxCalls.length, 0)

  // ③-4 enfax — 모든 조건이 맞을 때만 엔팩스 1회 호출 (솔라피는 그대로 1회)
  const enOn = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '0505-136-4943',
    faxMode: 'enfax',
    dryRun: false,
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/KB.pdf',
    logDir: '/tmp/logs',
    sendEnfax: fakeEnfax,
    input
  })
  assert.equal(enOn.attempted, true)
  assert.equal(enOn.result.ok, true)
  assert.equal(enOn.result.target, 'KB손해보험 고객등록동의서')
  assert.equal(enOn.result.fax, '0505-136-4943')
  assert.equal(solapiCalls.length, 1, 'enfax 모드에서는 솔라피를 부르지 않는다')
  assert.equal(enfaxCalls.length, 1)
  const call = enfaxCalls[0]
  assert.equal(call.pdfPath, '/tmp/out/KB.pdf')
  assert.equal(call.receiverNumber, '0505-136-4943')
  assert.equal(call.receiverName, 'KB손해보험')
  assert.equal(call.subject, 'KB손해보험 고객등록동의서')
  assert.ok(call.subject.length <= 30 && call.title.length <= 30)
  assert.equal(call.config, enfaxCfg)
  assert.equal(call.logDir, '/tmp/logs')
  assert.equal(JSON.stringify(call).includes('홍길동'), false, '고객 이름은 넘기지 않는다')

  // ③-5 enfax 실패 — { ok:false, detail } 이 게이트 결과 error 로 전달된다
  const failing = async () => ({ ok: false, detail: '알림창: 발송문서를 첨부해주세요' })
  const enFail = await sendConsentFaxIfEnabled({
    sj: fakeSj,
    insurer,
    fax: '0505-136-4943',
    faxMode: 'enfax',
    dryRun: false,
    enfax: enfaxCfg,
    pdfPath: '/tmp/out/KB.pdf',
    sendEnfax: failing,
    input
  })
  assert.equal(enFail.attempted, true)
  assert.equal(enFail.result.ok, false)
  assert.match(enFail.result.error, /발송문서를 첨부해주세요/)
  assert.equal(solapiCalls.length, 1)
})

test('enfaxSender 도우미 — 30자 제목 · 완료/실패 문구 구분 · 보안로그인 안내 · 비밀번호 로그 금지', async () => {
  assert.equal(clipEnfaxTitle('  KB손해보험   고객등록동의서  '), 'KB손해보험 고객등록동의서')
  assert.equal(clipEnfaxTitle('가'.repeat(50)).length, 30)
  assert.equal(clipEnfaxTitle(null), '')
  assert.equal(ENFAX_ORIGIN, 'https://www.enfax.com')
  assert.equal(isEnfaxLoginUrl('https://www.enfax.com/common/login?x=1'), true)
  assert.equal(isEnfaxLoginUrl('https://www.enfax.com/fax/view/send'), false)
  assert.equal(isEnfaxSendUrl('https://www.enfax.com/fax/view/send'), true)

  assert.equal(isEnfaxCompleteMessage('발송이 완료되었습니다. 전송결과에서 발송내역을 확인하실 수 있습니다.'), true)
  assert.equal(isEnfaxCompleteMessage('정상적으로 접수되었습니다'), true)
  assert.equal(isEnfaxCompleteMessage('발송 하시겠습니까?'), false, '확인 질문은 완료가 아니다')
  assert.equal(isEnfaxCompleteMessage('발송문서를 첨부해주세요'), false)
  assert.equal(isEnfaxFailureMessage('발송문서를 첨부해주세요'), true)
  assert.equal(isEnfaxFailureMessage('변환을 실패하였습니다.'), true)
  assert.equal(isEnfaxFailureMessage('발송이 완료되었습니다'), false)
  assert.equal(isSecurityLoginPrompt('휴대폰으로 받은 인증번호를 입력해주세요'), true)
  assert.equal(isSecurityLoginPrompt('아이디를 입력해주세요'), false)

  // 브라우저 없이(Playwright stub) — PDF 가 없으면 브라우저를 띄우지 않고 실패를 돌려준다
  const logger = createLogger({ prefix: 'KB' })
  const res = await sendEnfaxFax({
    pdfPath: join(bundleDir, '없는파일.pdf'),
    receiverNumber: '0505-136-4943',
    receiverName: 'KB손해보험',
    subject: 'KB손해보험 고객등록동의서',
    config: {
      loginId: 'enfax-id',
      loginPassword: 'enfax-pw-secret',
      senderNumber: '031-601-8448',
      chromeProfileDir: join(bundleDir, 'cp'),
      confirmBeforeSend: true
    },
    logDir: join(bundleDir, 'logs'),
    logger
  })
  assert.equal(res.ok, false)
  assert.match(res.detail, /PDF/)
  assert.equal(logger.lines.join('\n').includes('enfax-pw-secret'), false)

  // 소스 불변식 — 확인 게이트(기본)가 켜져 있으면 [팩스발송] 클릭은 자동 모드 블록에만 있다
  const src = await readFile(resolve(root, 'workers/kb-automation/src/enfaxSender.ts'), 'utf8')
  const gateIdx = src.indexOf('if (cfg.confirmBeforeSend)')
  const clickLocator = src.indexOf('const sendBtn = page.locator(ENFAX_SEND_BUTTON)')
  const clickCall = src.indexOf('await sendBtn.click(')
  assert.ok(gateIdx >= 0 && clickLocator > gateIdx && clickCall > clickLocator, 'confirmBeforeSend 분기 뒤에만 [팩스보내기] 클릭이 있다')
  assert.match(src, /process\.once\('SIGINT'/, '사람 확인 대기 중 Ctrl+C 로 취소할 수 있다')
  assert.match(src, /enfax-failure-/, '실패 스크린샷을 logs/ 에 저장한다')
  assert.match(src, /if \(isEnfaxLoginUrl\(page\.url\(\)\)\) \{\s*await page\s*\.locator\('#userPwd'\)\s*\.fill\(''\)/, '로그인 화면 스크린샷 전에는 비밀번호 칸을 비운다')
})

// ═══════════════════════════════════════════════════════════════════
// 팩스 승인 후 고객등록(registerOnly) · 제출 전 사람 확인 게이트
// ═══════════════════════════════════════════════════════════════════

/** 가짜 KB 크롬 — 실제 KB 에 접속하지 않고 화면 단계(클릭·입력·확인 띠)만 기록한다. */
function installFakeKbChrome(opts = {}) {
  const clickLog = []
  const fillLog = []
  const bannerLog = []
  // 로딩 막은 평소에 보이지 않는다
  const visible = opts.visible ?? ((selector) => !/loadingBoxDim/i.test(selector))
  const frame = {
    name: () => '',
    url: () => opts.url ?? 'https://kb.example.invalid/portal',
    locator: (selector) => {
      const loc = {
        first: () => loc,
        count: async () => (visible(selector) ? 1 : 0),
        isVisible: async () => visible(selector),
        click: async () => {
          clickLog.push(selector)
          opts.onClick?.(selector)
        },
        fill: async (value) => {
          fillLog.push([selector, value])
        }
      }
      return loc
    }
  }
  const page = {
    setDefaultTimeout: () => {},
    goto: async () => {},
    waitForTimeout: async () => {},
    bringToFront: async () => {},
    context: () => context,
    frames: () => [frame],
    evaluate: async (_fn, arg) => {
      bannerLog.push(arg)
      return undefined
    },
    waitForEvent: async () => null,
    on: () => {}
  }
  const context = {
    pages: () => [page],
    frames: () => [frame],
    on: () => {},
    close: async () => {}
  }
  globalThis.__sjKbFakeChrome = async () => context
  return { clickLog, fillLog, bannerLog, page, context, frame }
}

/** 실제 kb-flow.json 모양 — 동의서 먼저(beforeRegister) 흐름에 registerOnly 를 덮어쓰는 경우. */
const KB_FULL_FLOW = {
  version: 1,
  portalUrl: 'https://kb.example.invalid/portal',
  login: { id: '#loginId', password: '#loginPw', submit: '#loginBtn', successWait: '#mainMenu' },
  otp: { requestButton: '#otpReq', input: '#otpInput', submit: '#otpBtn' },
  openCustomerRegister: { click: '#openRegister', waitFor: '#registerForm' },
  fillCustomer: {
    fields: { name: '#custName', rrnFull: '#custRrn', phone: '#custPhone' }
  },
  downloadConsentPdf: { click: '#dlBtn', beforeRegister: true, fields: { rrnFull: '#dlRrn' } },
  submit: { click: '#submitBtn', confirm: '#submitConfirm', successWait: '#doneMsg' }
}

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

function kbWorkerCfg(overrides = {}) {
  return {
    faxMode: 'none',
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

test('CLI --register-only · REGISTER_CONFIRM_BEFORE_SUBMIT — 기본값 true(사람 확인 후 Enter)', () => {
  assert.deepEqual(parseCliArgs(['--once', '--register-only']), {
    mode: 'once',
    dryRunFlag: false,
    registerOnlyFlag: true,
    verbose: false
  })
  assert.equal(parseCliArgs(['--once']).registerOnlyFlag, false)

  const baseDir = join(bundleDir, 'worker-base-register-only')
  assert.equal(loadConfig({}, { baseDir }).registerConfirmBeforeSubmit, true, '기본은 사람 확인')
  assert.equal(loadConfig({ REGISTER_CONFIRM_BEFORE_SUBMIT: 'false' }, { baseDir }).registerConfirmBeforeSubmit, false)
  assert.equal(loadConfig({ REGISTER_CONFIRM_BEFORE_SUBMIT: '0' }, { baseDir }).registerConfirmBeforeSubmit, false)
  assert.equal(loadConfig({ REGISTER_CONFIRM_BEFORE_SUBMIT: ' TRUE ' }, { baseDir }).registerConfirmBeforeSubmit, true)
  assert.equal(loadConfig({}, { baseDir }).registerOnly, false)
  assert.equal(loadConfig({}, { baseDir, registerOnly: true }).registerOnly, true)

  assert.match(describeConfig(loadConfig({}, { baseDir })), /제출전확인=사람 확인 후 Enter/)
  assert.match(describeConfig(loadConfig({}, { baseDir, registerOnly: true })), /고객등록전용\(registerOnly\)=ON/)
})

test('registerOnly — flow.registerOnly: true 는 downloadConsentPdf 없이 검증되고 동의서·팩스 단계를 생략한다', () => {
  const registerOnlyFlow = {
    version: 1,
    registerOnly: true,
    portalUrl: 'https://kb.example.invalid/portal',
    login: { id: '#loginId', password: '#loginPw', submit: '#loginBtn' },
    otp: { input: '#otpInput', submit: '#otpBtn' },
    openCustomerRegister: { click: '#openRegister' },
    fillCustomer: { fields: { name: '#custName' } },
    submit: { click: '#submitBtn' }
  }
  const parsed = parseKbFlow(registerOnlyFlow)
  assert.equal(parsed.registerOnly, true)
  assert.equal(isRegisterOnlyRun(parsed), true)
  assert.deepEqual(registrationStepsFor(parsed), ['login', 'otp', 'openCustomerRegister', 'fillCustomer', 'submit'])
  assert.equal(registrationStepsFor(parsed).includes('downloadConsentPdf'), false, '동의서 PDF·팩스 단계 없음')

  // flow.registerOnly 가 없으면 downloadConsentPdf 셀렉터가 반드시 있어야 하고 단계에 포함된다
  const { registerOnly: _flag, ...noFlag } = registerOnlyFlow
  assert.equal(validateKbFlow(noFlag).ok, false)
  const withDl = { ...noFlag, downloadConsentPdf: { click: '#dlBtn', beforeRegister: true } }
  assert.equal(validateKbFlow(withDl).ok, true)
  assert.deepEqual(registrationStepsFor(withDl), ['login', 'otp', 'downloadConsentPdf'])
  // CLI --register-only 가 flow.registerOnly 를 대신한다
  assert.deepEqual(registrationStepsFor(withDl, { registerOnly: true }), [
    'login',
    'otp',
    'openCustomerRegister',
    'fillCustomer',
    'submit'
  ])
  // 잘못된 registerOnly 타입은 거부
  assert.equal(validateKbFlow({ ...registerOnlyFlow, registerOnly: 'yes' }).ok, false)
})

test('fetchPreConsent — consent_faxed_at 이 있어도 register_requested_at 이 있으면 register_only(진행), 없으면 faxed(건너뜀)', async () => {
  const lookupState = (state) =>
    signSj(
      tableClient({
        customer_registrations: { data: state, error: null },
        registration_pre_consents: { data: [], error: null }
      }).client
    ).fetchPreConsent({ id: 'reg-1', customerName: '홍길동' })

  const faxedOnly = await lookupState([{ consent_faxed_at: '2026-12-24T00:00:00Z', register_requested_at: null }])
  assert.equal(faxedOnly.status, 'faxed')
  assert.match(mod.consentHoldReason(faxedOnly, 'KB손해보험'), /승인을 기다리는 중/)
  assert.equal(registrationModeForLookup(faxedOnly), null)

  const requested = await lookupState([
    { consent_faxed_at: '2026-12-24T00:00:00Z', register_requested_at: '2026-12-25T01:00:00Z' }
  ])
  assert.equal(requested.status, 'register_only')
  assert.equal(mod.consentHoldReason(requested, 'KB손해보험'), null, 'register_requested_at 이 있으면 진행한다')
  assert.equal(registrationModeForLookup(requested), 'register')
  assert.equal(registrationModeForLookup(requested, { registerOnly: true }), 'register')

  // 서명만 받은 요청('ok')은 일반 실행에서는 동의서 경로, registerOnly 실행에서는 보류한다
  const signed = await lookupWith(SIGN_ROW)
  assert.equal(signed.status, 'ok')
  assert.equal(registrationModeForLookup(signed), 'consent')
  assert.equal(registrationModeForLookup(signed, { registerOnly: true }), null)
  assert.match(mod.consentHoldReason(signed, 'KB손해보험', { registerOnly: true }), /registerOnly/)
})

test('registerOnly 경로 — 동의서 PDF·팩스를 생략하고 openCustomerRegister → fillCustomer → (Enter 확인) → submit', async () => {
  const order = []
  const fake = installFakeKbChrome({ onClick: (sel) => sel === '#submitBtn' && order.push('submit-click') })
  const logger = createLogger({ prefix: 'T' })
  const res = await runRegistrationSession({
    insurer: KB_TEST_INSURER,
    flow: KB_FULL_FLOW,
    flowFileName: 'kb-flow.json',
    config: kbWorkerCfg({ registerConfirmBeforeSubmit: true }),
    registerOnly: true,
    customer: KB_TEST_CUSTOMER,
    otpProvider: async () => '123456',
    logger,
    beforeSubmit: async () => {
      order.push('beforeSubmit')
      return true
    },
    confirmSubmit: async () => {
      order.push('confirm')
      return true
    }
  })

  assert.equal(res.registerOnly, true)
  assert.equal(res.consentOnly, false)
  assert.equal(res.rawPdfPath, '', '동의서 PDF 를 만들지 않는다')
  assert.equal(res.submitted, true)
  assert.equal(res.submitSkipped, false)
  assert.deepEqual(res.stepsDone, ['login', 'otp', 'openCustomerRegister', 'fillCustomer', 'submit'])
  assert.deepEqual([...res.filledFields].sort(), ['name', 'phone', 'rrnFull'].sort())
  assert.equal(fake.clickLog.includes('#dlBtn'), false, '동의서 출력 버튼(#dlBtn)을 누르지 않는다')
  assert.equal(fake.clickLog.includes('#loginBtn'), true)
  assert.equal(fake.clickLog.includes('#openRegister'), true)
  assert.equal(fake.clickLog.includes('#submitBtn'), true)
  assert.equal(order.includes('beforeSubmit'), false, '동의서 채움·검증(beforeSubmit)도 하지 않는다')
  // 사람 확인(confirm)이 최종 제출 클릭보다 먼저다
  assert.deepEqual(order, ['confirm', 'submit-click'])
  assert.ok(
    fake.bannerLog.some((b) => b && typeof b === 'object' && String(b.msg ?? '').includes(REGISTER_CONFIRM_PROMPT)),
    'KB 창에 확인 안내 띠를 띄운다'
  )
  assert.ok(logger.lines.join('\n').includes('확인 후 Enter (취소: Ctrl+C)'), 'cmd 창에도 같은 문구를 남긴다')
})

test('registerOnly + DRY_RUN=true — 사람 확인 없이 최종 제출을 절대 클릭하지 않는다', async () => {
  const fake = installFakeKbChrome()
  let confirmCalled = 0
  const res = await runRegistrationSession({
    insurer: KB_TEST_INSURER,
    flow: KB_FULL_FLOW,
    flowFileName: 'kb-flow.json',
    config: kbWorkerCfg({ dryRun: true, registerConfirmBeforeSubmit: true }),
    registerOnly: true,
    customer: KB_TEST_CUSTOMER,
    otpProvider: async () => '123456',
    logger: createLogger({ prefix: 'T' }),
    confirmSubmit: async () => {
      confirmCalled += 1
      return true
    }
  })
  assert.equal(res.submitted, false)
  assert.equal(res.submitSkipped, true)
  assert.equal(res.stepsDone.includes('submit'), false)
  assert.equal(fake.clickLog.includes('#submitBtn'), false, 'DRY_RUN 에서는 submit.click 을 누르지 않는다')
  assert.equal(confirmCalled, 0, 'DRY_RUN 에서는 확인 대기조차 하지 않는다')
})

test('사람 확인 게이트 — 취소(Enter 대신 Ctrl+C·false)면 제출하지 않고 상태를 유지한다', async () => {
  const fake = installFakeKbChrome()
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
        confirmSubmit: async () => false
      }),
    /사람 확인이 취소/
  )
  assert.equal(fake.clickLog.includes('#submitBtn'), false, '확인을 취소하면 제출하지 않는다')
})

test('확인 후 Enter — Enter 를 누를 때까지 멈춰 있고, 입력이 끊기면 false(제출 안 함)', async () => {
  const { PassThrough } = await import('node:stream')
  const input = new PassThrough()
  const output = new PassThrough()
  let out = ''
  output.on('data', (d) => {
    out += String(d)
  })
  let resolved = null
  const waiting = waitForEnterConfirmation(REGISTER_CONFIRM_PROMPT, input, output).then((v) => {
    resolved = v
    return v
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(resolved, null, 'Enter 전에는 멈춰 있다')
  assert.match(out, /확인 후 Enter \(취소: Ctrl\+C\)/)
  input.write('\n')
  assert.equal(await waiting, true, 'Enter 를 누르면 진행한다')

  const input2 = new PassThrough()
  const waiting2 = waitForEnterConfirmation(REGISTER_CONFIRM_PROMPT, input2, new PassThrough())
  input2.end()
  assert.equal(await waiting2, false, '입력이 끊기면(터미널 아님) 사람 확인이 아니므로 제출하지 않는다')
})

test('팩스 승인 후 고객등록 — 확인 후 Enter → 제출 → markRegistrationDone(고객 보험사 병합 + done)', async () => {
  const order = []
  installFakeKbChrome({ onClick: (sel) => sel === '#submitBtn' && order.push('submit-click') })
  const logger = createLogger({ prefix: 'T' })
  const calls = { done: [], note: [], faxed: [] }
  const sj = {
    waitForFreshOtp: async () => ({ code: '123456' }),
    markRegistrationDone: async (reg, note, key) => {
      calls.done.push({ regId: reg.id, note, key })
      order.push('markRegistrationDone')
      return { ok: true, rowDone: true }
    },
    markRegistrationNote: async (id, note) => {
      calls.note.push({ id, note })
      return { ok: true }
    },
    markConsentFaxed: async () => {
      calls.faxed.push(1)
      return { ok: true }
    }
  }
  const summaries = []
  const ctx = {
    cfg: kbWorkerCfg({ registerConfirmBeforeSubmit: true }),
    logger,
    sj,
    lease: { confirm: async () => true },
    queue: {},
    targets: [],
    confirmSubmit: async () => {
      order.push('confirm')
      return true
    }
  }
  const reg = {
    id: 'reg-1',
    staffId: 'staff-1',
    customerId: 'cust-1',
    customerName: '홍길동',
    insurers: ['KB손해보험'],
    status: 'requested',
    requestedAt: '2026-12-24T01:00:00Z',
    consentFaxedAt: '2026-12-24T02:00:00Z',
    registerRequestedAt: '2026-12-25T01:00:00Z'
  }
  await processRegistration(
    ctx,
    { insurer: { ...KB_TEST_INSURER, slots: [], autoFax: true, target: '0505-136-4943' }, flow: KB_FULL_FLOW, flowFileName: 'kb-flow.json' },
    reg,
    { status: 'register_only' },
    (s) => summaries.push(s)
  )

  assert.equal(calls.done.length, 1, 'markRegistrationDone 을 호출한다')
  assert.equal(calls.done[0].regId, 'reg-1')
  assert.equal(calls.done[0].key, 'kb손해')
  assert.match(calls.done[0].note, /registerOnly/)
  assert.equal(calls.faxed.length, 0, '팩스 접수 표시·발송을 하지 않는다')
  assert.equal(calls.note.length, 0)
  assert.deepEqual(order, ['confirm', 'submit-click', 'markRegistrationDone'])
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].registerOnly, true)
  assert.equal(summaries[0].faxStatus, 'skipped_register_only')
  assert.equal(summaries[0].submitted, true)
  assert.equal(summaries[0].rowDone, true)
})

test('팩스 승인 후 고객등록 — 사람 확인 취소/실패면 markRegistrationNote 만 남기고 상태 유지(완료 처리 안 함)', async () => {
  installFakeKbChrome()
  const logger = createLogger({ prefix: 'T' })
  const calls = { done: [], note: [] }
  const sj = {
    waitForFreshOtp: async () => ({ code: '123456' }),
    markRegistrationDone: async () => {
      calls.done.push(1)
      return { ok: true, rowDone: true }
    },
    markRegistrationNote: async (id, note) => {
      calls.note.push({ id, note })
      return { ok: true }
    },
    markConsentFaxed: async () => ({ ok: true })
  }
  const summaries = []
  const ctx = {
    cfg: kbWorkerCfg({ registerConfirmBeforeSubmit: true }),
    logger,
    sj,
    lease: { confirm: async () => true },
    queue: {},
    targets: [],
    confirmSubmit: async () => false
  }
  const reg = {
    id: 'reg-2',
    staffId: 'staff-1',
    customerId: 'cust-1',
    customerName: '홍길동',
    insurers: ['KB손해보험'],
    status: 'requested',
    requestedAt: '2026-12-24T01:00:00Z'
  }
  await processRegistration(
    ctx,
    { insurer: { ...KB_TEST_INSURER, slots: [], autoFax: true, target: '0505-136-4943' }, flow: KB_FULL_FLOW, flowFileName: 'kb-flow.json' },
    reg,
    { status: 'register_only' },
    (s) => summaries.push(s)
  )
  assert.equal(calls.done.length, 0, '완료 처리하지 않는다')
  assert.equal(calls.note.length, 1, '실패 메모만 남긴다')
  assert.equal(calls.note[0].id, 'reg-2')
  assert.match(calls.note[0].note, /처리 실패/)
  assert.equal(summaries[0].submitted, false)
  assert.ok(summaries[0].error)
  // 로그·메모에 주민번호가 평문으로 남지 않는다
  assert.equal(logger.lines.join('\n').includes(KB_TEST_CUSTOMER.rrn), false)
  assert.equal(calls.note[0].note.includes(KB_TEST_CUSTOMER.rrn), false)
})

test('팩스 승인 후 고객등록 UI — [KB 승인됨 · 고객등록 진행] 버튼 · 확인 모달 · 고객등록 진행 대기 중 배지 (소스 불변식)', async () => {
  const pre = await readFile(resolve(root, 'src/renderer/src/components/customer/KbPreConsentStatus.tsx'), 'utf8')
  assert.match(pre, /KB 승인됨 · 고객등록 진행/)
  assert.match(pre, /고객등록 진행 대기 중/)
  assert.match(pre, /window\.confirm\(/)
  assert.match(pre, /requestRegistrationAfterFax/)
  assert.match(pre, /allowPostFaxRegister/)
  assert.match(pre, /status\.registerRequestedAt && !registerStop \? \(/, '이미 요청됐으면 버튼 대신 배지 — 워커가 멈췄으면 다시 버튼')

  const panel = await readFile(resolve(root, 'src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx'), 'utf8')
  assert.match(panel, /allowPostFaxRegister/)
  const admin = await readFile(resolve(root, 'src/renderer/src/pages/RegistrationAdminPage.tsx'), 'utf8')
  assert.match(admin, /<KbRegistrationConsentPanel reg=\{r\} allowPostFaxRegister \/>/)
  assert.match(admin, /고객등록 진행 대기 중/)
  const desk = await readFile(resolve(root, 'src/renderer/src/pages/BackOfficeDeskPage.tsx'), 'utf8')
  assert.match(desk, /<KbRegistrationConsentPanel reg=\{r\} allowPostFaxRegister=\{canProcess\} \/>/)
  assert.match(desk, /고객등록 진행 대기 중/)

  const svc = await readFile(resolve(root, 'src/renderer/src/services/commercial/registrationService.ts'), 'utf8')
  assert.match(svc, /registration_worker_mark_register_requested/)
  assert.match(svc, /register_requested_at: null/, '되돌리기 시 진행 요청을 지워 다시 등록되지 않게 한다')
  const svc2 = await readFile(resolve(root, 'src/renderer/src/services/commercial/registrationPreConsentService.ts'), 'utf8')
  assert.match(svc2, /register_requested_at/)
  const sql = await readFile(resolve(root, 'supabase/migrations/20261225_kb_register_requested_at.sql'), 'utf8')
  assert.match(sql, /add column if not exists register_requested_at timestamptz/)
  assert.match(sql, /registration_worker_mark_register_requested/)
  assert.match(sql, /coalesce\(r\.register_requested_at, now\(\)\)/)
  assert.match(sql, /r\.consent_faxed_at is not null/)
})

test('fetchPreConsent — 부분 완료(kb_registered_at) 요청은 kb_registered 로 보류해 같은 고객을 다시 등록하지 않는다', async () => {
  const doneState = [
    {
      consent_faxed_at: '2026-12-24T00:00:00Z',
      register_requested_at: '2026-12-25T01:00:00Z',
      kb_registered_at: '2026-12-25T02:00:00Z'
    }
  ]
  const lookup = await signSj(
    tableClient({
      customer_registrations: { data: doneState, error: null },
      registration_pre_consents: { data: [], error: null }
    }).client
  ).fetchPreConsent({ id: 'reg-1', customerName: '홍길동' }, 'kb손해')

  assert.equal(lookup.status, 'kb_registered')
  assert.equal(mod.registrationModeForLookup(lookup), null, '다시 고객등록을 돌리지 않는다')
  assert.equal(mod.registrationModeForLookup(lookup, { registerOnly: true }), null)
  const why = mod.consentHoldReason(lookup, 'KB손해보험')
  assert.match(why, /이미 끝났습니다/)
  assert.match(why, /다른 보험사.*\[완료\]/)

  // kb_registered_at 이 아직 없는 DB(42703)여도 기존처럼 register_only 로 동작한다
  let calls = 0
  const fallbackClient = {
    from: () => {
      const chain = {
        select(cols) {
          this.cols = cols
          return chain
        },
        eq() {
          return chain
        },
        limit() {
          return chain
        },
        then(ok) {
          calls += 1
          const first = calls === 1
          return ok(
            first
              ? { data: null, error: { code: '42703', message: 'column kb_registered_at does not exist' } }
              : { data: [{ consent_faxed_at: '2026-12-24T00:00:00Z', register_requested_at: '2026-12-25T01:00:00Z' }], error: null }
          )
        }
      }
      return chain
    }
  }
  const fb = await signSj(fallbackClient).fetchPreConsent({ id: 'reg-1', customerName: '홍길동' }, 'kb손해')
  assert.equal(fb.status, 'register_only', 'kb_registered_at 컬럼이 없으면 register_requested_at 이 있는 컬럼만 다시 읽는다')
  assert.equal(calls, 2)
})

test('markRegistrationDone — 다른 보험사가 섞이면 부분 완료 RPC로 이 보험사만 기록(고객 병합·재실행 방지)', async () => {
  const rpcCalls = []
  let rpcData = true
  const client = {
    rpc: async (fn, args) => {
      rpcCalls.push([fn, args])
      return { data: rpcData ? true : false, error: null }
    },
    from: () => {
      throw new Error('부분 완료 RPC 가 있으면 표를 직접 쓰지 않는다')
    },
    auth: { getSession: async () => ({ data: { session: { user: { id: 'staff-a' }, access_token: 't' } } }) },
    storage: { from: () => ({}) }
  }
  const sj = createSjClient({ client, dryRun: false, staffId: 'staff-a', functionsUrl: 'http://x', anonKey: 'k' })
  const mixed = {
    id: 'reg-2',
    staffId: 'staff-a',
    customerId: 'cust-1',
    customerName: '홍길동',
    insurers: ['KB손해보험', '삼성화재'],
    status: 'requested',
    requestedAt: ''
  }
  const r = await sj.markRegistrationDone(mixed, '[KB자동화] KB손해보험 고객등록 완료', 'kb손해')
  assert.equal(r.ok, true)
  assert.equal(r.rowDone, false)
  assert.deepEqual(r.otherInsurers, ['삼성화재'])
  assert.deepEqual(rpcCalls.at(-1), [
    'registration_worker_mark_partial_done',
    {
      p_registration_id: 'reg-2',
      p_note: '[KB자동화] KB손해보험 등록 완료 — 단, 같은 요청의 다른 보험사(삼성화재)는 별도 처리 필요',
      p_insurer_name: 'KB손해보험'
    }
  ])

  // RPC 가 false(남의 요청·이미 완료) → 조용한 성공이 아니라 실패
  rpcData = false
  const denied = await sj.markRegistrationDone(mixed, 'x', 'kb손해')
  assert.equal(denied.ok, false)
  assert.equal(denied.rowDone, false)
  assert.match(denied.error, /부분 완료 처리 실패/)

  // 부분 완료 SQL 이 아직 없는 DB(42883) → 예전처럼 완료 메모만 남긴다
  const noteOps = []
  const legacy = createSjClient({
    client: {
      rpc: async () => ({ data: null, error: { code: '42883', message: 'Could not find the function' } }),
      from: (table) => {
        const chain = {
          select() { return chain },
          update(patch) { noteOps.push([table, patch]); return chain },
          eq() { return chain },
          then(ok) { return ok({ data: [{ id: 'reg-2' }], error: null }) }
        }
        return chain
      }
    },
    dryRun: false,
    staffId: 'staff-a',
    functionsUrl: 'http://x',
    anonKey: 'k'
  })
  const fb = await legacy.markRegistrationDone(mixed, '[KB자동화] KB손해보험 고객등록 완료', 'kb손해')
  assert.equal(fb.ok, true)
  assert.equal(fb.rowDone, false)
  assert.ok(noteOps.some(([t, patch]) => t === 'customer_registrations' && /삼성화재/.test(patch.note)))
})

test('부분 완료 SQL — kb_registered_at 컬럼 · 부분 완료 RPC · 상태 조회에 kb_registered_at', async () => {
  const sql = await readFile(resolve(root, 'supabase/migrations/20261225_kb_register_requested_at_partial.sql'), 'utf8')
  assert.match(sql, /add column if not exists kb_registered_at timestamptz/)
  assert.match(sql, /create or replace function public\.registration_worker_mark_partial_done/)
  assert.match(sql, /set kb_registered_at = coalesce\(r\.kb_registered_at, now\(\)\)/)
  assert.match(sql, /register_requested_at = null/)
  assert.match(sql, /r\.status = 'requested'/)
  assert.match(sql, /registered_insurers/)
  assert.match(sql, /registration_pre_consent_status/)
  assert.match(sql, /kb_registered_at timestamptz/)
  const panel = await readFile(resolve(root, 'src/renderer/src/components/customer/KbPreConsentStatus.tsx'), 'utf8')
  assert.match(panel, /kbRegisteredAt/)
})

test('start-kb-worker.bat — 설정 오류(코드 2)는 다시 켜지 않고, 로거가 가린 ERROR 줄만 보여 준다', async () => {
  const bat = await readFile(join(root, 'workers/kb-automation/start-kb-worker.bat'), 'utf8')
  assert.equal(bat.replace(/\r\n/g, '').includes('\n'), false, 'cmd 라벨 검색 때문에 CRLF 를 지킨다')

  const stopAt = bat.indexOf('if "%RC%"=="2" goto :config_error')
  assert.ok(stopAt > bat.indexOf('--watch >> "%LOG_FILE%"'))
  assert.ok(stopAt < bat.indexOf('goto :run_loop'), '재시작보다 먼저 확인한다')
  const pauseBlock = bat.slice(bat.indexOf('\r\n:config_error\r\n'))
  assert.equal(pauseBlock.includes('goto :run_loop'), false)
  assert.ok(pauseBlock.includes('pause >nul'))

  // 배치가 고르는 줄 모양이 실제 로거 출력과 맞아야 이유가 보인다.
  const mask = new RegExp(bat.match(/\$mask='([^']+)'/)[1])
  const lines = []
  const logger = createLogger({ prefix: 'KB', sink: (l) => lines.push(l) })
  logger.error('설정 오류: 예시')
  logger.info('안내')
  assert.equal(lines[0].replace(mask, ''), '설정 오류: 예시')
  assert.equal(mask.test(lines[1]), false)
  assert.equal(mask.test('[KB] 로거를 거치지 않은 줄'), false)
})
