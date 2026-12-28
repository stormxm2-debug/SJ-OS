/**
 * [팩스 이미 보냄 · KB 고객등록만 진행] 버튼 — 서비스·노출 조건 단위 테스트.
 * 실행: node --test test/kbManualFaxRegister.test.mjs
 *
 * 검증 범위:
 *  1) consent_faxed_at 이 비어 있는 '대기' KB 요청에서만 버튼을 보여 준다(있으면 기존 [KB 승인됨 · 고객등록 진행] 몫)
 *  2) consent_faxed_at 이 없을 때 — 표 UPDATE 한 번으로 consent_faxed_at + register_requested_at 을 함께 기록
 *     (팩스 발송 호출 없음 · 팩스는 다시 보내지 않는다)
 *  3) consent_faxed_at 이 이미 있을 때 — 표 UPDATE 는 0행이고, 기존 RPC(진행 요청)로 이어 간다
 *  4) 표 UPDATE 가 0행이면(요청자 본인 계정·상태 변경) 기존 RPC 두 개(팩스 접수 → 진행 요청)로 폴백
 *  5) 마이그레이션 미적용(42703) · 권한 없음(42501) · RPC 없음 오류 안내
 *  6) 화면 소스 불변식 — 확인 문구 1회([진행]/[취소]) · 버튼 라벨 · 390px 줄바꿈
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const entry = `
import * as svc from './src/renderer/src/services/commercial/registrationService'
import * as pre from './src/renderer/src/services/insurance-claim/registrationPreConsent'
import * as stop from './src/shared/insurance/registrationRegisterNote'
export { svc, pre, stop }
`

const output = await build({
  stdin: { contents: entry, loader: 'ts', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  tsconfig: 'tsconfig.web.json',
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      // Supabase 클라이언트는 테스트용 가짜 객체(globalThis.__SJ_FAKE_CLIENT__)로 바꾼다.
      name: 'stub-supabase-client',
      setup(b) {
        b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'supabase-client-stub', namespace: 'sbx' }))
        b.onLoad({ filter: /.*/, namespace: 'sbx' }, () => ({
          contents: `
            export async function initSupabaseClient() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseClient() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseClientOrNull() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseAnonKey() { return 'anon' }
            export function getFunctionsBaseUrl() { return '' }
            export function getSupabaseConfigStatus() { return { isConfigured: Boolean(globalThis.__SJ_FAKE_CLIENT__) } }
          `,
          loader: 'js'
        }))
      }
    },
    {
      // 웹 푸시 발송은 이 테스트에서 쓰지 않는다.
      name: 'stub-web-push',
      setup(b) {
        b.onResolve({ filter: /push\/webPush$/ }, () => ({ path: 'web-push-stub', namespace: 'wp' }))
        b.onLoad({ filter: /.*/, namespace: 'wp' }, () => ({
          contents: 'export async function sendRegistrationPush() { return undefined }',
          loader: 'js'
        }))
      }
    }
  ]
})

const bundleDir = await mkdtemp(join(tmpdir(), 'sj-kb-manual-fax-'))
const bundleFile = join(bundleDir, 'mod.cjs')
await writeFile(bundleFile, output.outputFiles[0].text, 'utf8')
const mod = createRequire(import.meta.url)(bundleFile)
const { svc, pre, stop } = mod

/**
 * 가짜 Supabase 클라이언트 — update 체인 호출과 rpc 호출을 기록한다.
 * script.update: { data, error } (표 UPDATE 결과)
 * script.rpc(fn, args): { data, error } | throw
 */
