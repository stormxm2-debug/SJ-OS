/**
 * 엣지 함수 ingest-card-check-lead 실행 테스트 — 웹훅 토큰 인증 · 단건/배열 멱등 저장.
 * 실행: node --test test/cardCheckLeadsEdge.test.mjs
 *
 * 실제 Supabase·구글 시트에 접속하지 않는다(esbuild 번들 + 가짜 createClient · 인메모리 표).
 * 고객 정보는 전부 가상 값이다.
 *
 * 검증 범위
 *  1) 인증 — CARD_CHECK_WEBHOOK_TOKEN 미설정 503 · 토큰 없음/불일치 401 · x-webhook-token · Authorization Bearer
 *  2) 저장 — 단건 1행, source_key({form_id}:{submitted_at}) 기준 upsert(onConflict, ignoreDuplicates:true)
 *  3) 배열(백필) — 이미 있는 응답은 skipped, 같은 배치 안 중복도 skipped, 잘못된 항목은 skipped
 *  4) { leads: [...] } 래퍼 · 빈 배열 · 상한 초과 413
 *  5) 잘못된 요청 — GET 405 · OPTIONS 200 + CORS · 본문 JSON 오류 400 · 저장 오류 502
 *  6) 로그·응답에 고객 이름·번호·토큰이 남지 않는다
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-card-check-edge-'))

const TOKEN = 'card-check-webhook-token-0123456789abcdef'
const FORM_A = '1e4DcSV2ie-wac1utnpnC021IurpPXhkaiAJLvCC50WQ'
const FORM_B = '1kgYqEJpq6RR8sDMRe6VczhQ3HmStnTLgjVoGGgmHEP8'

const bundle = await build({
  entryPoints: [join(root, 'supabase/functions/ingest-card-check-lead/index.ts')],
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
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  CARD_CHECK_WEBHOOK_TOKEN: TOKEN
}
const ENV = { ...BASE_ENV }
let handler = null
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => (handler = h) }
await import(pathToFileURL(edgeFile).href)

function resetEnv(overrides = {}) {
  for (const k of Object.keys(ENV)) delete ENV[k]
  Object.assign(ENV, BASE_ENV, overrides)
}

/** 인메모리 가짜 Supabase — card_check_leads 만. upsert(onConflict, ignoreDuplicates) 를 실제처럼 흉내 낸다. */
function makeBackend(opts = {}) {
  const state = {
    table: 'card_check_leads',
    rows: new Map(),
    upsertCalls: [],
    clientCalls: 0,
    upsertError: opts.upsertError ?? null,
    returnData: opts.returnData ?? 'array'
  }
  globalThis.__edgeCreateClient = (url, key) => {
    state.clientCalls += 1
    state.url = url
    state.key = key
    return {
      from(table) {
        return {
          upsert(rows, options) {
            state.upsertCalls.push({ table, rows, options })
            const exec = () => {
              if (state.upsertError) return { data: null, error: state.upsertError }
              if (table !== state.table) return { data: [], error: null }
              if (!options || options.onConflict !== 'source_key' || options.ignoreDuplicates !== true) {
                return { data: null, error: { message: 'upsert options must use source_key ignoreDuplicates' } }
              }
              const inserted = []
              for (const row of rows) {
                if (state.rows.has(row.source_key)) continue
                state.rows.set(row.source_key, row)
                inserted.push({ id: `row-${state.rows.size}` })
              }
              if (state.returnData === 'null') return { data: null, error: null }
              return { data: inserted, error: null }
            }
            return {
              select: () => Promise.resolve(exec()),
              then: (resolveFn, rejectFn) => Promise.resolve(exec()).then(resolveFn, rejectFn)
            }
          }
        }
      }
    }
  }
  return state
}

function request(body, headers = {}, method = 'POST') {
  const init = { method, headers: { 'Content-Type': 'application/json', ...headers } }
  if (method !== 'GET' && method !== 'OPTIONS' && body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
  }
  return new Request('https://edge.test/ingest-card-check-lead', init)
}

