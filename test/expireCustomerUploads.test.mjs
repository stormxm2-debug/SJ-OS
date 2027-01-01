/**
 * 고객이 링크로 올린 진료 자료의 30일 뒤 삭제.
 *  - 가짜 저장소로: 무엇을 지우고 무엇을 남기는지, 지우지 못했을 때 목록을 비우지 않는지
 *  - 고립 SQL 엔진(PGlite)으로: 예약 SQL 이 지난 기록만 비우는지 (운영 DB 는 읽지 않는다)
 * 실행: SJ_HEALTH_SQL_QA_DIR=<pglite 설치 폴더> node --test test/expireCustomerUploads.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({ entryPoints: [join(root, 'supabase/functions/expire-customer-uploads/expire.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const X = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

const require = createRequire(import.meta.url)
let PGlite
try {
  ;({ PGlite } = require('@electric-sql/pglite'))
} catch {
  if (process.env.SJ_HEALTH_SQL_QA_DIR) ({ PGlite } = require(join(process.env.SJ_HEALTH_SQL_QA_DIR, 'node_modules/@electric-sql/pglite')))
}
const skip = !PGlite && '격리 SQL QA 엔진 미설치'

const STAFF = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'
const path = (n, staff = STAFF) => `${staff}/${String(n).repeat(8)}-2222-4333-8444-555555555555.pdf`
const NOW = Date.parse('2027-03-01T00:00:00Z')

/** 부른 순서대로 답을 돌려주는 가짜 관리자 클라이언트. 걸러내는 조건도 적어 둔다. */
function fakeAdmin({ uploads = [], links = [], removeError = null, updateError = null } = {}) {
  const log = { filters: [], removed: [], updates: [] }
  const answers = [uploads, links]
  return {
    log,
    from: () => ({
      select() {
        const filters = []
        log.filters.push(filters)
        const data = answers[log.filters.length - 1]
        const q = { then: (ok) => ok({ data, error: null }) }
        for (const op of ['eq', 'neq', 'not', 'lt', 'order', 'limit']) q[op] = (...a) => (filters.push([op, ...a]), q)
        return q
      },
      update: (patch) => ({ eq: async (_c, id) => (log.updates.push({ id, patch }), { error: updateError }) })
    }),
    storage: { from: (bucket) => ({ remove: async (paths) => (log.removed.push({ bucket, paths }), { error: removeError }) }) }
  }
}

test('고객이 올린 파일을 지우고, 읽은 결과와 목록을 비우되 동의 기록은 남긴다', async () => {
  const meta = { kind: 'medicine', source: 'customer-link', consentAt: '2027-01-01', files: [{ path: path(1) }, { path: path(2) }] }
  const admin = fakeAdmin({ uploads: [{ id: 'u1', staff_id: STAFF, provider: 'upload', request_meta: meta }] })
  const res = await X.expireCustomerUploads(admin, NOW)
  assert.deepEqual(res, { ok: true, rows: 1, files: 2, failed: 0 })
  assert.deepEqual(admin.log.removed, [{ bucket: 'customer-files', paths: [path(1), path(2)] }])
  const { patch } = admin.log.updates[0]
  assert.equal(patch.result, null)
  assert.equal(patch.two_way, null)
  assert.equal(patch.status, 'expired')
  assert.deepEqual(patch.request_meta, { ...meta, files: [], filesDeletedAt: new Date(NOW).toISOString() })
})

test('찾는 조건 — 30일이 지난 고객 링크 자료만 (직원이 올린 것은 찾지 않는다)', async () => {
  const admin = fakeAdmin()
  await X.expireCustomerUploads(admin, NOW)
  const [uploads, links] = admin.log.filters
  const cutoff = new Date(NOW - 30 * 86400000).toISOString()
  assert.ok(uploads.some((f) => f.join('|') === 'eq|request_meta->>source|customer-link'))
  assert.ok(uploads.some((f) => f.join('|') === `lt|consent_at|${cutoff}`))
  assert.ok(links.some((f) => f.join('|') === 'eq|provider|upload-link'))
  assert.ok(links.some((f) => f.join('|') === `lt|created_at|${cutoff}`))
})