function makeClient(script = {}) {
  const calls = { updates: [], rpcs: [] }
  const updateResult = script.update ?? { data: [], error: null }
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'staff-1' } } } }) },
    from(table) {
      const rec = { table, payload: null, eqs: [], iss: [], selects: [] }
      const chain = {
        update(payload) {
          rec.payload = payload
          calls.updates.push(rec)
          return chain
        },
        eq(col, val) {
          rec.eqs.push([col, val])
          return chain
        },
        is(col, val) {
          rec.iss.push([col, val])
          return chain
        },
        select(cols) {
          rec.selects.push(cols)
          return Promise.resolve(updateResult)
        }
      }
      return chain
    },
    async rpc(fn, args) {
      calls.rpcs.push([fn, args])
      if (script.rpc) return script.rpc(fn, args)
      return { data: true, error: null }
    }
  }
  return { client, calls }
}

const REG = 'reg-1'
const useClient = (script) => {
  const made = makeClient(script)
  globalThis.__SJ_FAKE_CLIENT__ = made.client
  return made
}

// ── 1) 노출 조건 — consent_faxed_at 있음/없음 두 경우 ─────────────────────────────

const BASE_VISIBILITY = {
  registrationStatus: 'requested',
  includesKb: true,
  allowPostFaxRegister: true,
  statusLoaded: true,
  consentFaxedAt: undefined,
  faxedAt: undefined,
  registerRequestedAt: undefined,
  kbRegisteredAt: undefined
}

test('노출 조건 — consent_faxed_at 이 비어 있는 대기 KB 요청이면 버튼을 보여 준다', () => {
  assert.equal(pre.showManualFaxRegisterButton(BASE_VISIBILITY), true)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, consentFaxedAt: null }), true)
  // 서명을 받아 둔 상태(팩스는 아직)여도 직접 팩스를 보냈다면 진행할 수 있다
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, faxedAt: null }), true)
})

test('노출 조건 — consent_faxed_at 이 이미 있으면 새 버튼 대신 기존 [KB 승인됨 · 고객등록 진행]이 맡는다', () => {
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, consentFaxedAt: '2026-12-26T01:00:00Z' }), false)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, faxedAt: '2026-12-26T01:00:00Z' }), false)
  // 진행 요청·KB 부분 완료가 이미 있으면 버튼 대신 배지
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, registerRequestedAt: '2026-12-26T01:05:00Z' }), false)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, kbRegisteredAt: '2026-12-26T01:10:00Z' }), false)
})

test('노출 조건 — KB 미포함 · 권한 없음 · 대기 아님 · 상태 조회 전에는 보이지 않는다', () => {
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, includesKb: false }), false)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, allowPostFaxRegister: false }), false)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, registrationStatus: 'done' }), false)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, registrationStatus: 'rejected' }), false)
  assert.equal(pre.showManualFaxRegisterButton({ ...BASE_VISIBILITY, statusLoaded: false }), false)
})

// ── 2) consent_faxed_at 없음 — 표 UPDATE 한 번으로 두 값 기록 ──────────────────

test('consent_faxed_at 없음 — 표 UPDATE 한 번으로 consent_faxed_at + register_requested_at 을 기록(팩스 재발송 없음)', async () => {
  const { calls } = useClient({ update: { data: [{ id: REG }], error: null } })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.deepEqual(res, { ok: true })
  assert.equal(calls.updates.length, 1)
  const u = calls.updates[0]
  assert.equal(u.table, 'customer_registrations')
  assert.ok(u.payload.consent_faxed_at, 'consent_faxed_at 기록')
  assert.ok(u.payload.register_requested_at, 'register_requested_at 기록')
  assert.equal(u.payload.consent_faxed_at, u.payload.register_requested_at, '같은 시각으로 함께 기록')
  assert.ok(!Number.isNaN(Date.parse(u.payload.consent_faxed_at)))
  // 이미 팩스 접수·진행 요청된 행은 건드리지 않는다(대기 + 비어 있을 때만)
  assert.deepEqual(u.eqs, [
    ['id', REG],
    ['status', 'requested']
  ])
  assert.deepEqual(u.iss, [
    ['consent_faxed_at', null],
    ['register_requested_at', null]
  ])
  assert.deepEqual(u.selects, ['id'])
  assert.equal(calls.rpcs.length, 0, '표 UPDATE 로 끝나면 RPC 를 부르지 않는다')
  // 팩스 발송(팩스 엣지함수·팩스 큐)은 호출하지 않는다 — 아래 소스 불변식에서도 확인한다
  delete globalThis.__SJ_FAKE_CLIENT__
})