const authHeaders = (token = TOKEN) => ({ 'x-webhook-token': token })

function leadA(over = {}) {
  return {
    formId: FORM_A,
    sheetTab: '오창연',
    submittedAt: '2026-12-28T20:05:12+09:00',
    rowNumber: 5,
    customerName: '홍길동',
    customerPhone: '010-1234-5678',
    answers: {
      q1: '예',
      q1Detail: '5,000만원',
      q2: '아니요',
      q3: '아니요',
      q4: '예',
      q5: '예',
      q5Detail: '월 15만원',
      q6: '아니요',
      q7: '아니요',
      q8: '예',
      q8Detail: '축의금 100만원',
      q9: '예',
      q9Detail: '네이버, 인스타',
      q10: '예',
      q10Detail: '월 100만원',
      q11: '아니요',
      q12: '아니요',
      freeText: '⑤ 기장비가 궁금해요',
      consent: '위 개인정보 수집·이용에 동의합니다.'
    },
    ...over
  }
}

function leadB(over = {}) {
  return {
    formId: FORM_B,
    sheetTab: '박상원',
    submittedAt: '2026-12-28T21:00:00+09:00',
    customerName: '김가상',
    customerPhone: '010-9999-8888',
    answers: { q1: '아니요', q2: '아니요', consent: '위 개인정보 수집·이용에 동의합니다.' },
    ...over
  }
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

test('웹훅 토큰 — 미설정 503 · 없음/불일치 401 · 어떤 요청도 저장하지 않는다', async () => {
  resetEnv({ CARD_CHECK_WEBHOOK_TOKEN: '' })
  let state = makeBackend()
  let res = await handler(request(leadA(), authHeaders(TOKEN)))
  assert.equal(res.status, 503)
  assert.equal((await res.json()).ok, false)
  assert.equal(state.clientCalls, 0)
  assert.equal(state.upsertCalls.length, 0)

  resetEnv()
  for (const [body, headers] of [
    [leadA(), {}],
    [leadA(), authHeaders('wrong-token')],
    [leadA(), authHeaders(`${TOKEN}x`)],
    [leadA(), authHeaders(TOKEN.slice(0, -1))],
    [leadA(), { Authorization: 'Bearer wrong-token' }],
    [leadA(), { Authorization: 'Basic abc' }],
    [[leadA()], {}]
  ]) {
    state = makeBackend()
    res = await handler(request(body, headers))
    assert.equal(res.status, 401, JSON.stringify(headers))
    assert.deepEqual(await res.json(), { ok: false, error: 'unauthorized' })
    assert.equal(state.clientCalls, 0)
    assert.equal(state.upsertCalls.length, 0)
  }
})

test('토큰이 맞으면 단건 1행 저장 — source_key 멱등 upsert · 구조화된 answers · 건수만 로그', async () => {
  resetEnv()
  const state = makeBackend()
  const { result: res, logs } = await captureLogs(() => handler(request(leadA(), authHeaders())))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, inserted: 1, skipped: 0 })
  assert.equal(state.clientCalls, 1)
  assert.equal(state.url, 'https://db.test')
  assert.equal(state.key, 'service-key')
  assert.equal(state.upsertCalls.length, 1)
  const call = state.upsertCalls[0]
  assert.equal(call.table, 'card_check_leads')
  assert.deepEqual(call.options, { onConflict: 'source_key', ignoreDuplicates: true })
  assert.equal(call.rows.length, 1)
  const row = call.rows[0]
  assert.equal(row.source_key, `${FORM_A}:2026-12-28T11:05:12.000Z`)
  assert.equal(row.owner_name, '오창연')
  assert.equal(row.owner_phone, '010-8466-1620')
  assert.equal(row.sheet_tab, '오창연')
  assert.equal(row.form_id, FORM_A)
  assert.equal(row.customer_name, '홍길동')
  assert.equal(row.customer_phone, '010-1234-5678')
  assert.equal(row.yes_count, 6)
  assert.equal(row.no_count, 6)
  assert.equal(row.submitted_at, '2026-12-28T11:05:12.000Z')
  assert.equal(row.status, undefined, '상태는 DB 기본값 new — 재전송이 바꾸지 않는다')
  assert.equal(row.answers.items.length, 12)
  assert.equal(row.answers.items[0].detail, '5,000만원')
  assert.equal(row.answers.freeText, '⑤ 기장비가 궁금해요')
  assert.equal(row.answers.consent, true)

  // 같은 payload 를 다시 보내면 중복 저장하지 않는다
  const again = await handler(request(leadA(), authHeaders()))
  assert.equal(again.status, 200)
  assert.deepEqual(await again.json(), { ok: true, inserted: 0, skipped: 1 })
  assert.equal(state.rows.size, 1)
  assert.equal(state.upsertCalls.length, 2, '두 번째도 upsert 는 시도하지만 서버가 무시')

  // 로그·응답에 고객 이름·번호·토큰이 없다
  const allLogs = logs.join('\n')
  for (const secret of ['홍길동', '010-1234-5678', '01012345678', TOKEN, '5,000만원', '기장비가 궁금']) {
    assert.ok(!allLogs.includes(secret), `로그에 ${secret} 금지`)
  }
  assert.ok(allLogs.includes('"inserted":1'))
})

