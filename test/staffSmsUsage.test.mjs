/**
 * 회원별 SMS/LMS 사용량·월 예상 비용 원장 테스트.
 * 실행: node --test test/staffSmsUsage.test.mjs
 *
 * 검증 범위:
 *  1) 공용 규칙(src/shared/insurance/smsUsage.ts): 단가(기본 SMS 20원/LMS 50원·env 덮어쓰기),
 *     한국 시간 월 경계(YYYY-MM), 원장 행 만들기(마스킹 번호만·번호 원문 없음), 경고 문구,
 *     월별 집계(회원별 건수·합계·예상 금액·마지막 발송일), 금액 계산
 *  2) 엣지 함수 send-hira-link-sms 실제 실행(esbuild 번들 + 가짜 supabase/솔라피 fetch — 외부 API 안 부름):
 *     발송 성공 뒤 staff_sms_usage_logs 1행 service_role insert, env 단가 덮어쓰기,
 *     best-effort(표 미적용·insert 오류·throw 여도 200 성공 유지 + 깨끗한 경고 한 줄),
 *     솔라피 실패 때는 기록하지 않음, 기록 행에 번호 원문·토큰·고객 이름 없음
 *  3) 서비스(smsUsageService) — 표 미적용(PGRST205/42P01)이면 configured:false, 다른 오류도 던지지 않음,
 *     mine 조건(staff_id=본인), 이름 조회
 *  4) 화면(SmsUsagePanel·MySmsUsageLineView) 정적 렌더 — KPI·표 컬럼·각주 문구·빈 상태·미적용 배너·오류 배너
 *  5) 소스 불변식 — 관리 메뉴·라우트·권한, 표 없는 환경에서도 크래시 없음
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-staff-sms-usage-'))

// ── 1) 공용 규칙 ────────────────────────────────────────────────────────────────
const sharedBundle = await build({
  stdin: {
    contents: `export * as sms from './src/shared/insurance/smsUsage.ts'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const sharedFile = join(dir, 'shared.mjs')
await writeFile(sharedFile, sharedBundle.outputFiles[0].text, 'utf8')
const { sms: S } = await import(pathToFileURL(sharedFile).href)

const STAFF_A = '11111111-2222-4333-8444-555555555555'
const STAFF_B = '22222222-3333-4444-8555-666666666666'

test('단가 — 기본 SMS 20원 / LMS 50원, env 덮어쓰기(잘못된 값은 기본값)', () => {
  assert.deepEqual({ ...S.SMS_UNIT_COST_DEFAULT }, { SMS: 20, LMS: 50 })
  assert.deepEqual(S.resolveSmsUnitCosts({}), { SMS: 20, LMS: 50 })
  assert.deepEqual(S.resolveSmsUnitCosts({ sms: '35', lms: ' 77 ' }), { SMS: 35, LMS: 77 })
  assert.deepEqual(S.resolveSmsUnitCosts({ sms: '0', lms: '0' }), { SMS: 0, LMS: 0 }, '0원도 유효한 설정')
  assert.deepEqual(S.resolveSmsUnitCosts({ sms: 'abc', lms: '-10' }), { SMS: 20, LMS: 50 })
  assert.deepEqual(S.resolveSmsUnitCosts({ sms: '10.5', lms: '99999999' }), { SMS: 20, LMS: 50 })
  assert.equal(S.smsUnitCostFor('SMS'), 20)
  assert.equal(S.smsUnitCostFor('LMS'), 50)
  assert.equal(S.smsUnitCostFor('LMS', { SMS: 30, LMS: 60 }), 60)
  assert.equal(S.SMS_UNIT_COST_ENV_KEYS.SMS, 'SOLAPI_SMS_UNIT_COST')
  assert.equal(S.SMS_UNIT_COST_ENV_KEYS.LMS, 'SOLAPI_LMS_UNIT_COST')
})

test('각주 문구 — 브리프 문구 그대로 (단가가 바뀌면 숫자만 바뀐다)', () => {
  assert.equal(
    S.SMS_USAGE_FOOTNOTE,
    '예상 금액은 단가 설정(SMS 20원 / LMS 50원) 기준 참고치이며, 실제 청구는 솔라피 정산 내역 기준입니다.'
  )
  assert.equal(S.smsUsageFootnote({ SMS: 15, LMS: 45 }), '예상 금액은 단가 설정(SMS 15원 / LMS 45원) 기준 참고치이며, 실제 청구는 솔라피 정산 내역 기준입니다.')
})

test('한국 시간 월 경계 — UTC 15:00 = 다음 날 00:00 KST', () => {
  assert.equal(S.smsMonthKeyKst('2026-12-31T14:59:59Z'), '2026-12')
  assert.equal(S.smsMonthKeyKst('2026-12-31T15:00:00Z'), '2027-01')
  assert.equal(S.smsMonthKeyKst('2026-11-30T15:00:00Z'), '2026-12')
  assert.equal(S.smsMonthKeyKst('2026-12-01T00:00:00+09:00'), '2026-12')
  assert.match(S.smsMonthKeyKst('not-a-date'), /^\d{4}-\d{2}$/)
  assert.equal(S.smsMonthKeyKst(new Date('2026-06-30T15:00:00Z')), '2026-07')

  const dec = S.smsMonthRangeKst('2026-12')
  assert.equal(dec.startIso, '2026-11-30T15:00:00.000Z', '12월 1일 00:00 KST')
  assert.equal(dec.endIso, '2026-12-31T15:00:00.000Z', '1월 1일 00:00 KST')
  assert.equal(S.smsMonthRangeKst('2026-12-01T00:00:00Z') === null, true)
  assert.equal(S.smsMonthRangeKst('2026-13'), null)
  assert.equal(S.smsMonthRangeKst('2026-00'), null)
  assert.equal(S.smsMonthRangeKst('2026-1'), null)
  assert.equal(S.isValidSmsMonth('2026-07'), true)
  assert.equal(S.isValidSmsMonth('1999-07'), false)

  assert.equal(S.formatSmsKstDateTime('2026-12-31T15:00:00Z'), '2027-01-01 00:00')
  assert.equal(S.formatSmsKstDateTime('2026-12-27T04:05:00Z'), '2026-12-27 13:05')
  assert.equal(S.formatSmsKstDateTime('nope'), '—')
  assert.equal(S.formatSmsWon(1234567), '1,234,567원')
  assert.equal(S.formatSmsWon(0), '0원')
  assert.equal(S.smsMonthLabel('2026-12'), '2026년 12월')
})

test('원장 행 만들기 — 번호는 마스킹(010-****-5678)만, 단가 스냅샷, 잘못된 값이면 null', () => {
  const row = S.buildStaffSmsUsageLog({
    staffId: STAFF_A,
    kind: 'hyphen_auth',
    msgType: 'LMS',
    toPhone: '010-1234-5678',
    providerMessageId: 'msg-1'
  })
  assert.deepEqual(row, {
    staff_id: STAFF_A,
    kind: 'hyphen_auth',
    msg_type: 'LMS',
    unit_cost: 50,
    masked_phone: '010-****-5678',
    provider_message_id: 'msg-1'
  })
  const raw = JSON.stringify(row)
  assert.ok(!raw.includes('01012345678') && !raw.includes('1234-5678'), '번호 원문이 어디에도 없어야 한다')

  const smsRow = S.buildStaffSmsUsageLog({
    staffId: STAFF_A,
    kind: 'pdf_upload',
    msgType: 'SMS',
    toPhone: '01098765432',
    providerMessageId: null,
    costs: { SMS: 33, LMS: 77 }
  })
  assert.equal(smsRow.unit_cost, 33)
  assert.equal(smsRow.masked_phone, '010-****-5432')
  assert.equal(smsRow.provider_message_id, null)
  const lmsRow = S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'pdf_upload', msgType: 'LMS', toPhone: '01098765432', costs: { SMS: 33, LMS: 77 } })
  assert.equal(lmsRow.unit_cost, 77)

  // 긴 접수번호는 128자로 자른다
  assert.equal(S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'hyphen_auth', msgType: 'LMS', toPhone: '01012345678', providerMessageId: 'x'.repeat(300) }).provider_message_id.length, 128)

  // 잘못된 값 → null (기록 건너뜀)
  assert.equal(S.buildStaffSmsUsageLog({ staffId: 'not-a-uuid', kind: 'hyphen_auth', msgType: 'LMS', toPhone: '01012345678' }), null)
  assert.equal(S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'phishing', msgType: 'LMS', toPhone: '01012345678' }), null)
  assert.equal(S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'hyphen_auth', msgType: 'MMS', toPhone: '01012345678' }), null)
  assert.equal(S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'hyphen_auth', msgType: 'LMS', toPhone: '' }), null)
  assert.equal(S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'hyphen_auth', msgType: 'LMS', toPhone: '02-123-4567' }), null)
  assert.match(S.buildStaffSmsUsageLog({ staffId: STAFF_A, kind: 'hyphen_auth', msgType: 'LMS', toPhone: '01012345678' }).masked_phone, S.MASKED_PHONE_RE)
})

test('표 미적용 판별·경고 — 표 이름과 코드만, 번호·메시지 원문 없음', () => {
  assert.equal(S.isSmsUsageTableMissing({ code: '42P01', message: 'relation "public.staff_sms_usage_logs" does not exist' }), true)
  assert.equal(S.isSmsUsageTableMissing({ code: 'PGRST205', message: "Could not find the table 'public.staff_sms_usage_logs' in the schema cache" }), true)
  assert.equal(S.isSmsUsageTableMissing({ message: 'relation "x" does not exist' }), true)
  assert.equal(S.isSmsUsageTableMissing({ code: '23505', message: 'duplicate key' }), false)
  assert.equal(S.isSmsUsageTableMissing(null), false)

  const w = S.smsUsageLogWarning({ code: '42P01', message: 'relation "public.staff_sms_usage_logs" does not exist' })
  assert.equal(w.table, 'staff_sms_usage_logs')
  assert.equal(w.code, '42P01')
  assert.equal(w.missingTable, true)
  assert.match(w.note, /20261227_staff_sms_usage_logs\.sql/)
  const w2 = S.smsUsageLogWarning({ code: 'PGRST301' })
  assert.equal(w2.missingTable, false)
  assert.ok(!JSON.stringify(w2).includes('PGRST301 PGRST301'))
})

test('월별 집계 — 회원별 SMS/LMS 건수·합계·예상 금액·마지막 발송일 (단가 스냅샷 사용)', () => {
  const rows = [
    { staff_id: STAFF_A, msg_type: 'SMS', unit_cost: 20, created_at: '2026-12-01T00:10:00Z' },
    { staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-05T03:00:00Z' },
    { staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-20T09:30:00Z' },
    { staff_id: STAFF_B, msg_type: 'LMS', unit_cost: 70, created_at: '2026-12-02T00:00:00Z' }, // env 로 바꾼 스냅샷
    { staff_id: STAFF_B, msg_type: 'LMS', created_at: '2026-12-03T00:00:00Z' }, // 단가 없음 → 현재 단가 fallback 50
    { staff_id: STAFF_B, msg_type: 'MMS', unit_cost: 999, created_at: '2026-12-03T00:00:00Z' }, // 알 수 없는 종류 무시
    { staff_id: '', msg_type: 'SMS', unit_cost: 20, created_at: '2026-12-03T00:00:00Z' }
  ]
  const agg = S.aggregateStaffSmsUsage(rows, { names: { [STAFF_A]: '김가상', [STAFF_B]: '이더미' }, costs: { SMS: 30, LMS: 60 } })
  assert.equal(agg.rows.length, 2)
  assert.equal(agg.totals.sms, 1)
  assert.equal(agg.totals.lms, 4)
  assert.equal(agg.totals.total, 5)
  assert.equal(agg.totals.staffCount, 2)
  // 금액: A = 20 + 50 + 50 = 120 / B = 70 + 60(fallback) = 130
  assert.equal(agg.rows[0].staffName, '이더미')
  assert.equal(agg.rows[0].cost, 130)
  assert.equal(agg.rows[0].sms, 0)
  assert.equal(agg.rows[0].lms, 2)
  assert.equal(agg.rows[0].total, 2)
  assert.equal(agg.rows[0].lastSentAt, '2026-12-03T00:00:00Z')
  assert.equal(agg.rows[1].staffName, '김가상')
  assert.equal(agg.rows[1].sms, 1)
  assert.equal(agg.rows[1].lms, 2)
  assert.equal(agg.rows[1].total, 3)
  assert.equal(agg.rows[1].cost, 120)
  assert.equal(agg.rows[1].lastSentAt, '2026-12-20T09:30:00Z')
  assert.equal(agg.totals.cost, 250)

  // 빈 입력
  const empty = S.aggregateStaffSmsUsage([], {})
  assert.deepEqual(empty.rows, [])
  assert.deepEqual(empty.totals, { sms: 0, lms: 0, total: 0, cost: 0, staffCount: 0 })

  // 이름 없으면 '이름 없음' (행에 staff_name 이 있으면 그걸 쓴다)
  const noName = S.aggregateStaffSmsUsage([{ staff_id: STAFF_A, msg_type: 'SMS', unit_cost: 20, created_at: '2026-12-01T00:00:00Z' }])
  assert.equal(noName.rows[0].staffName, '이름 없음')
  const rowName = S.aggregateStaffSmsUsage([{ staff_id: STAFF_A, staff_name: '박가상', msg_type: 'SMS', unit_cost: 20, created_at: '2026-12-01T00:00:00Z' }])
  assert.equal(rowName.rows[0].staffName, '박가상')
})

test('원장 단가 추정 — 종류별 가장 최근 행의 unit_cost 스냅샷 → 각주 숫자', () => {
  const rows = [
    { msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-01T00:00:00Z' },
    { msg_type: 'LMS', unit_cost: 80, created_at: '2026-12-10T00:00:00Z' },
    { msg_type: 'SMS', unit_cost: 25, created_at: '2026-12-05T00:00:00Z' }
  ]
  assert.deepEqual(S.inferSmsUnitCostsFromLedger(rows), { SMS: 25, LMS: 80 })
  assert.deepEqual(S.inferSmsUnitCostsFromLedger([]), { SMS: 20, LMS: 50 })
  assert.deepEqual(S.inferSmsUnitCostsFromLedger([{ msg_type: 'LMS', unit_cost: 'bad', created_at: '2026-12-01T00:00:00Z' }]), { SMS: 20, LMS: 50 })
  assert.equal(S.smsUsageFootnote(S.inferSmsUnitCostsFromLedger(rows)), '예상 금액은 단가 설정(SMS 25원 / LMS 80원) 기준 참고치이며, 실제 청구는 솔라피 정산 내역 기준입니다.')
})

// ── 2) 엣지 함수 실제 실행 ──────────────────────────────────────────────────────
const RID = '11111111-2222-4333-8444-555555555555'
const TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4'
const AUTH_URL = `https://sj-invest.pages.dev/?hira-auth=1&r=${RID}&t=${TOKEN}`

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

let usageInserts = []

function makeBackend(opts = {}) {
  class Query {
    constructor(table) {
      this.table = table
      this.filters = []
      this.single = false
      this.insertRow = undefined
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
    insert(row) {
      if (this.table === 'staff_sms_usage_logs' && opts.throwOnUsageInsert) throw new Error('insert exploded')
      this.insertRow = row
      return this
    }
    run() {
      if (this.table === 'staff_sms_usage_logs') {
        if (this.insertRow) usageInserts.push(this.insertRow)
        return { data: null, error: opts.usageInsertError ?? null }
      }
      if (this.table === 'profiles') {
        const raw = opts.profile === undefined ? { role: 'fc', status: 'active' } : opts.profile
        const profile = raw ? { id: opts.callerId ?? STAFF_A, ...raw } : null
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
  const caller = { auth: { getUser: async () => ({ data: { user: { id: opts.callerId ?? STAFF_A } } }) } }
  globalThis.__edgeCreateClient = (_url, key) => (key === 'service-key' ? admin : caller)
}

function edgeRequest(body) {
  return new Request('https://edge.test/send-hira-link-sms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff-jwt' },
    body: JSON.stringify(body)
  })
}

function installFetch(mode = 'ok') {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null })
    if (mode === 'group-id') return { ok: true, status: 200, json: async () => ({ groupId: 'grp-9', statusCode: '2000' }) }
    if (mode === '500') return { ok: false, status: 500, json: async () => ({ errorMessage: 'internal error' }) }
    return { ok: true, status: 200, json: async () => ({ messageId: 'msg-1', groupId: 'grp-1', statusCode: '2000' }) }
  }
  return calls
}

async function captureLogs(fn) {
  const logs = []
  const orig = { log: console.log, error: console.error, warn: console.warn }
  const push = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  console.log = push
  console.error = push
  console.warn = push
  try {
    const result = await fn()
    return { result, logs }
  } finally {
    console.log = orig.log
    console.error = orig.error
    console.warn = orig.warn
  }
}

function resetEnv() {
  for (const k of Object.keys(EDGE_ENV)) delete EDGE_ENV[k]
  Object.assign(EDGE_ENV, BASE_ENV)
}

test('엣지 — 발송 성공 뒤 staff_sms_usage_logs 1행 insert (마스킹 번호·LMS 50원·접수번호), 응답은 그대로 200', async () => {
  resetEnv()
  usageInserts = []
  makeBackend()
  const calls = installFetch('ok')
  const { result: res, logs } = await captureLogs(() =>
    edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL, customerName: '홍길동' }))
  )
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(usageInserts.length, 1, '발송 성공 1건 = 원장 1행')
  assert.deepEqual(usageInserts[0], {
    staff_id: STAFF_A,
    kind: 'hyphen_auth',
    msg_type: 'LMS',
    unit_cost: 50,
    masked_phone: '010-****-5678',
    provider_message_id: 'msg-1'
  })
  const logged = logs.join('\n')
  assert.ok(!logged.includes('usage_log_failed'), '정상 기록이면 경고 없음')
  assert.ok(!logged.includes('01012345678') && !logged.includes('1234-5678'), '로그에 번호 원문 없음')
  assert.ok(!logged.includes(TOKEN) && !logged.includes('홍길동'), '로그에 토큰·고객 이름 없음')
  const inserted = JSON.stringify(usageInserts)
  assert.ok(!inserted.includes('01012345678') && !inserted.includes('1234-5678'))
  assert.ok(!inserted.includes(TOKEN) && !inserted.includes('홍길동'))
})

test('엣지 — env 단가(SOLAPI_SMS_UNIT_COST · SOLAPI_LMS_UNIT_COST)로 unit_cost 스냅샷, 잘못된 값은 기본값', async () => {
  resetEnv()
  EDGE_ENV.SOLAPI_SMS_UNIT_COST = '33'
  EDGE_ENV.SOLAPI_LMS_UNIT_COST = '77'
  usageInserts = []
  makeBackend()
  installFetch('ok')
  await edgeHandler(edgeRequest({ toPhone: '01012345678', url: AUTH_URL }))
  assert.equal(usageInserts.length, 1)
  assert.equal(usageInserts[0].unit_cost, 77, 'LMS 스냅샷 단가 77원')

  resetEnv()
  EDGE_ENV.SOLAPI_LMS_UNIT_COST = 'abc'
  EDGE_ENV.SOLAPI_SMS_UNIT_COST = '-5'
  usageInserts = []
  makeBackend()
  installFetch('ok')
  await edgeHandler(edgeRequest({ toPhone: '01012345678', url: AUTH_URL }))
  assert.equal(usageInserts[0].unit_cost, 50, '잘못된 env → 기본 50원')
  resetEnv()
})

test('엣지 — groupId 만 온 성공도 접수번호로 기록', async () => {
  resetEnv()
  usageInserts = []
  makeBackend()
  installFetch('group-id')
  const res = await edgeHandler(edgeRequest({ toPhone: '01012345678', url: AUTH_URL }))
  assert.equal(res.status, 200)
  assert.equal(usageInserts.length, 1)
  assert.equal(usageInserts[0].provider_message_id, 'grp-9')
})

test('엣지 — best-effort: 표 미적용(42P01)·일반 오류·insert throw 여도 응답은 200 성공 + 깨끗한 경고 한 줄', async () => {
  for (const opts of [
    { usageInsertError: { code: '42P01', message: 'relation "public.staff_sms_usage_logs" does not exist' } },
    { usageInsertError: { code: 'PGRST205', message: "Could not find the table 'public.staff_sms_usage_logs' in the schema cache" } },
    { usageInsertError: { code: '42501', message: 'permission denied for table staff_sms_usage_logs' } },
    { throwOnUsageInsert: true }
  ]) {
    resetEnv()
    usageInserts = []
    makeBackend(opts)
    installFetch('ok')
    const { result: res, logs } = await captureLogs(() =>
      edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL, customerName: '홍길동' }))
    )
    assert.equal(res.status, 200, JSON.stringify(opts))
    const j = await res.json()
    assert.equal(j.ok, true, '사용량 기록 실패가 발송 성공 응답을 깨면 안 된다')
    assert.equal(j.messageId, 'msg-1')
    const logged = logs.join('\n')
    assert.ok(logged.includes('usage_log_failed'), '깨끗한 경고 한 줄')
    assert.ok(logged.includes('staff_sms_usage_logs'))
    assert.ok(!logged.includes('01012345678') && !logged.includes('1234-5678'))
    assert.ok(!logged.includes(TOKEN) && !logged.includes('홍길동'))
    if (opts.usageInsertError?.code === '42P01' || opts.usageInsertError?.code === 'PGRST205') {
      assert.ok(logged.includes('"missingTable":true'))
      assert.ok(logged.includes('20261227_staff_sms_usage_logs.sql'), '미적용 SQL 파일 이름 안내')
    } else {
      assert.ok(logged.includes('"missingTable":false'))
    }
  }
})

test('엣지 — 솔라피 발송 실패 때는 사용량을 기록하지 않는다', async () => {
  resetEnv()
  usageInserts = []
  makeBackend()
  installFetch('500')
  const res = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '01012345678', url: AUTH_URL })))
  assert.equal(res.result.status, 502)
  assert.equal(usageInserts.length, 0, '실패한 발송은 과금 대상이 아니다')
})

// ── 3) 서비스: 표 미적용 폴백·mine 조건 ────────────────────────────────────────────
const svcBundle = await build({
  entryPoints: [join(root, 'src/renderer/src/services/health-record/smsUsageService.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@renderer': join(root, 'src/renderer/src'), '@shared': join(root, 'src/shared') },
  plugins: [
    {
      name: 'stub-supabase-client',
      setup(b) {
        b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'supabaseClient', namespace: 'svc-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'svc-stub' }, () => ({
          loader: 'js',
          contents: `
            export const getSupabaseClient = () => globalThis.__svcClient
            export const initSupabaseClient = async () => globalThis.__svcClient
          `
        }))
      }
    }
  ]
})
const svcFile = join(dir, 'svc.mjs')
await writeFile(svcFile, svcBundle.outputFiles[0].text, 'utf8')
const SVC = await import(pathToFileURL(svcFile).href)

function makeSvcClient(opts = {}) {
  const calls = []
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: opts.uid ?? STAFF_A } } } }) },
    from(table) {
      const state = { table, filters: [], op: 'select' }
      const q = {
        select(cols) { state.cols = cols; return q },
        eq(k, v) { state.filters.push(['eq', k, v]); return q },
        in(k, v) { state.filters.push(['in', k, v]); return q },
        gte(k, v) { state.filters.push(['gte', k, v]); return q },
        lt(k, v) { state.filters.push(['lt', k, v]); return q },
        order(k, o) { state.order = [k, o]; return q },
        limit(n) { state.limit = n; return Promise.resolve(run()) },
        then(a, b) { return Promise.resolve(run()).then(a, b) }
      }
      const run = () => {
        calls.push({ table: state.table, filters: state.filters })
        if (state.table === 'staff_sms_usage_logs') {
          if (opts.error) return { data: null, error: opts.error }
          return { data: opts.rows ?? [], error: null }
        }
        if (state.table === 'profiles') {
          if (opts.profilesError) return { data: null, error: opts.profilesError }
          return { data: opts.profiles ?? [{ id: STAFF_A, name: '김가상' }], error: null }
        }
        return { data: [], error: null }
      }
      return q
    }
  }
  globalThis.__svcClient = client
  return { calls }
}

test('서비스 — 표 미적용(PGRST205 · 42P01 · message)은 configured:false 로 조용히 폴백(던지지 않음)', async () => {
  for (const error of [
    { code: 'PGRST205', message: "Could not find the table 'public.staff_sms_usage_logs' in the schema cache" },
    { code: '42P01', message: 'relation "public.staff_sms_usage_logs" does not exist' }
  ]) {
    makeSvcClient({ error })
    const r = await SVC.listStaffSmsUsage('2026-12')
    assert.deepEqual(r, { configured: false, rows: [], names: {} })
  }
})

test('서비스 — 다른 오류도 던지지 않고 친절한 메시지, 잘못된 달은 error', async () => {
  makeSvcClient({ error: { code: '42501', message: 'permission denied' } })
  const r = await SVC.listStaffSmsUsage('2026-12')
  assert.equal(r.configured, true)
  assert.deepEqual(r.rows, [])
  assert.ok(r.error && !r.error.includes('permission denied'), '원문 오류를 그대로 보여 주지 않는다')
  makeSvcClient({})
  const bad = await SVC.listStaffSmsUsage('2026-13')
  assert.ok(bad.error)
})

test('서비스 — 월 범위(한국 시간)·mine 조건(staff_id=본인)·profiles 이름 조회', async () => {
  const rows = [{ staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-10T00:00:00Z' }]
  const h = makeSvcClient({ rows, profiles: [{ id: STAFF_A, name: '김가상' }] })
  const r = await SVC.listStaffSmsUsage('2026-12')
  assert.equal(r.configured, true)
  assert.equal(r.rows.length, 1)
  assert.equal(r.names[STAFF_A], '김가상')
  const ledgerCall = h.calls.find((c) => c.table === 'staff_sms_usage_logs')
  assert.deepEqual(ledgerCall.filters.find((f) => f[0] === 'gte'), ['gte', 'created_at', '2026-11-30T15:00:00.000Z'])
  assert.deepEqual(ledgerCall.filters.find((f) => f[0] === 'lt'), ['lt', 'created_at', '2026-12-31T15:00:00.000Z'])
  assert.ok(!ledgerCall.filters.some((f) => f[1] === 'staff_id'), '관리자 조회엔 staff_id 필터 없음')

  const h2 = makeSvcClient({ rows, profiles: [{ id: STAFF_A, name: '김가상' }] })
  await SVC.listStaffSmsUsage('2026-12', { mine: true })
  const mineCall = h2.calls.find((c) => c.table === 'staff_sms_usage_logs')
  assert.deepEqual(mineCall.filters.find((f) => f[1] === 'staff_id'), ['eq', 'staff_id', STAFF_A], '본인 행만 한 번 더 건다')

  // 프로필 이름 조회가 실패해도 행은 돌려준다(이름은 화면에서 '이름 없음')
  makeSvcClient({ rows, profilesError: { code: '42501' } })
  const np = await SVC.listStaffSmsUsage('2026-12')
  assert.equal(np.rows.length, 1)
  assert.deepEqual(np.names, {})
})

// ── 4) 화면 정적 렌더 ────────────────────────────────────────────────────────────
const uiEntry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import SmsUsagePanel from './src/renderer/src/components/admin/SmsUsagePanel'
import { MySmsUsageLineView } from './src/renderer/src/components/health-record/MySmsUsageLine'
import { aggregateStaffSmsUsage, inferSmsUnitCostsFromLedger } from './src/shared/insurance/smsUsage'
export const renderPanel = (props) => renderToStaticMarkup(h(SmsUsagePanel, props))
export const renderMine = (props) => renderToStaticMarkup(h(MySmsUsageLineView, props))
export const aggregate = aggregateStaffSmsUsage
export const infer = inferSmsUnitCostsFromLedger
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
  alias: { '@renderer': join(root, 'src/renderer/src'), '@shared': join(root, 'src/shared') },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
})
const uiFile = join(dir, 'ui.cjs')
await writeFile(uiFile, uiOut.outputFiles[0].text)
const UI = createRequire(import.meta.url)(uiFile)

const DUMMY_LEDGER = [
  { staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-27T05:10:00Z' },
  { staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-26T02:00:00Z' },
  { staff_id: STAFF_A, msg_type: 'SMS', unit_cost: 20, created_at: '2026-12-25T01:00:00Z' },
  { staff_id: STAFF_B, msg_type: 'LMS', unit_cost: 50, created_at: '2026-12-24T03:30:00Z' }
]

test('SmsUsagePanel(1280) — KPI 카드·회원별 표 컬럼·합계·각주 문구', () => {
  const agg = UI.aggregate(DUMMY_LEDGER, { names: { [STAFF_A]: '김가상', [STAFF_B]: '이더미' } })
  const html = UI.renderPanel({
    month: '2026-12',
    manager: true,
    loading: false,
    configured: true,
    rows: agg.rows,
    totals: agg.totals,
    costs: { SMS: 20, LMS: 50 },
    maxMonth: '2026-12',
    onMonthChange: () => {},
    onRefresh: () => {}
  })
  assert.ok(html.includes('data-testid="sms-usage-panel"'))
  assert.ok(html.includes('문자 사용량'))
  assert.ok(html.includes('value="2026-12"'), '기본 달 = 현재 한국 시간 달(YYYY-MM)')
  // KPI 카드 4개 — 총 발송 4건 · SMS 1건 · LMS 3건 · 예상 170원 (50+50+20+50)
  assert.ok(html.includes('data-testid="sms-kpi-total"'))
  assert.ok(html.includes('>4건<'))
  assert.ok(html.includes('>1건<'))
  assert.ok(html.includes('>3건<'))
  assert.ok(html.includes('170원'))
  // 표 컬럼
  for (const col of ['이름', 'SMS 건수', 'LMS 건수', '합계 건수', '예상 금액(원)', '마지막 발송일']) {
    assert.ok(html.includes(col), col)
  }
  assert.ok(html.includes('김가상') && html.includes('이더미'))
  // 마지막 발송일 = 한국 시간 표시 (2026-12-27T05:10Z → 2026-12-27 14:10)
  assert.ok(html.includes('2026-12-27 14:10'))
  assert.ok(html.includes('120원'), '김가상 합계 50+50+20=120원')
  assert.ok(html.includes('50원'), '이더미 50원')
  // 각주 문구 그대로
  assert.ok(html.includes('예상 금액은 단가 설정(SMS 20원 / LMS 50원) 기준 참고치이며, 실제 청구는 솔라피 정산 내역 기준입니다.'))
  // 390 카드 목록도 같은 데이터
  assert.ok(html.includes('data-testid="sms-usage-cards"'))
  assert.ok(html.includes('마지막 발송'))
})

test('SmsUsagePanel — 표 미적용 배너(파일 이름 안내), 오류 배너, 빈 상태', () => {
  const base = { month: '2026-12', manager: true, loading: false, configured: true, rows: [], totals: { sms: 0, lms: 0, total: 0, cost: 0, staffCount: 0 }, costs: { SMS: 20, LMS: 50 } }
  const notApplied = UI.renderPanel({ ...base, configured: false })
  assert.ok(notApplied.includes('data-testid="sms-usage-not-applied"'))
  assert.ok(notApplied.includes('20261227_staff_sms_usage_logs.sql'))
  assert.ok(!notApplied.includes('data-testid="sms-usage-table"'), '표를 그리지 않는다')
  assert.ok(!notApplied.includes('400'))

  const err = UI.renderPanel({ ...base, error: '문자 사용량을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' })
  assert.ok(err.includes('role="alert"'))
  assert.ok(err.includes('문자 사용량을 불러오지 못했습니다'))

  const empty = UI.renderPanel(base)
  assert.ok(empty.includes('data-testid="sms-usage-empty"'))
  assert.ok(empty.includes('2026년 12월 문자 발송 내역이 없습니다.'))

  const loading = UI.renderPanel({ ...base, loading: true })
  assert.ok(loading.includes('불러오는 중'))
})

test('SmsUsagePanel — 단가가 env 로 바뀐 원장이면 각주 숫자도 그 단가로', () => {
  const agg = UI.aggregate([{ staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 75, created_at: '2026-12-01T00:00:00Z' }], { names: { [STAFF_A]: '김가상' } })
  const costs = UI.infer([{ staff_id: STAFF_A, msg_type: 'LMS', unit_cost: 75, created_at: '2026-12-01T00:00:00Z' }])
  const html = UI.renderPanel({ month: '2026-12', manager: true, loading: false, configured: true, rows: agg.rows, totals: agg.totals, costs })
  assert.ok(html.includes('SMS 20원 / LMS 75원'))
  assert.ok(html.includes('75원'))
})

test('MySmsUsageLineView — 이번 달 내 문자 사용량 한 줄(본인 것만)', () => {
  const html = UI.renderMine({ totals: { sms: 1, lms: 2, total: 3, cost: 120, staffCount: 1 }, monthLabel: '2026년 12월' })
  assert.ok(html.includes('data-testid="my-sms-usage"'))
  assert.ok(html.includes('2026년 12월 내 문자 사용량'))
  assert.ok(html.includes('총 3건'))
  assert.ok(html.includes('SMS 1 · LMS 2'))
  assert.ok(html.includes('예상 120원'))
  assert.ok(html.includes('참고치'))
})

// ── 5) 소스 불변식 ──────────────────────────────────────────────────────────────
test('소스 불변식 — 관리 → 문자 사용량 메뉴·라우트, 직원은 본인 것만, 미적용 배너', async () => {
  const menuHubs = await readFile(join(root, 'src/renderer/src/navigation/menuHubs.ts'), 'utf8')
  assert.ok(menuHubs.includes("v('sms-usage', '문자 사용량')"))
  const adminHub = menuHubs.slice(menuHubs.indexOf("key: 'hub-admin'"), menuHubs.indexOf("key: 'hub-ceo'"))
  assert.ok(adminHub.includes("'sms-usage'"), '관리 묶음 안에 있다')

  const types = await readFile(join(root, 'src/renderer/src/navigation/types.ts'), 'utf8')
  assert.ok(types.includes("{ name: 'sms-usage' }"))
  const router = await readFile(join(root, 'src/renderer/src/components/Router.tsx'), 'utf8')
  assert.ok(router.includes("case 'sms-usage':\n      return <SmsUsagePage />"))
  const role = await readFile(join(root, 'src/renderer/src/navigation/roleAccess.ts'), 'utf8')
  assert.ok(role.includes("'sms-usage'"))

  const page = await readFile(join(root, 'src/renderer/src/pages/SmsUsagePage.tsx'), 'utf8')
  assert.ok(page.includes('canSeeAdminMenu(session.role)'))
  assert.ok(page.includes('{ mine: !manager }'), '관리자가 아니면 본인 행만 조회')
  assert.ok(page.includes('smsMonthKeyKst()'), '기본 달 = 현재 한국 시간 월')
  assert.ok(page.includes('aggregateStaffSmsUsage'))

  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/smsUsageService.ts'), 'utf8')
  assert.ok(svc.includes("from(SMS_USAGE_TABLE)"))
  assert.ok(svc.includes('isSmsUsageTableMissing(error)'))
  assert.ok(svc.includes('configured: false'))
  assert.ok(svc.includes('initSupabaseClient'))
  assert.ok(!/console\.log/.test(svc), '화면 서비스에서 번호·데이터를 로그로 남기지 않는다')

  const hr = await readFile(join(root, 'src/renderer/src/pages/HealthRecordPage.tsx'), 'utf8')
  assert.ok(hr.includes('<MySmsUsageLine />'), '직원은 건강기록 조회 화면에서 본인 사용량을 본다')

  const mine = await readFile(join(root, 'src/renderer/src/components/health-record/MySmsUsageLine.tsx'), 'utf8')
  assert.ok(mine.includes('{ mine: true }'))
  assert.ok(mine.includes('if (!totals) return null'), '표 미적용·오류면 조용히 숨김')

  const fn = await readFile(join(root, 'supabase/functions/send-hira-link-sms/index.ts'), 'utf8')
  assert.ok(fn.includes('buildStaffSmsUsageLog('))
  assert.ok(fn.includes('resolveSmsUnitCosts('))
  assert.ok(fn.includes('admin.from(SMS_USAGE_TABLE).insert(usageRow)'))
  assert.ok(fn.includes('usage_log_failed'))
  assert.ok(fn.includes('try {') && fn.includes('catch (e)'), 'best-effort try/catch')
  assert.ok(fn.includes("from '../../../src/shared/insurance/smsUsage.ts'"))
  // 응답은 여전히 마스킹 번호만
  assert.ok(fn.includes("maskedPhone: maskPhone(toPhone)"))

  const mig = await readFile(join(root, 'supabase/migrations/20261227_staff_sms_usage_logs.sql'), 'utf8')
  assert.ok(mig.includes('create table if not exists public.staff_sms_usage_logs'))
  assert.ok(mig.includes("check (masked_phone ~ '^[0-9]{3}-\\*{4}-[0-9]{4}$')"), '마스킹 번호만 허용하는 CHECK')
  assert.ok(mig.includes('enable row level security'))
  assert.ok(mig.includes('revoke all on table public.staff_sms_usage_logs from anon, authenticated'))
  assert.ok(mig.includes('grant select on table public.staff_sms_usage_logs to authenticated'))
  assert.ok(!/create policy .* for insert/i.test(mig), '클라이언트 INSERT 정책 없음')
  assert.ok(!/create policy .* for update/i.test(mig), '클라이언트 UPDATE 정책 없음')
  assert.ok(!/create policy .* for delete/i.test(mig), '클라이언트 DELETE 정책 없음')
  assert.ok(mig.includes('public.is_owner_or_admin()'))
  assert.ok(mig.includes('public.is_backoffice()'))
  assert.ok(mig.includes('public.is_active_staff() and staff_id = auth.uid()'))
  assert.ok(mig.includes('on public.staff_sms_usage_logs (staff_id, created_at desc)'))
  assert.ok(mig.includes('on public.staff_sms_usage_logs (created_at desc)'))

  const docs = await readFile(join(root, 'docs/health-record-hyphen.md'), 'utf8')
  assert.ok(docs.includes('staff_sms_usage_logs'))
  assert.ok(docs.includes('SOLAPI_SMS_UNIT_COST'))
})
