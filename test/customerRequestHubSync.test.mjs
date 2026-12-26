/**
 * 고객 '내 요청 한 장' — 서버 동기화 · 책임자 · 보안 단위 테스트.
 *  1) 책임성 기본값(담당자·처리기한·인계 상태)과 지연/미처리 배지
 *  2) 완료 증빙 개인정보 검사
 *  3) 토큰 링크(무작위 토큰) — 주소 읽기/빌드, 서버 토큰 링크 우선
 *  4) 공개 응답 최소 반환(이름 재가림·추가 필드 무시·만료/폐기 안내)
 *  5) 서버 허브 행 → 기록, 기기 기록과 합치기
 *  6) 표/RPC 가 없을 때(42P01 · PGRST205 · PGRST202 · 404) 조용한 localStorage 폴백
 *  7) 서버 쓰기(새 허브 토큰·항목 저장·개인정보 링크 제외·실패 시 정리·폐기)
 * 실행: node --test test/customerRequestHubSync.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const entry = `
export * as H from './src/renderer/src/services/customer-hub/customerRequestHub.ts'
export * as S from './src/renderer/src/services/customer-hub/customerRequestHubSync.ts'
`

const output = await build({
  stdin: { contents: entry, loader: 'ts', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      // Supabase 클라이언트는 테스트용 가짜 객체(globalThis.__SJ_FAKE_CLIENT__)로 바꾼다.
      name: 'stub-supabase-client',
      setup(b) {
        b.onResolve({ filter: /commercial\/supabaseClient$/ }, () => ({ path: 'supabase-client-stub', namespace: 'sbx' }))
        b.onLoad({ filter: /.*/, namespace: 'sbx' }, () => ({
          contents: `
            export async function initSupabaseClient() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseClient() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseClientOrNull() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
          `,
          loader: 'js'
        }))
      }
    }
  ]
})

const dir = await mkdtemp(join(tmpdir(), 'sj-customer-hub-sync-'))
const file = join(dir, 'mod.cjs')
await writeFile(file, output.outputFiles[0].text, 'utf8')
const { H, S } = createRequire(import.meta.url)(file)

const HIRA_AUTH = 'https://sj-invest.pages.dev/?hira-auth=1&r=11111111-2222-4333-8444-555555555555&t=tok_abc123'
const TOKEN = 'ab12cd34'.repeat(8) // 64 hex — 서버 기본 토큰 모양
const STAFF = '11111111-2222-4333-8444-555555555555'

function makeFake(cfg = {}) {
  const calls = { ops: [], rpcs: [] }
  const session = cfg.session === undefined ? { user: { id: 'u-1' } } : cfg.session
  function resolveQuery(table, ctx) {
    calls.ops.push({
      table,
      op: ctx.op,
      payload: ctx.payload,
      eqs: ctx.eqs,
      selectCols: ctx.selectCols,
      upsertOpts: ctx.upsertOpts
    })
    if (table === 'profiles') return cfg.profilesResult ?? { data: [], error: null }
    if (table === 'customer_request_hubs') {
      if (ctx.op === 'select') {
        if (ctx.selectCols === 'id') return { data: null, error: cfg.probeError ?? null }
        return cfg.hubsSelectResult ?? { data: [], error: null }
      }
      if (ctx.op === 'insert') return cfg.hubInsertResult ?? { data: { id: 'hub-uuid-1', token: TOKEN }, error: null }
      if (ctx.op === 'update') return cfg.hubUpdateResult ?? { data: { id: 'hub-uuid-1', token: TOKEN }, error: null }
      if (ctx.op === 'delete') return cfg.hubDeleteResult ?? { data: null, error: null }
    }
    if (table === 'customer_request_hub_items') {
      if (ctx.op === 'insert') return cfg.itemInsertResult ?? { data: null, error: null }
      if (ctx.op === 'upsert') return cfg.itemUpsertResult ?? { data: null, error: null }
      return cfg.itemsSelectResult ?? { data: [], error: null }
    }
    return { data: null, error: null }
  }
  function from(table) {
    const ctx = { op: 'select', payload: null, eqs: [], selectCols: null, upsertOpts: null }
    const b = {
      select(cols) {
        ctx.selectCols = cols
        return b
      },
      insert(rows) {
        ctx.op = 'insert'
        ctx.payload = rows
        return b
      },
      update(patch) {
        ctx.op = 'update'
        ctx.payload = patch
        return b
      },
      upsert(rows, o) {
        ctx.op = 'upsert'
        ctx.payload = rows
        ctx.upsertOpts = o
        return b
      },
      delete() {
        ctx.op = 'delete'
        return b
      },
      eq(c, v) {
        ctx.eqs.push([c, v])
        return b
      },
      order() {
        return b
      },
      limit() {
        return b
      },
      single() {
        return Promise.resolve(resolveQuery(table, ctx))
      },
      then(res, rej) {
        return Promise.resolve(resolveQuery(table, ctx)).then(res, rej)
      },
      catch(rej) {
        return Promise.resolve(resolveQuery(table, ctx)).catch(rej)
      }
    }
    return b
  }
  const client = {
    auth: { getSession: async () => ({ data: { session } }) },
    from,
    rpc: async (name, args) => {
      calls.rpcs.push({ name, args })
      const h = (cfg.rpc ?? {})[name]
      if (typeof h === 'function') return h(args)
      return h ?? { data: null, error: null }
    }
  }
  return { client, calls }
}