test('Authorization Bearer 헤더로도 받는다', async () => {
  resetEnv()
  const state = makeBackend()
  const res = await handler(request(leadA(), { Authorization: `Bearer ${TOKEN}` }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).inserted, 1)
  assert.equal(state.rows.size, 1)
})

test('배열(백필) — 새 응답만 inserted · 이미 있는 응답 · 배치 내 중복 · 잘못된 항목은 skipped', async () => {
  resetEnv()
  const state = makeBackend()
  // 먼저 A 1건 저장
  assert.deepEqual(await (await handler(request(leadA(), authHeaders()))).json(), { ok: true, inserted: 1, skipped: 0 })

  // 백필 배치: A(이미 있음) · B(새) · B 중복(같은 시각) · {} 잘못된 항목 · C(새)
  const leadC = leadB({
    formId: FORM_B,
    sheetTab: '박상원',
    submittedAt: '2026-12-28T22:00:00+09:00',
    customerName: '이더미',
    customerPhone: '010-5555-4444'
  })
  const batch = [leadA(), leadB(), leadB(), {}, leadC, 'not-an-object', null]
  const { result: res, logs } = await captureLogs(() => handler(request(batch, authHeaders())))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, inserted: 2, skipped: 5 })
  assert.equal(state.rows.size, 3)
  const call = state.upsertCalls[state.upsertCalls.length - 1]
  assert.equal(call.rows.length, 3, '유효 + 배치 내 중복 제거된 3건만 upsert (A, B, C)')
  assert.deepEqual(call.rows.map((r) => r.customer_name).sort(), ['김가상', '이더미', '홍길동'].sort())

  // 전체를 다시 백필해도 새 저장 0
  const again = await handler(request(batch, authHeaders()))
  assert.deepEqual(await again.json(), { ok: true, inserted: 0, skipped: 7 })
  assert.equal(state.rows.size, 3)
  assert.ok(!logs.join('\n').includes('010-5555-4444'))
})