test('올리다 그만둔 파일도 지운다 — 링크 줄의 상태는 바꾸지 않는다', async () => {
  const admin = fakeAdmin({ links: [{ id: 'l1', staff_id: STAFF, provider: 'upload-link', request_meta: { signedCount: 1, signedPaths: [path(3)] } }] })
  const res = await X.expireCustomerUploads(admin, NOW)
  assert.equal(res.files, 1)
  const { patch } = admin.log.updates[0]
  assert.deepEqual(Object.keys(patch), ['request_meta'])
  assert.deepEqual(patch.request_meta.signedPaths, [])
})

test('다른 직원 폴더·이상한 경로는 지우지 않는다', () => {
  const row = { id: 'u', staff_id: STAFF, provider: 'upload', request_meta: { files: [{ path: path(4, OTHER) }, { path: '../x.pdf' }, {}, null, { path: path(5) }, { path: path(5) }] } }
  assert.deepEqual(X.pathsToDelete(row), [path(5)])
  assert.deepEqual(X.pathsToDelete({ ...row, staff_id: null }), [])
})

test('파일을 지우지 못하면 목록을 비우지 않고 실패로 알린다', async () => {
  const admin = fakeAdmin({ uploads: [{ id: 'u1', staff_id: STAFF, provider: 'upload', request_meta: { files: [{ path: path(1) }] } }], removeError: { message: 'x' } })
  const res = await X.expireCustomerUploads(admin, NOW)
  assert.deepEqual(res, { ok: false, rows: 0, files: 0, failed: 1 })
  assert.equal(admin.log.updates.length, 0)
})

test('함수 — 비밀값을 확인한 뒤에만 움직이고, 로그에 개인정보를 남기지 않는다', async () => {
  const fn = await readFile(join(root, 'supabase/functions/expire-customer-uploads/index.ts'), 'utf8')
  assert.ok(fn.indexOf("rpc('check_cron_secret'") < fn.indexOf('await expireCustomerUploads('))
  assert.ok(fn.includes("if (okAuth !== true) return json({ ok: false, error: 'unauthorized' }, 401)"))
  assert.equal((fn.match(/console\./g) ?? []).length, 1)
})

test('예약 SQL — 30일 지난 완료·실패 기록만 비우고, 두 번 적용해도 예약은 하나씩', { skip }, async () => {
  const db = new PGlite()
  const sql = await readFile(join(root, 'supabase/migrations/20270102_health_record_retention.sql'), 'utf8')
  await db.exec(`
    create schema cron;
    create table cron.job (jobname text primary key, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
      insert into cron.job values (n, s, c) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
      select 1::bigint
    $$;
    create table public.health_record_requests (id text primary key, status text, result jsonb, two_way jsonb, created_at timestamptz);
    insert into public.health_record_requests values
      ('old-done',   'completed', '{"a":1}', null,      now() - interval '31 days'),
      ('old-fail',   'failed',    null,      '{"b":1}', now() - interval '31 days'),
      ('old-fail-e', 'failed',    null,      null,      now() - interval '31 days'),
      ('old-wait',   'consented', null,      null,      now() - interval '31 days'),
      ('new-done',   'completed', '{"a":1}', null,      now() - interval '29 days'),
      ('new-fail',   'failed',    null,      '{"b":1}', now() - interval '29 days');
  `)
  await db.exec(sql)
  await db.exec(sql)
  const jobs = (await db.query('select jobname, command from cron.job order by jobname')).rows
  assert.deepEqual(jobs.map((j) => j.jobname), ['expire-health-records-30d', 'sj-expire-customer-uploads'])
  assert.ok(jobs[1].command.includes('/functions/v1/expire-customer-uploads'))
  await db.exec(jobs[0].command)
  const rows = (await db.query('select id, status, result is not null as r, two_way is not null as t from public.health_record_requests order by id')).rows
  assert.deepEqual(rows, [
    { id: 'new-done', status: 'completed', r: true, t: false },
    { id: 'new-fail', status: 'failed', r: false, t: true },
    { id: 'old-done', status: 'expired', r: false, t: false },
    { id: 'old-fail', status: 'failed', r: false, t: false },
    { id: 'old-fail-e', status: 'failed', r: false, t: false },
    { id: 'old-wait', status: 'consented', r: false, t: false }
  ])
  await db.close()
})
