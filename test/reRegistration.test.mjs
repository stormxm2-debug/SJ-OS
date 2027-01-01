/**
 * 재고객등록 — 등록일·중복 요청·이미 있는 고객 판단과 요청 서비스 단위 테스트.
 * 실행: node --test test/reRegistration.test.mjs  (실서버 접속 없음)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stub = (name, filter, contents) => ({
  name,
  setup(b) {
    b.onResolve({ filter }, () => ({ path: name, namespace: name }))
    b.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  }
})
const out = await build({
  stdin: {
    contents: `
      export * from './src/shared/insurance/reRegistration'
      export { createRegistration } from './src/renderer/src/services/commercial/registrationService'
    `,
    loader: 'ts',
    resolveDir: root
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    stub(
      'sb-stub',
      /supabaseClient$/,
      'export async function initSupabaseClient() {} export function getSupabaseClient() { return globalThis.__RR_CLIENT__ }'
    ),
    stub('push-stub', /push\/webPush$/, 'export async function sendRegistrationPush() {}')
  ]
})
const file = join(await mkdtemp(join(tmpdir(), 'sj-rereg-')), 'mod.cjs')
await writeFile(file, out.outputFiles[0].text, 'utf8')
const m = createRequire(import.meta.url)(file)

const req = (over) => ({ id: 'a', customerId: 'c1', insurers: ['KB손해보험'], status: 'done', requestedAt: '2026-12-01T00:00:00Z', processedAt: '2026-12-02T00:00:00Z', ...over })

test('등록일은 완료된 요청 중 가장 나중 것이다 — 반려·대기는 세지 않는다', () => {
  const history = [
    req({ id: 'r', status: 'rejected', processedAt: '2026-12-30T00:00:00Z' }),
    req({ id: 'old' }),
    req({ id: 'new', insurers: ['삼성화재', 'KB손보'], processedAt: '2026-12-20T00:00:00Z' })
  ]
  assert.equal(m.lastRegisteredAt(history, 'KB손해보험'), '2026-12-20T00:00:00Z')
  assert.equal(m.lastRegisteredAt(history, '흥국화재'), undefined)
})

test('대기 중인 요청과 겹친 보험사만 찾는다', () => {
  const open = req({ id: 'o', status: 'requested', processedAt: undefined, insurers: ['KB손보', 'DB손해보험'] })
  assert.deepEqual(m.findOpenRequest([req({}), open], ['KB손해보험', '삼성화재']).insurers, ['KB손해보험'])
  assert.equal(m.findOpenRequest([req({}), open], ['삼성화재', '삼성생명']), undefined)
  assert.equal(m.findOpenRequest([req({})], ['KB손해보험']), undefined)
})

test('재등록 표시 — 먼저 등록을 마친 같은 고객·같은 보험사만', () => {
  const first = req({ id: 'first' })
  const again = req({ id: 'again', status: 'requested', requestedAt: '2027-01-01T00:00:00Z', processedAt: undefined, insurers: ['KB손해보험', '흥국화재'] })
  const other = req({ id: 'other', customerId: 'c2', requestedAt: '2027-01-01T00:00:00Z' })
  const all = [other, again, first]
  assert.deepEqual(m.reRegisteredInsurers(again, all), ['KB손해보험'])
  assert.deepEqual(m.reRegisteredInsurers(first, all), [])
  assert.deepEqual(m.reRegisteredInsurers(other, all), [])
})

test('주민번호 13자리가 같을 때만 이미 있는 고객이다', () => {
  const customers = [{ id: '1' }, { id: '2', rrn: '900101-1000000' }]
  assert.equal(m.findCustomerByRrn(customers, '9001011000000').id, '2')
  assert.equal(m.findCustomerByRrn(customers, '900101-1'), undefined)
  assert.equal(m.findCustomerByRrn(customers, ''), undefined)
})

function client(rows, error = null) {
  const inserted = []
  globalThis.__RR_CLIENT__ = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }) },
    from: () => ({
      select: () => ({ eq: () => ({ order: async () => ({ data: rows, error }) }) }),
      insert: (row) => {
        inserted.push(row)
        return { select: () => ({ single: async () => ({ data: { id: `n${inserted.length}` }, error: null }) }) }
      }
    })
  }
  return inserted
}
const row = (over) => ({ id: 'x', customer_id: 'c1', insurers: ['KB손해보험'], status: 'done', requested_at: '2026-12-01T00:00:00Z', processed_at: '2026-12-02T00:00:00Z', ...over })

test('이미 등록된 보험사도 다시 요청할 수 있다', async () => {
  const inserted = client([row({})])
  assert.deepEqual(await m.createRegistration('c1', ['KB손해보험']), { ok: true, id: 'n1' })
  assert.equal(inserted.length, 1)
})

test('같은 보험사가 대기 중이면 만들지 않고 그 요청을 알려 준다', async () => {
  const inserted = client([row({ id: 'open', status: 'requested', processed_at: null, insurers: ['KB손해보험', '삼성화재'] })])
  const res = await m.createRegistration('c1', ['KB손해보험', '흥국화재'])
  assert.equal(res.ok, false)
  assert.deepEqual(res.open, { id: 'open', requestInsurers: ['KB손해보험', '삼성화재'], insurers: ['KB손해보험'] })
  assert.equal(inserted.length, 0)
})

test('버튼을 빠르게 두 번 눌러도 1건 — 확인을 못 하면 만들지 않는다', async () => {
  let inserted = client([])
  const both = await Promise.all([m.createRegistration('c1', ['KB손해보험']), m.createRegistration('c1', ['KB손해보험'])])
  assert.deepEqual(both.map((r) => r.ok), [true, false])
  assert.equal(inserted.length, 1)
  inserted = client(null, { message: 'x' })
  assert.equal((await m.createRegistration('c1', ['KB손해보험'])).ok, false)
  assert.equal(inserted.length, 0)
})