test('requestKbRegisterAfterManualFax 소스 — 팩스 발송 경로(send-claim-fax·createAndSendFax)를 쓰지 않는다', async () => {
  const src = await readFile(resolve(root, 'src/renderer/src/services/commercial/registrationService.ts'), 'utf8')
  const start = src.indexOf('export async function requestKbRegisterAfterManualFax')
  assert.ok(start > 0)
  const body = src.slice(start)
  assert.match(body, /consent_faxed_at: nowIso/)
  assert.match(body, /register_requested_at: nowIso/)
  assert.match(body, /registration_worker_mark_faxed/)
  assert.match(body, /requestRegistrationAfterFax\(registrationId\)/)
  assert.ok(!body.includes('send-claim-fax'), '팩스 발송 엣지함수를 부르지 않는다')
  assert.ok(!body.includes('createAndSendFax'), '팩스 발송을 하지 않는다')
  assert.ok(!body.includes('sendConsentFax'))
})

// ── 3) consent_faxed_at 있음 — 기존 RPC 경로 ──────────────────────────────────

test('consent_faxed_at 이미 있음 — 표 UPDATE 는 0행(이미 접수), 기존 진행 요청 RPC 가 register_requested_at 을 기록', async () => {
  // 이미 팩스 접수가 있는 요청: '.is(consent_faxed_at, null)' 조건이 맞지 않아 0행
  const { calls } = useClient({
    update: { data: [], error: null },
    rpc: (fn) => (fn === 'registration_worker_mark_faxed' ? { data: true, error: null } : { data: true, error: null })
  })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.deepEqual(res, { ok: true })
  assert.equal(calls.updates.length, 1, '표 UPDATE 는 한 번 시도하지만 0행')
  assert.deepEqual(
    calls.rpcs.map(([fn, args]) => [fn, args]),
    [
      ['registration_worker_mark_faxed', { p_registration_id: REG }],
      ['registration_worker_mark_register_requested', { p_registration_id: REG }]
    ]
  )
  delete globalThis.__SJ_FAKE_CLIENT__
})

test('기존 [KB 승인됨 · 고객등록 진행] 경로(requestRegistrationAfterFax)는 그대로 진행 요청 RPC 하나만 부른다', async () => {
  const { calls } = useClient({ rpc: () => ({ data: true, error: null }) })
  const res = await svc.requestRegistrationAfterFax(REG)
  assert.deepEqual(res, { ok: true })
  assert.equal(calls.updates.length, 0)
  assert.deepEqual(calls.rpcs, [['registration_worker_mark_register_requested', { p_registration_id: REG }]])
  delete globalThis.__SJ_FAKE_CLIENT__
})

// ── 3-1) 워커가 멈춘 뒤 [KB 승인됨 · 고객등록 진행] 다시 누르기 ─────────────────

test('멈춤 판별 — 지금 요청에서 멈췄을 때만 단추를 다시 보여 주고, 새로 요청하면 바로 사라진다', () => {
  const at = '2026-12-28T07:38:31.123456+00:00'
  const again = '2026-12-28T09:00:00.000Z'
  const { registerStopKind, autoRegisterExhaustedMemo, autoRegisterUnconfirmedMemo } = stop
  assert.equal(registerStopKind(autoRegisterExhaustedMemo('KB', at), at), 'stopped')
  assert.equal(registerStopKind(autoRegisterUnconfirmedMemo('KB', at), at), 'unconfirmed')
  assert.equal(registerStopKind(autoRegisterExhaustedMemo('KB', at), again), null)
  assert.equal(registerStopKind(autoRegisterUnconfirmedMemo('KB', at), again), null)
  // 팩스 접수 뒤 자동 시도가 멈춘 건 — 아직 누르기 전에는 멈춤, 처음 누른 뒤에는 진행 대기
  assert.equal(registerStopKind(autoRegisterExhaustedMemo('KB'), undefined), 'stopped')
  assert.equal(registerStopKind(autoRegisterExhaustedMemo('KB'), at), null)
  assert.equal(registerStopKind('[KB자동화] 자동 승인 대기 종료 — 확인번호 없는 예전 메모', at), 'stopped')
  for (const note of [undefined, '', '총무: 자동 승인 대기 종료', '[KB자동화] 동의 승인 대기 중 (재시도 1회 · 다음 확인 10:00)']) {
    assert.equal(registerStopKind(note, at), null, String(note))
  }
})

