/**
 * 엣지 함수 ingest-enfax-otp 실행 테스트 — 문자 원문은 저장하지 않고 인증번호만, 기기 토큰으로만.
 * 실행: node --test test/enfaxOtpEdge.test.mjs
 *
 * 실제 Supabase·폰·문자에 접속하지 않는다(가짜 클라이언트 · 가짜 DB 만). 고객 정보 없음.
 *
 * 검증 범위
 *  1) 인증 — 토큰 없음/틀림 401, Authorization · x-enfax-otp-token 헤더도 지원
 *  2) 저장 — 엔팩스 문자면 인증번호만 1행, 응답·로그에 인증번호·문자 원문 없음
 *  3) 거절 — 엔팩스 문자가 아님 · 인증번호 없음 · 반복 수신(429) · 저장 실패(502)
 *  4) 토큰 발급 — 로그인 JWT 필요, 발급 시 해시만 저장, 재발급하면 이전 토큰 무효
 *  5) 잘못된 요청 — GET 405 · OPTIONS · 본문 오류 400 · 서버 설정 없음 503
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
const dir = await mkdtemp(join(tmpdir(), 'sj-enfax-otp-edge-'))

const STAFF = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const SECRET = 'a'.repeat(64)
const TOKEN = `${STAFF}:${SECRET}`
const SMS = '[Web발신]\n[엔팩스] 보안로그인 인증번호 [482913] 를 입력해 주세요. (3분 내)'
const CODE = '482913'

const sha256 = (s) => createHash('sha256').update(s).digest('hex')

const bundle = await build({
  entryPoints: [join(root, 'supabase/functions/ingest-enfax-otp/index.ts')],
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
await writeFile(edgeFile, bundle.outputFiles[0].text, 'utf8')

const BASE_ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key'
}
const ENV = { ...BASE_ENV }
let handler = null
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => (handler = h) }
await import(pathToFileURL(edgeFile).href)

function resetEnv(overrides = {}) {
  for (const k of Object.keys(ENV)) delete ENV[k]
  Object.assign(ENV, BASE_ENV, overrides)
}

/** 인메모리 가짜 Supabase — worker_otp_tokens · enfax_otp_inbox 만. */
function makeBackend(opts = {}) {
  const state = {
    tokens: new Map([[STAFF, sha256(SECRET)]]),
    inboxInserts: [],
    tokenUpserts: [],
    recentRows: opts.recentRows ?? [],
    insertError: opts.insertError ?? null,
    upsertError: opts.upsertError ?? null,
    selectError: opts.selectError ?? null
  }
  class Query {
    constructor(table) {
      this.table = table
      this.filters = []
      this.cols = ''
    }
    select(cols) {
      this.cols = cols
      return this
    }
    eq(k, v) {
      this.filters.push([k, v])
      return this
    }
    gte() {
      return this
    }
    limit() {
      return this
    }
    run(single) {
      if (this.table === 'worker_otp_tokens') {
        if (single) {
          const staffId = this.filters.find(([k]) => k === 'staff_id')?.[1]
          const hash = state.tokens.get(staffId)
          return { data: hash ? { staff_id: staffId, token_hash: hash } : null, error: null }
        }
        return { data: [], error: null }
      }
      if (this.table === 'enfax_otp_inbox') {
        if (state.selectError) return { data: null, error: state.selectError }
        return { data: state.recentRows.slice(0, 21), error: null }
      }
      return { data: null, error: null }
    }
    maybeSingle() {
      return Promise.resolve(this.run(true))
    }
    then(resolveFn, rejectFn) {
      try {
        return Promise.resolve(this.run(false)).then(resolveFn, rejectFn)
      } catch (e) {
        return Promise.reject(e).catch(rejectFn)
      }
    }
    insert(row) {
      if (this.table === 'enfax_otp_inbox') {
        if (state.insertError) return Promise.resolve({ data: null, error: state.insertError })
        state.inboxInserts.push(row)
      }
      return Promise.resolve({ data: null, error: null })
    }
    upsert(row) {
      if (state.upsertError) return Promise.resolve({ data: null, error: state.upsertError })
      state.tokenUpserts.push(row)
      state.tokens.set(row.staff_id, row.token_hash)
      return Promise.resolve({ data: null, error: null })
    }
  }
  const admin = { from: (t) => new Query(t) }
  const caller = { auth: { getUser: async (jwt) => (jwt === 'good-jwt' ? { data: { user: { id: STAFF } }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }) } }
  globalThis.__edgeCreateClient = (_url, key) => (key === 'service-key' ? admin : caller)
  return state
}