const baseEntry = (over = {}) => ({
  id: 'h_test_1',
  name: '김○수',
  fc: '담당 설계사',
  createdAt: '2026-12-26',
  sentAt: '2026-12-26T03:00:00.000Z',
  items: [{ key: 'claim', state: 'todo' }],
  ...over
})

test('책임성 기본값 — 담당자 있으면 assigned·없으면 pending_handoff, 처리기한 기본 3일 뒤', () => {
  const now = new Date(2026, 11, 26, 10, 0, 0)
  const withStaff = H.defaultHubAccountability({ now, assigneeStaffId: 'u-1', assigneeName: '김세종 설계사' })
  assert.equal(withStaff.dueAt, '2026-12-29')
  assert.equal(withStaff.handoffStatus, 'assigned')
  assert.equal(withStaff.assigneeStaffId, 'u-1')
  assert.equal(withStaff.assigneeName, '김세종 설계사')
  assert.equal(withStaff.completedEvidence, '')

  const noStaff = H.defaultHubAccountability({ now })
  assert.equal(noStaff.handoffStatus, 'pending_handoff')
  assert.equal(noStaff.assigneeStaffId, undefined)
  assert.equal(noStaff.dueAt, '2026-12-29')

  assert.equal(H.defaultHubAccountability({ now, dueDays: 7 }).dueAt, '2027-01-02')
  assert.equal(H.addDaysToDateKey('2026-12-31', 1), '2027-01-01')
  assert.equal(H.addDaysToDateKey('bad', 1), '')
})

test('인계 상태·배지 — 지연·미처리(담당자 없음) 강조, 완료 시 증빙 유무', () => {
  const today = '2026-12-26'
  const todo = [{ key: 'claim', state: 'todo' }]
  const done = [{ key: 'claim', state: 'done' }]

  assert.equal(H.effectiveHandoffStatus({ items: todo, assigneeStaffId: 'u-1', dueAt: '2026-12-29' }, today), 'assigned')
  assert.equal(H.effectiveHandoffStatus({ items: todo, assigneeStaffId: 'u-1', dueAt: '2026-12-25' }, today), 'overdue')
  assert.equal(H.effectiveHandoffStatus({ items: todo, dueAt: '2026-12-29' }, today), 'pending_handoff')
  assert.equal(H.effectiveHandoffStatus({ items: todo, assigneeName: '김세종 설계사' }, today), 'assigned', '기기 저장 임시에서도 담당자 이름이 있으면 담당 지정')
  assert.equal(H.effectiveHandoffStatus({ items: done, assigneeStaffId: 'u-1', dueAt: '2026-12-25' }, today), 'assigned', '완료된 건은 기한이 지나도 지연 아님')

  const overdue = H.hubAccountabilityBadge({ items: todo, assigneeStaffId: 'u-1', dueAt: '2026-12-25' }, today)
  assert.equal(overdue.kind, 'overdue')
  assert.equal(overdue.tone, 'danger')
  assert.match(overdue.label, /지연/)

  const unassigned = H.hubAccountabilityBadge({ items: todo, dueAt: '2026-12-29' }, today)
  assert.equal(unassigned.kind, 'unassigned')
  assert.equal(unassigned.tone, 'danger')
  assert.match(unassigned.label, /미처리/)

  assert.equal(H.hubAccountabilityBadge({ items: todo, assigneeStaffId: 'u-1', dueAt: '2026-12-29' }, today).kind, 'assigned')
  assert.equal(H.hubAccountabilityBadge({ items: done }, today).kind, 'done_no_evidence')
  assert.equal(H.hubAccountabilityBadge({ items: done, completedEvidence: '심평원 수신 확인' }, today).kind, 'done_evidence')
  assert.equal(H.HUB_HANDOFF_LABEL.overdue, '지연')
})