test('다시 진행 요청 — 화면에서 본 요청 시각 그대로인 대기 건만 새 시각으로 바꾼다(팩스 기록은 그대로)', async () => {
  const before = '2026-12-28T07:38:31.123456+00:00'
  const { calls } = useClient({ update: { data: [{ id: REG }], error: null } })
  assert.deepEqual(await svc.requestRegistrationRetry(REG, before), { ok: true })
  const u = calls.updates[0]
  assert.deepEqual(Object.keys(u.payload), ['register_requested_at'])
  assert.ok(Date.parse(u.payload.register_requested_at) > Date.parse(before))
  assert.deepEqual(u.eqs, [
    ['id', REG],
    ['status', 'requested'],
    ['register_requested_at', before]
  ])
  assert.deepEqual(u.iss, [['kb_registered_at', null]])
  assert.equal(calls.rpcs.length, 0)

  useClient({ update: { data: [], error: null } })
  const changed = await svc.requestRegistrationRetry(REG, before)
  assert.equal(changed.ok, false)
  assert.match(changed.error, /새로고침/)
  useClient({ update: { data: null, error: { code: '42501' } } })
  assert.equal((await svc.requestRegistrationRetry(REG, before)).ok, false)
  delete globalThis.__SJ_FAKE_CLIENT__
})

// ── 4) 표 UPDATE 0행 — RPC 폴백 ────────────────────────────────────────────────

test('표 UPDATE 0행(요청자 본인 계정 등) — 기존 RPC 두 개로 폴백해 팩스 표시 → 진행 요청', async () => {
  const { calls } = useClient({
    update: { data: [], error: { code: '42501', message: 'permission denied' } },
    rpc: () => ({ data: true, error: null })
  })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.deepEqual(res, { ok: true })
  assert.deepEqual(calls.rpcs.map(([fn]) => fn), ['registration_worker_mark_faxed', 'registration_worker_mark_register_requested'])
  delete globalThis.__SJ_FAKE_CLIENT__
})

test('RPC 폴백도 실패(상태 변경 등) — 저장하지 못했다는 안내를 돌려준다', async () => {
  useClient({
    update: { data: [], error: null },
    rpc: (fn) => {
      if (fn === 'registration_worker_mark_faxed') return { data: false, error: null }
      return { data: false, error: null }
    }
  })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.equal(res.ok, false)
  assert.match(res.error, /고객등록을 진행할 수 없습니다/)
  delete globalThis.__SJ_FAKE_CLIENT__
})

// ── 5) 오류 안내 ──────────────────────────────────────────────────────────────

test('마이그레이션 미적용(42703: register_requested_at 없음) — SQL 파일명과 함께 안내한다', async () => {
  const { calls } = useClient({
    update: { data: null, error: { code: '42703', message: 'column customer_registrations.register_requested_at does not exist' } }
  })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.equal(res.ok, false)
  assert.match(res.error, /20261225_kb_register_requested_at\.sql/)
  assert.equal(calls.rpcs.length, 0, '컬럼이 없으면 RPC 로 넘어가지 않는다')
  delete globalThis.__SJ_FAKE_CLIENT__
})