test('{ leads: [...] } 래퍼 · 시트 21칸 fields 배열 · 빈 배열', async () => {
  resetEnv()
  const state = makeBackend()
  const wrapped = await handler(
    request({ leads: [leadB({ submittedAt: '2026-12-28T23:00:00+09:00' })] }, authHeaders())
  )
  assert.equal(wrapped.status, 200)
  assert.deepEqual(await wrapped.json(), { ok: true, inserted: 1, skipped: 0 })

  // fields 21칸 배열 — Apps Script 가 배열로 보내도 정규화된다
  const fields = [
    '예', '5,000만원', '아니요', '아니요', '예',
    '예', '월 15만원', '아니요', '아니요', '예', '축의금 100만원',
    '예', '네이버, 인스타', '예', '월 100만원', '아니요', '아니요',
    '⑤ 기장비가 궁금해요', '홍길동', '010-1234-5678', '위 개인정보 수집·이용에 동의합니다.'
  ]
  const fromFields = await handler(
    request({ formId: FORM_A, sheetTab: '오창연', submittedAt: '2026-12-28T20:05:12+09:00', fields }, authHeaders())
  )
  assert.deepEqual(await fromFields.json(), { ok: true, inserted: 1, skipped: 0 })
  const row = [...state.rows.values()].find((r) => r.source_key === `${FORM_A}:2026-12-28T11:05:12.000Z`)
  assert.ok(row)
  assert.equal(row.yes_count, 6)
  assert.equal(row.customer_name, '홍길동')
  assert.equal(row.answers.items[9].detail, '월 100만원')

  // 빈 배열 — 200, 저장 시도 없음
  const callsBefore = state.upsertCalls.length
  const empty = await handler(request([], authHeaders()))
  assert.equal(empty.status, 200)
  assert.deepEqual(await empty.json(), { ok: true, inserted: 0, skipped: 0 })
  assert.equal(state.upsertCalls.length, callsBefore)
})

test('잘못된 요청 — GET 405 · OPTIONS 200+CORS · 본문 오류 400 · 상한 초과 413 · 서버 설정 없음 503', async () => {
  resetEnv()
  makeBackend()

  const get = await handler(request(undefined, {}, 'GET'))
  assert.equal(get.status, 405)
  assert.equal((await get.json()).ok, false)

  const options = await handler(request(undefined, {}, 'OPTIONS'))
  assert.equal(options.status, 200)
  assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*')
  assert.match(options.headers.get('Access-Control-Allow-Headers'), /x-webhook-token/)

  for (const badBody of ['not json', '"text"', '123', 'true', 'null']) {
    const res = await handler(request(badBody, authHeaders()))
    assert.equal(res.status, 400, badBody)
    assert.deepEqual(await res.json(), { ok: false, error: 'bad request' })
  }

  // 상한(1000건) 초과 → 413
  const tooMany = Array.from({ length: 1001 }, (_, i) => leadB({ submittedAt: null, rowNumber: i + 1 }))
  const big = await handler(request(tooMany, authHeaders()))
  assert.equal(big.status, 413)
  assert.equal((await big.json()).error, 'too many')

  resetEnv({ SUPABASE_SERVICE_ROLE_KEY: '' })
  const noKey = await handler(request(leadA(), authHeaders()))
  assert.equal(noKey.status, 503)
  resetEnv({ SUPABASE_URL: '' })
  const noUrl = await handler(request(leadA(), authHeaders()))
  assert.equal(noUrl.status, 503)
})

test('저장 오류 502 · data 가 null 이면 inserted 0 (모두 skipped) · 오류 로그에 고객 정보·토큰 없음', async () => {
  resetEnv()
  const failing = makeBackend({ upsertError: { code: '42P01', message: 'relation "public.card_check_leads" does not exist' } })
  const { result: failed, logs } = await captureLogs(() => handler(request(leadA(), authHeaders())))
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), { ok: false, error: 'save failed' })
  assert.equal(failing.rows.size, 0)
  const logText = logs.join('\n')
  assert.ok(logText.includes('42P01'))
  for (const secret of ['홍길동', '010-1234-5678', TOKEN]) assert.ok(!logText.includes(secret), secret)

  const nullData = makeBackend({ returnData: 'null' })
  const res = await handler(request([leadA(), leadB()], authHeaders()))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, inserted: 0, skipped: 2 })
  assert.equal(nullData.rows.size, 2, 'DB 에는 들어갔지만 응답에 data 가 없으면 inserted 0 으로 보고')
})