test('담당자·처리기한·완료 증빙 바꾸기 — 증빙에 개인정보가 있으면 버린다', () => {
  let list = H.updateHubTrackerAccountability([baseEntry()], 'h_test_1', { assigneeStaffId: 'u-1', assigneeName: '김세종 설계사', dueAt: '2026-12-30' }, '2026-12-26')
  assert.equal(list[0].assigneeStaffId, 'u-1')
  assert.equal(list[0].assigneeName, '김세종 설계사')
  assert.equal(list[0].dueAt, '2026-12-30')
  assert.equal(list[0].handoffStatus, 'assigned')

  list = H.updateHubTrackerAccountability(list, 'h_test_1', { dueAt: '2026-12-25' }, '2026-12-26')
  assert.equal(list[0].handoffStatus, 'overdue', '기한이 지나면 지연')

  list = H.updateHubTrackerAccountability(list, 'h_test_1', { completedEvidence: '주민번호 900101-1234567' }, '2026-12-26')
  assert.equal(list[0].completedEvidence, undefined, '주민번호 모양 증빙은 저장하지 않는다')

  list = H.updateHubTrackerAccountability(list, 'h_test_1', { completedEvidence: 'https://example.com/receipt/1' }, '2026-12-26')
  assert.equal(list[0].completedEvidence, 'https://example.com/receipt/1')

  list = H.updateHubTrackerAccountability(list, 'h_test_1', { dueAt: null }, '2026-12-26')
  assert.equal(list[0].handoffStatus, 'assigned')
  list = H.updateHubTrackerAccountability(list, 'h_test_1', { assigneeStaffId: null, assigneeName: null }, '2026-12-26')
  assert.equal(list[0].handoffStatus, 'pending_handoff')
  assert.equal(list[0].assigneeStaffId, undefined)

  assert.match(H.evidenceProblem('연락처 010-9945-8675'), /휴대폰/)
  assert.match(H.evidenceProblem('https://x.test/?phone=01012345678'), /휴대폰|개인정보/)
  assert.match(H.evidenceProblem('x'.repeat(H.HUB_EVIDENCE_MAX + 1)), /500자/)
  assert.equal(H.evidenceProblem('심평원 진료내역 수신 확인'), null)
  assert.equal(H.evidenceProblem(''), null)
  assert.equal(H.sanitizeCompletedEvidence('010-9945-8675'), '')
  assert.equal(H.sanitizeCompletedEvidence('  확인 메모  '), '확인 메모')

  // status 를 넘기며 완료하면 증빙 유무 배지가 바뀐다
  list = H.updateHubTrackerItem(list, 'h_test_1', 'claim', 'done', '2026-12-26')
  assert.equal(list[0].handoffStatus, 'pending_handoff')
  assert.equal(H.hubAccountabilityBadge(list[0], '2026-12-26').kind, 'done_evidence')
})

test('토큰 링크 — 주소 읽기·빌드, serverToken 이 있으면 [링크 복사]가 토큰 링크', () => {
  assert.equal(H.isValidHubToken(TOKEN), true)
  assert.equal(H.isValidHubToken('12345'), false)
  assert.equal(H.isValidHubToken('010-9945-8675'), false)
  assert.equal(H.isValidHubToken(null), false)

  assert.deepEqual(H.parseHubServerToken(`?hub=1&token=${TOKEN}`), { linked: true, token: TOKEN, error: null })
  assert.deepEqual(H.parseHubServerToken('?hub=1&d=abc'), { linked: true, token: null, error: null })
  assert.deepEqual(H.parseHubServerToken('?view=customer'), { linked: false, token: null, error: null })
  const bad = H.parseHubServerToken('?hub=1&token=bad')
  assert.equal(bad.linked, true)
  assert.equal(bad.token, null)
  assert.match(bad.error, /올바르지/)

  const serverUrl = H.buildServerHubUrl('https://sj-invest.pages.dev/', TOKEN)
  assert.equal(serverUrl, `https://sj-invest.pages.dev/?hub=1&token=${TOKEN}`)
  assert.equal(H.buildHubTrackerUrl('https://sj-invest.pages.dev', baseEntry({ serverToken: TOKEN })), serverUrl)
  assert.ok(H.buildHubTrackerUrl('https://sj-invest.pages.dev', baseEntry()).includes('&d='), '토큰 없으면 예전 d= 링크')
  assert.equal(H.hubPublicLocalId(TOKEN), `srv:${TOKEN.slice(0, 24)}`)
})