test('권한 없음(42501) — 요청자 본인 또는 대표·관리자·총무만 가능하다고 안내한다', async () => {
  useClient({
    update: { data: [], error: { code: '42501' } },
    rpc: () => ({ data: null, error: { code: '42501', message: '재직 직원 계정만' } })
  })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.equal(res.ok, false)
  assert.match(res.error, /요청자 본인 또는 대표·관리자·총무만/)
  delete globalThis.__SJ_FAKE_CLIENT__
})

test('RPC 미적용(PGRST202) — 진행 요청 RPC 가 없다는 안내(마이그레이션 파일명)를 그대로 돌려준다', async () => {
  useClient({
    update: { data: [], error: null },
    rpc: (fn) => {
      if (fn === 'registration_worker_mark_faxed') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
      return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
    }
  })
  const res = await svc.requestKbRegisterAfterManualFax(REG)
  assert.equal(res.ok, false)
  assert.match(res.error, /20261225_kb_register_requested_at\.sql/)
  delete globalThis.__SJ_FAKE_CLIENT__
})

// ── 6) 화면 소스 불변식 ───────────────────────────────────────────────────────

test('화면 — [팩스 이미 보냄 · KB 고객등록만 진행] 버튼 · 확인 문구 1회 · [진행]/[취소] · 상태 배지 전환', async () => {
  const comp = await readFile(resolve(root, 'src/renderer/src/components/customer/KbPreConsentStatus.tsx'), 'utf8')
  // 버튼 라벨과 보조(테두리) 스타일
  assert.ok(comp.includes('팩스 이미 보냄 · KB 고객등록만 진행'))
  assert.match(comp, /data-testid="kb-manual-fax-register-btn"/)
  const tagAt = comp.indexOf('data-testid="kb-manual-fax-register-btn"')
  const btnTag = comp.slice(comp.lastIndexOf('<button', tagAt), comp.indexOf('>', tagAt) + 1)
  assert.match(btnTag, /border border-\[#93c5fd\] bg-white/, '파란 기본 버튼이 아닌 보조(테두리) 버튼')
  // 확인 문구 — 동의서 팩스를 이미 보낸 경우에만, 팩스 재발송 없이 고객등록만
  assert.ok(comp.includes('동의서 팩스를 이미 보내신 경우에만 눌러 주세요.'))
  assert.ok(comp.includes('팩스는 다시 보내지 않고 KB 전산 고객등록만 자동으로 진행합니다.'))
  assert.match(comp, /data-testid="kb-manual-fax-confirm"/)
  assert.match(comp, /role="alertdialog"/)
  assert.match(comp, />\s*\{busy \? '요청 저장 중…' : '진행'\}\s*</, '확인창 [진행] 버튼')
  assert.match(comp, />\s*취소\s*<\/button>/, '확인창 [취소] 버튼')
  // 노출 조건 도우미 · 서비스 함수 연결 · 진행 대기 배지
  assert.match(comp, /showManualFaxRegisterButton\(/)
  assert.match(comp, /requestKbRegisterAfterManualFax\(reg\.id\)/)
  assert.match(comp, /⏳ 고객등록 진행 대기 중/)
  assert.match(comp, /break-words/, '390px 에서 긴 확인 문구 줄바꿈')
  assert.match(comp, /basis-full/, '확인창은 카드 너비 전체')
  // 기존 [KB 승인됨 · 고객등록 진행] 버튼은 그대로 남아 있다(consent_faxed_at 이 있을 때)
  assert.match(comp, /KB 승인됨 · 고객등록 진행/)
  assert.match(comp, /requestRegistrationAfterFax\(reg\.id\)/)
  // 패널이 allowPostFaxRegister 를 그대로 넘긴다
  const panel = await readFile(resolve(root, 'src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx'), 'utf8')
  assert.ok(panel.includes('<KbPreConsentStatus reg={reg} insurers={insurerNames} hideInsurerList allowPostFaxRegister={allowPostFaxRegister}'))
})