function request(body, headers = {}) {
  return new Request('https://edge.test/ingest-enfax-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

async function captureLogs(fn) {
  const lines = []
  const orig = { log: console.log, warn: console.warn, error: console.error }
  const push = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  console.log = push
  console.warn = push
  console.error = push
  try {
    const result = await fn()
    return { result, logs: lines }
  } finally {
    Object.assign(console, orig)
  }
}

test('토큰이 없거나 틀리면 저장하지 않는다 (401)', async () => {
  resetEnv()
  const state = makeBackend()
  for (const [body, headers] of [
    [{ text: SMS }, {}],
    [{ text: SMS, token: 'not-a-token' }, {}],
    [{ text: SMS, token: `${OTHER}:${'b'.repeat(64)}` }, {}],
    [{ text: SMS, token: `${STAFF}:${'b'.repeat(64)}` }, {}],
    [{ text: SMS }, { Authorization: 'Bearer ' + 'x'.repeat(20) }]
  ]) {
    const res = await handler(request(body, headers))
    assert.equal(res.status, 401, JSON.stringify(body))
    const json = await res.json()
    assert.equal(json.ok, false)
    assert.equal(json.reason, body.token || headers.Authorization ? 'bad_token' : 'no_token')
  }
  assert.equal(state.inboxInserts.length, 0)
})

test('엔팩스 문자면 인증번호만 1행 저장 — 응답·로그에 인증번호·문자 원문이 없다', async () => {
  resetEnv()
  const state = makeBackend()
  const { result: res, logs } = await captureLogs(() => handler(request({ text: SMS, token: TOKEN })))
  assert.equal(res.status, 200)
  const json = await res.json()
  assert.deepEqual(json, { ok: true, reason: 'ok', expiresIn: 180 })

  assert.equal(state.inboxInserts.length, 1)
  const row = state.inboxInserts[0]
  assert.deepEqual(Object.keys(row).sort(), ['code', 'source', 'staff_id', 'status'])
  assert.equal(row.staff_id, STAFF)
  assert.equal(row.source, 'enfax')
  assert.equal(row.code, CODE)
  assert.equal(row.status, 'pending')

  const raw = JSON.stringify(json) + '\n' + logs.join('\n')
  assert.ok(!raw.includes(CODE), '인증번호가 응답·로그에 남으면 안 된다')
  assert.ok(!raw.includes('보안로그인 인증번호'), '문자 원문이 로그에 남으면 안 된다')
  assert.ok(logs.join('\n').includes(STAFF.slice(0, 8)))
})

test('Authorization Bearer · x-enfax-otp-token 헤더로도 받는다', async () => {
  resetEnv()
  for (const headers of [{ Authorization: `Bearer ${TOKEN}` }, { 'x-enfax-otp-token': TOKEN }]) {
    const state = makeBackend()
    const res = await handler(request({ text: SMS }, headers))
    assert.equal(res.status, 200)
    assert.equal((await res.json()).ok, true)
    assert.equal(state.inboxInserts.length, 1)
  }
})

test('엔팩스 문자가 아니거나 인증번호가 없으면 저장하지 않고 조용히 알린다 (200)', async () => {
  resetEnv()
  for (const [text, reason] of [
    ['[KB손해보험] 인증번호 [112233] 를 입력하세요', 'not_enfax'],
    ['[엔팩스] 이번 달 팩스 사용량 안내입니다', 'no_code'],
    ['[엔팩스] 잔여 씨앗 1200개 안내', 'no_code']
  ]) {
    const state = makeBackend()
    const res = await handler(request({ text, token: TOKEN }))
    assert.equal(res.status, 200, text)
    const json = await res.json()
    assert.equal(json.ok, false)
    assert.equal(json.reason, reason, text)
    assert.equal(state.inboxInserts.length, 0, text)
  }
})

test('10분 안에 너무 많이 들어오면 429, 저장 오류는 502', async () => {
  resetEnv()
  const many = makeBackend({ recentRows: Array.from({ length: 21 }, (_, i) => ({ id: String(i) })) })
  const limited = await handler(request({ text: SMS, token: TOKEN }))
  assert.equal(limited.status, 429)
  assert.equal((await limited.json()).reason, 'too_many')
  assert.equal(many.inboxInserts.length, 0)

  resetEnv()
  const failing = makeBackend({ insertError: { message: 'boom' } })
  const failed = await handler(request({ text: SMS, token: TOKEN }))
  assert.equal(failed.status, 502)
  assert.equal((await failed.json()).reason, 'server_error')
  assert.equal(failing.inboxInserts.length, 0)

  resetEnv()
  const selectFails = makeBackend({ selectError: { message: 'boom' } })
  const check = await handler(request({ text: SMS, token: TOKEN }))
  assert.equal(check.status, 502)
  assert.equal(selectFails.inboxInserts.length, 0)
})

test('토큰 발급 — 로그인 JWT 가 있어야 하고, 서버에는 해시만 · 재발급하면 이전 토큰은 무효', async () => {
  resetEnv()
  const state = makeBackend()
  const noJwt = await handler(request({ action: 'issue' }))
  assert.equal(noJwt.status, 401)
  const badJwt = await handler(request({ action: 'issue' }, { Authorization: 'Bearer bad-jwt' }))
  assert.equal(badJwt.status, 401)
  assert.equal(state.tokenUpserts.length, 0)

  const res = await handler(request({ action: 'issue' }, { Authorization: 'Bearer good-jwt' }))
  assert.equal(res.status, 200)
  const json = await res.json()
  assert.equal(json.ok, true)
  assert.match(json.token, new RegExp(`^${STAFF}:[0-9a-f]{64}$`))
  assert.equal(state.tokenUpserts.length, 1)
  assert.equal(state.tokenUpserts[0].staff_id, STAFF)
  assert.equal(state.tokenUpserts[0].token_hash, sha256(json.token.split(':')[1]))
  assert.ok(!JSON.stringify(state.tokenUpserts[0]).includes(json.token.split(':')[1]), '토큰 원문은 저장하지 않는다')

  // 새 토큰으로는 되고, 이전 토큰은 즉시 안 된다.
  const fresh = await handler(request({ text: SMS, token: json.token }))
  assert.equal(fresh.status, 200)
  const stale = await handler(request({ text: SMS, token: TOKEN }))
  assert.equal(stale.status, 401)
})

test('잘못된 요청 — GET 405 · OPTIONS · 본문 오류 400 · 서버 설정 없음 503', async () => {
  resetEnv()
  makeBackend()
  const get = await handler(new Request('https://edge.test/ingest-enfax-otp', { method: 'GET' }))
  assert.equal(get.status, 405)
  const options = await handler(new Request('https://edge.test/ingest-enfax-otp', { method: 'OPTIONS' }))
  assert.equal(options.status, 200)
  for (const body of ['not json', '[]', '"text"']) {
    const res = await handler(request(body))
    assert.equal(res.status, 400, body)
  }
  resetEnv({ SUPABASE_SERVICE_ROLE_KEY: '' })
  const res = await handler(request({ text: SMS, token: TOKEN }))
  assert.equal(res.status, 503)
})