test('서버 공개 응답 → 요청서 — 이름 재가림·최소 필드만, 만료/폐기/잘못된 토큰 안내', () => {
  const raw = {
    ok: true,
    name: '김세종',
    fc: '김세종 설계사 01012345678',
    createdAt: '2026-12-26',
    items: [
      { key: 'hira', state: 'todo', url: HIRA_AUTH },
      { key: 'claim', state: 'done' }
    ],
    // 서버가 실수로 더 붙여 보내도 화면 요청서에는 담지 않는다
    id: 'hub-uuid-1',
    token: TOKEN,
    assignee_staff_id: 'u-1',
    completed_evidence: '증빙 메모'
  }
  const res = H.hubPayloadFromServerResponse(TOKEN, raw)
  assert.equal(res.error, null)
  assert.equal(res.payload.name, '김○종', '실제 이름이 와도 다시 가린다')
  assert.equal(res.payload.fc, '김세종 설계사')
  assert.equal(res.payload.id, H.hubPublicLocalId(TOKEN))
  assert.deepEqual(Object.keys(res.payload).sort(), ['createdAt', 'fc', 'id', 'items', 'name'])
  assert.equal(JSON.stringify(res.payload).includes('증빙'), false)
  assert.equal(JSON.stringify(res.payload).includes('u-1'), false)
  assert.equal(JSON.stringify(res.payload).includes('hub-uuid-1'), false)

  // 개인정보 링크가 붙어 오면 항목에서 뺀다 — 심평원은 링크 필수라 항목째 빠진다
  const pii = H.hubPayloadFromServerResponse(TOKEN, {
    ok: true,
    name: '김○수',
    items: [
      { key: 'hira', state: 'todo', url: 'https://x.test/?phone=01012345678' },
      { key: 'claim', state: 'todo', url: 'https://x.test/?password=secret' },
      { key: 'consent', state: 'todo' }
    ]
  })
  assert.deepEqual(pii.payload.items.map((i) => i.key), ['claim', 'consent'])
  assert.equal(pii.payload.items[0].url, undefined)

  assert.equal(H.hubPayloadFromServerResponse(TOKEN, { ok: false, reason: 'expired' }).error, H.HUB_SERVER_REASON_MESSAGE.expired)
  assert.match(H.hubPayloadFromServerResponse(TOKEN, { ok: false, reason: 'revoked' }).error, /폐기/)
  assert.match(H.hubPayloadFromServerResponse(TOKEN, { ok: false, reason: 'invalid' }).error, /올바르지/)
  assert.equal(H.hubPayloadFromServerResponse(TOKEN, { ok: true, items: [] }).payload, null)
  assert.equal(H.hubPayloadFromServerResponse(TOKEN, null).payload, null)
})

test('서버 허브 행 → 기록, 기기 기록과 합치기 — 항목은 더 앞선 상태가 이긴다', () => {
  const row = {
    id: 'hub-uuid-1',
    token: TOKEN,
    display_name: '김○수',
    fc_label: '김○수 설계사',
    created_at: '2026-12-26T03:00:00+00:00',
    updated_at: '2026-12-26T04:00:00+00:00',
    assignee_staff_id: 'u-1',
    due_at: '2026-12-29T14:59:59+00:00',
    handoff_status: 'assigned',
    completed_evidence: '심평원 수신 확인',
    customer_request_hub_items: [
      { item_key: 'hira', state: 'received', url: HIRA_AUTH },
      { item_key: 'claim', state: 'todo', url: null }
    ]
  }
  const se = H.trackerEntryFromServerHub(row)
  assert.equal(se.serverId, 'hub-uuid-1')
  assert.equal(se.serverToken, TOKEN)
  assert.equal(se.name, '김○수')
  assert.equal(se.assigneeStaffId, 'u-1')
  assert.equal(se.dueAt, '2026-12-29', 'timestamptz → 한국 날짜')
  assert.equal(se.createdAt, '2026-12-26')
  assert.equal(se.handoffStatus, 'assigned')
  assert.equal(se.completedEvidence, '심평원 수신 확인')
  assert.equal(H.trackerEntryFromServerHub({ ...row, customer_request_hub_items: [] }), null)

  const local = [
    baseEntry({
      id: 'srv_hub-uuid-1',
      serverId: 'hub-uuid-1',
      serverToken: TOKEN,
      items: [
        { key: 'hira', state: 'todo', url: HIRA_AUTH },
        { key: 'claim', state: 'done' }
      ]
    }),
    baseEntry({ id: 'h_local', name: '박○영', items: [{ key: 'consent', state: 'todo' }] })
  ]
  const merged = H.mergeServerHubs(local, [row])
  assert.equal(merged.length, 2)
  const m = merged.find((e) => e.serverId === 'hub-uuid-1')
  assert.equal(m.items.find((i) => i.key === 'hira').state, 'received')
  assert.equal(m.items.find((i) => i.key === 'claim').state, 'done', '기기에 이미 완료로 찍힌 항목은 유지')
  assert.equal(m.assigneeStaffId, 'u-1')
  assert.ok(merged.some((e) => e.id === 'h_local'), '기기 전용 기록은 그대로 둔다')
  assert.equal(merged[0].serverToken, TOKEN)
})

test('표가 없으면 조용히 기기 저장(임시) 폴백 — 던지지 않는다(오류 배너 없음)', async () => {
  for (const err of [
    { code: '42P01', message: 'relation "public.customer_request_hubs" does not exist' },
    { code: 'PGRST205', message: "Could not find the table 'public.customer_request_hubs' in the schema cache" },
    { code: 'PGRST202', message: 'Could not find the function public.get_customer_request_hub(p_token) in the schema cache' },
    { code: '404', message: 'Not Found', status: 404 }
  ]) {
    assert.equal(S.isHubSchemaMissing(err), true, JSON.stringify(err))
  }
  assert.equal(S.isHubSchemaMissing({ code: '23505', message: 'duplicate key value' }), false)
  assert.equal(S.isHubSchemaMissing(null), false)

  // probe: 표 없음(PGRST205) → local
  let fake = makeFake({ probeError: { code: 'PGRST205', message: "Could not find the table 'public.customer_request_hubs' in the schema cache" } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.equal(await S.probeHubServer(), 'local')

  // 세션 없음 → local
  fake = makeFake({ session: null })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.equal(await S.probeHubServer(), 'local')

  // 서버 준비됨 → server
  fake = makeFake({ probeError: null })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.equal(await S.probeHubServer(), 'server')

  // 새 허브 저장 중 42P01 → { ok:false, reason:'local' }, throw 없음
  fake = makeFake({ hubInsertResult: { data: null, error: { code: '42P01', message: 'relation "public.customer_request_hubs" does not exist' } } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const r1 = await S.createServerHub(baseEntry())
  assert.equal(r1.ok, false)
  assert.equal(r1.reason, 'local')

  // 목록 조회 PGRST205 → local
  fake = makeFake({ hubsSelectResult: { data: null, error: { code: 'PGRST205', message: 'Could not find the table in the schema cache' } } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const r2 = await S.fetchServerHubs()
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'local')

  // 진짜 오류(타임아웃)는 'error' — 그래도 던지지 않는다
  fake = makeFake({ hubsSelectResult: { data: null, error: { code: '57014', message: 'statement timeout' } } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const r3 = await S.fetchServerHubs()
  assert.equal(r3.ok, false)
  assert.equal(r3.reason, 'error')
})

test('서버 쓰기 — 새 허브는 서버 토큰을 받고, 이름 재가림·개인정보 링크 제외·실패 시 정리', async () => {
  let fake = makeFake({ hubInsertResult: { data: { id: 'hub-uuid-1', token: TOKEN }, error: null } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const rawEntry = baseEntry({
    name: '김세종',
    fc: '김세종 설계사',
    items: [
      { key: 'hira', state: 'todo', url: HIRA_AUTH },
      { key: 'claim', state: 'todo', url: 'https://x.test/?phone=01012345678' }
    ]
  })
  const res = await S.syncEntryToServer(rawEntry)
  assert.equal(res.ok, true)
  assert.equal(res.data.serverId, 'hub-uuid-1')
  assert.equal(res.data.serverToken, TOKEN)

  const hubInsert = fake.calls.ops.find((o) => o.table === 'customer_request_hubs' && o.op === 'insert')
  assert.equal(hubInsert.payload.display_name, '김○종', '서버로 가기 전 이름을 한 번 더 가린다')
  assert.equal(hubInsert.payload.completed_evidence, null)
  assert.equal(hubInsert.payload.handoff_status, 'pending_handoff')
  assert.equal(hubInsert.payload.assignee_staff_id, null)

  const itemsInsert = fake.calls.ops.find((o) => o.table === 'customer_request_hub_items' && o.op === 'insert')
  assert.deepEqual(itemsInsert.payload.map((r) => r.item_key), ['hira', 'claim'])
  assert.equal(itemsInsert.payload[0].hub_id, 'hub-uuid-1')
  assert.equal(itemsInsert.payload[0].url, HIRA_AUTH)
  assert.equal(itemsInsert.payload[1].url, null, '개인정보 링크는 서버에 싣지 않는다')

  // serverId 가 있으면 update + 항목 upsert
  fake = makeFake({ hubUpdateResult: { data: { id: 'hub-uuid-1', token: TOKEN }, error: null } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const upd = await S.syncEntryToServer(
    baseEntry({
      serverId: 'hub-uuid-1',
      assigneeStaffId: STAFF,
      assigneeName: '김세종 설계사',
      dueAt: '2026-12-29',
      handoffStatus: 'assigned',
      completedEvidence: '확인 메모',
      items: [{ key: 'claim', state: 'done' }]
    })
  )
  assert.equal(upd.ok, true)
  const hubUpdate = fake.calls.ops.find((o) => o.table === 'customer_request_hubs' && o.op === 'update')
  assert.equal(hubUpdate.payload.assignee_staff_id, STAFF)
  assert.equal(hubUpdate.payload.due_at, '2026-12-29T14:59:59.000Z', '처리기한은 그날 끝(KST)으로 저장')
  assert.equal(hubUpdate.payload.handoff_status, 'assigned')
  assert.equal(hubUpdate.payload.completed_evidence, '확인 메모')
  assert.deepEqual(hubUpdate.eqs[0], ['id', 'hub-uuid-1'])
  const upsert = fake.calls.ops.find((o) => o.table === 'customer_request_hub_items' && o.op === 'upsert')
  assert.deepEqual(upsert.upsertOpts, { onConflict: 'hub_id,item_key' })
  assert.equal(upsert.payload[0].hub_id, 'hub-uuid-1')
  assert.equal(upsert.payload[0].state, 'done')

  // 기한 지난 미완료는 overdue 로 저장
  fake = makeFake({ hubUpdateResult: { data: { id: 'hub-uuid-1' }, error: null } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  await S.updateServerHub(baseEntry({ serverId: 'hub-uuid-1', assigneeStaffId: STAFF, dueAt: '2026-12-01', items: [{ key: 'claim', state: 'todo' }] }))
  assert.equal(fake.calls.ops.find((o) => o.op === 'update').payload.handoff_status, 'overdue')

  // 항목 저장 실패 시 빈 허브를 지운다
  fake = makeFake({
    hubInsertResult: { data: { id: 'hub-uuid-9', token: TOKEN }, error: null },
    itemInsertResult: { data: null, error: { code: '42501', message: 'permission denied' } }
  })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const failed = await S.createServerHub(baseEntry())
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'error')
  assert.ok(fake.calls.ops.some((o) => o.table === 'customer_request_hubs' && o.op === 'delete' && o.eqs[0][1] === 'hub-uuid-9'))

  // 데모 계정 id(u-kim 등)는 담당자 외래키로 보내지 않는다(실제 프로필 uuid 만)
  fake = makeFake({ hubUpdateResult: { data: { id: 'hub-uuid-1' }, error: null } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  await S.updateServerHub(baseEntry({ serverId: 'hub-uuid-1', assigneeStaffId: 'u-kim', assigneeName: '김세종 설계사', items: [{ key: 'claim', state: 'todo' }] }))
  assert.equal(fake.calls.ops.find((o) => o.op === 'update').payload.assignee_staff_id, null)
  assert.equal(S.isStaffUuid('u-kim'), false)
  assert.equal(S.isStaffUuid('11111111-2222-4333-8444-555555555555'), true)

  // 링크 폐기 — revoked_at 을 기록한다
  fake = makeFake({ hubUpdateResult: { data: { revoked_at: '2026-12-26T05:00:00.000Z' }, error: null } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const rv = await S.revokeServerHub({ serverId: 'hub-uuid-1' })
  assert.equal(rv.ok, true)
  assert.equal(rv.data.revokedAt, '2026-12-26T05:00:00.000Z')
  assert.ok(fake.calls.ops.find((o) => o.op === 'update').payload.revoked_at)
})

test('고객 공개 RPC — 최소 반환 · 만료/폐기 거절 · SQL 미적용은 안내 문구(배너 아님)', async () => {
  let fake = makeFake({
    rpc: {
      get_customer_request_hub: () => ({
        data: { ok: true, name: '김○수', fc: '담당 설계사', createdAt: '2026-12-26', items: [{ key: 'claim', state: 'todo' }] },
        error: null
      })
    }
  })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const pub = await S.loadHubServerPublic(TOKEN)
  assert.equal(pub.error, null)
  assert.equal(pub.payload.name, '김○수')
  assert.equal(fake.calls.rpcs[0].name, 'get_customer_request_hub')
  assert.deepEqual(fake.calls.rpcs[0].args, { p_token: TOKEN })

  fake = makeFake({ rpc: { get_customer_request_hub: () => ({ data: { ok: false, reason: 'expired' }, error: null }) } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.match((await S.loadHubServerPublic(TOKEN)).error, /만료/)

  fake = makeFake({ rpc: { get_customer_request_hub: () => ({ data: { ok: false, reason: 'revoked' }, error: null }) } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.match((await S.loadHubServerPublic(TOKEN)).error, /폐기/)

  // SQL 미적용(PGRST202) → 오류 배너가 아니라 "지금은 링크를 확인할 수 없어요" 안내
  fake = makeFake({
    rpc: { get_customer_request_hub: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' } }) }
  })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const missing = await S.loadHubServerPublic(TOKEN)
  assert.equal(missing.payload, null)
  assert.equal(missing.error, H.HUB_SERVER_REASON_MESSAGE.unavailable)

  // 잘못된 토큰 모양은 RPC 전에 거절
  assert.match((await S.loadHubServerPublic('bad')).error, /올바르지/)

  // 항목 접수 ack — todo → received 만
  fake = makeFake({ rpc: { ack_customer_request_hub_item: () => ({ data: { ok: true, key: 'claim', state: 'received' }, error: null }) } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const ack = await S.ackHubItemServer(TOKEN, 'claim')
  assert.deepEqual(ack, { ok: true, state: 'received' })
  assert.deepEqual(fake.calls.rpcs[0].args, { p_token: TOKEN, p_item_key: 'claim' })

  fake = makeFake({ rpc: { ack_customer_request_hub_item: () => ({ data: { ok: false, reason: 'expired' }, error: null }) } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.equal((await S.ackHubItemServer(TOKEN, 'claim')).ok, false)
})

test('담당자 목록 — 재직 직원만, 실패하면 빈 목록', async () => {
  let fake = makeFake({
    profilesResult: {
      data: [
        { id: 'u-1', name: '김세종', role: 'sales', status: 'active' },
        { id: 'u-2', name: '퇴사자', role: 'sales', status: 'inactive' },
        { id: 'u-3', name: '박지훈', role: 'owner' }
      ],
      error: null
    }
  })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  const staff = await S.listAssignableStaff()
  assert.deepEqual(staff.map((s) => s.id), ['u-1', 'u-3'])

  fake = makeFake({ profilesResult: { data: null, error: { code: '42501', message: 'permission denied' } } })
  globalThis.__SJ_FAKE_CLIENT__ = fake.client
  assert.deepEqual(await S.listAssignableStaff(), [])
})
