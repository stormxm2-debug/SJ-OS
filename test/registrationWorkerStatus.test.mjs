/**
 * 고객등록 PC 워커 상태 배지 — 판정(4종)·문구·읽기 서비스 단위 테스트.
 * 실행: node --test test/registrationWorkerStatus.test.mjs
 *
 * 검증 범위:
 *  1) 상태 분류 — online-busy · online-idle · offline(신호 끊김/정상 종료) · never
 *  2) 3분 경계 · 시계가 앞선 경우 · 깨진 값
 *  3) 문구 — 4종 라벨, 지난 시간 표기(방금 전/N분 전/N시간 전/N일 전)
 *  4) 읽기 — 로그인한 본인 키(registration_worker_slot:<staff_id>)만 app_settings 에서 읽는다
 *  5) 표시에는 PC 이름·고객 정보·비밀값이 없다 · 고객등록 현황 맨 위 배지 · 30초 자동 갱신(화면이 보일 때만)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const entry = `
import * as st from './src/renderer/src/services/commercial/registrationWorkerStatus'
import { fetchRegistrationWorkerSlot } from './src/renderer/src/services/commercial/registrationWorkerStatusService'
export { st, fetchRegistrationWorkerSlot }
`

const output = await build({
  stdin: { contents: entry, loader: 'ts', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  tsconfig: 'tsconfig.web.json',
  logLevel: 'silent',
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
    }
  ]
})
const dir = await mkdtemp(join(tmpdir(), 'sj-worker-status-'))
const file = join(dir, 'mod.cjs')
await writeFile(file, output.outputFiles[0].text, 'utf8')
const mod = await import(file)
const { st } = mod

const NOW = Date.parse('2026-12-26T08:00:00Z')
const iso = (msAgo) => new Date(NOW - msAgo).toISOString()
const slot = (over = {}) =>
  JSON.stringify({
    v: 1,
    holder: { id: 'pc-1', name: 'HOME-PC', since: iso(3_600_000) },
    busy: false,
    beat: iso(30_000),
    next: null,
    ...over
  })

test('상태 분류 — holder 있음 + busy → online-busy · holder 있음 + !busy → online-idle', () => {
  const busy = st.classifyRegistrationWorkerStatus(slot({ busy: true, beat: iso(20_000) }), NOW)
  assert.equal(busy.kind, 'online-busy')
  assert.equal(busy.ageMs, 20_000)
  assert.equal(busy.lastSeenAt, NOW - 20_000)
  assert.equal(st.registrationWorkerStatusLabel(busy), '🟢 PC 워커 켜짐 · 작업 중')

  const idle = st.classifyRegistrationWorkerStatus(slot({ busy: false, beat: iso(45_000) }), NOW)
  assert.equal(idle.kind, 'online-idle')
  assert.equal(st.registrationWorkerStatusLabel(idle), '🟢 PC 워커 켜짐 · 방금 전')

  const idle2 = st.classifyRegistrationWorkerStatus(slot({ busy: false, beat: iso(125_000) }), NOW)
  assert.equal(idle2.kind, 'online-idle')
  assert.equal(st.registrationWorkerStatusLabel(idle2), '🟢 PC 워커 켜짐 · 2분 전')
})

test('상태 분류 — 3분 경계(딱 3분은 켜짐, 3분 1초는 꺼짐) · 시계가 앞선 경우는 방금 전', () => {
  const edge = st.REGISTRATION_WORKER_ONLINE_WINDOW_MS
  assert.equal(edge, 3 * 60_000)
  const onEdge = st.classifyRegistrationWorkerStatus(slot({ beat: iso(edge) }), NOW)
  assert.equal(onEdge.kind, 'online-idle')
  const overEdge = st.classifyRegistrationWorkerStatus(slot({ beat: iso(edge + 1) }), NOW)
  assert.equal(overEdge.kind, 'offline')
  assert.equal(overEdge.holderPresent, true)
  assert.equal(st.registrationWorkerStatusLabel(overEdge), '⚪ PC 워커 연결 안 됨 (마지막 3분 전)')

  // PC 시계가 앞서 beat 가 미래여도 음수로 표시하지 않는다.
  const ahead = st.classifyRegistrationWorkerStatus(slot({ beat: iso(-5_000) }), NOW)
  assert.equal(ahead.kind, 'online-idle')
  assert.equal(ahead.ageMs, 0)
  assert.equal(st.registrationWorkerStatusLabel(ahead), '🟢 PC 워커 켜짐 · 방금 전')
})

test('상태 분류 — 신호가 오래됨(holder 남음) → offline · 정상 종료(holder 없음) → offline', () => {
  const stale = st.classifyRegistrationWorkerStatus(slot({ busy: true, beat: iso(10 * 60_000) }), NOW)
  assert.equal(stale.kind, 'offline', 'busy 표시가 남아 있어도 신호가 오래되면 꺼짐')
  assert.equal(stale.holderPresent, true)
  assert.equal(st.registrationWorkerStatusLabel(stale), '⚪ PC 워커 연결 안 됨 (마지막 10분 전)')

  const stopped = st.classifyRegistrationWorkerStatus(slot({ holder: null, busy: false, beat: iso(5 * 60_000) }), NOW)
  assert.equal(stopped.kind, 'offline')
  assert.equal(stopped.holderPresent, false)
  assert.equal(st.registrationWorkerStatusLabel(stopped), '⚪ PC 워커 꺼짐 (마지막 5분 전)')

  // 끄자마자(holder 없음 · beat 방금)도 '꺼짐'이다 — 켜짐은 holder 가 있을 때만.
  const justStopped = st.classifyRegistrationWorkerStatus(slot({ holder: null, busy: false, beat: iso(1_000) }), NOW)
  assert.equal(justStopped.kind, 'offline')
  assert.equal(st.registrationWorkerStatusLabel(justStopped), '⚪ PC 워커 꺼짐 (방금 꺼짐)')
})

test('상태 분류 — 행 없음 · 빈 값 · 깨진 JSON · beat 없음 → never(기록 없음)', () => {
  for (const broken of [
    null,
    undefined,
    '',
    '{',
    '[]',
    '"x"',
    '{}',
    JSON.stringify({ v: 1, holder: null, busy: false, beat: '', next: null }),
    JSON.stringify({ v: 1, holder: { id: 'pc-1', name: 'HOME-PC', since: '' }, busy: false, beat: 'not-a-date', next: null })
  ]) {
    const s = st.classifyRegistrationWorkerStatus(broken, NOW)
    assert.equal(s.kind, 'never', `깨진 값(${String(broken)})은 never`)
    assert.equal(s.lastSeenAt, null)
    assert.equal(s.ageMs, null)
    assert.equal(st.registrationWorkerStatusLabel(s), '⚪ PC 워커 꺼짐 (기록 없음)')
  }
  // holder 모양이 깨졌으면 '켜짐'으로 보지 않는다(신호 시각이 있으면 꺼짐 + 마지막 신호로).
  const badHolder = st.classifyRegistrationWorkerStatus(
    JSON.stringify({ v: 1, holder: { name: 'no-id' }, busy: true, beat: iso(1_000), next: null }),
    NOW
  )
  assert.equal(badHolder.kind, 'offline')
  assert.equal(badHolder.holderPresent, false)
})

test('지난 시간 표기 — 방금 전 · N분 전 · N시간 전 · N일 전', () => {
  assert.equal(st.formatRegistrationWorkerAge(0), '방금 전')
  assert.equal(st.formatRegistrationWorkerAge(59_999), '방금 전')
  assert.equal(st.formatRegistrationWorkerAge(60_000), '1분 전')
  assert.equal(st.formatRegistrationWorkerAge(59 * 60_000 + 59_000), '59분 전')
  assert.equal(st.formatRegistrationWorkerAge(60 * 60_000), '1시간 전')
  assert.equal(st.formatRegistrationWorkerAge(23 * 3_600_000 + 59 * 60_000), '23시간 전')
  assert.equal(st.formatRegistrationWorkerAge(24 * 3_600_000), '1일 전')
  assert.equal(st.formatRegistrationWorkerAge(3 * 24 * 3_600_000), '3일 전')
  assert.equal(st.formatRegistrationWorkerAge(NaN), '방금 전')
})

test('표시에는 PC 이름·id·고객 정보가 없다 — 문구는 상태·지난 시간만 쓴다', () => {
  for (const busy of [true, false]) {
    const s = st.classifyRegistrationWorkerStatus(slot({ busy, beat: iso(90_000) }), NOW)
    const label = st.registrationWorkerStatusLabel(s)
    assert.equal(label.includes('HOME-PC'), false)
    assert.equal(label.includes('pc-1'), false)
  }
  const stale = st.classifyRegistrationWorkerStatus(slot({ beat: iso(10 * 60_000) }), NOW)
  const never = st.classifyRegistrationWorkerStatus(null, NOW)
  for (const label of [st.registrationWorkerStatusLabel(stale), st.registrationWorkerStatusLabel(never)]) {
    assert.equal(label.includes('HOME-PC'), false)
    assert.equal(/[0-9]{6}-[0-9]{7}/.test(label), false, '주민번호 모양 없음')
  }
})

test('읽기 — 로그인한 본인의 app_settings 키(registration_worker_slot:<staff_id>)만 읽는다', async () => {
  const calls = []
  let response = { data: { value: slot({ busy: true }) }, error: null }
  globalThis.__SJ_FAKE_CLIENT__ = {
    from: (table) => {
      const q = { table, filters: [] }
      const chain = {
        select: (cols) => ((q.select = cols), chain),
        eq: (c, v) => (q.filters.push([c, v]), chain),
        maybeSingle: async () => {
          calls.push(q)
          return response
        }
      }
      return chain
    }
  }
  try {
    const ok = await mod.fetchRegistrationWorkerSlot('staff-1')
    assert.equal(ok.ok, true)
    assert.equal(ok.raw, response.data.value)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].table, 'app_settings')
    assert.equal(calls[0].select, 'value')
    assert.deepEqual(calls[0].filters, [['key', 'registration_worker_slot:staff-1']])
    assert.equal(st.REGISTRATION_WORKER_SLOT_PREFIX, 'registration_worker_slot')

    response = { data: null, error: null }
    assert.deepEqual(await mod.fetchRegistrationWorkerSlot('staff-1'), { ok: true, raw: null }, '행 없음 → 기록 없음')

    response = { data: null, error: { message: 'boom' } }
    assert.deepEqual(await mod.fetchRegistrationWorkerSlot('staff-1'), { ok: false, raw: null })

    assert.deepEqual(await mod.fetchRegistrationWorkerSlot('  '), { ok: false, raw: null }, '직원 ID 없으면 읽지 않는다')

    globalThis.__SJ_FAKE_CLIENT__ = null
    assert.deepEqual(await mod.fetchRegistrationWorkerSlot('staff-1'), { ok: false, raw: null }, '서버 미연결')
  } finally {
    delete globalThis.__SJ_FAKE_CLIENT__
  }
})

test('UI 소스 불변식 — 고객등록 현황 맨 위 배지 · 30초 자동 갱신(보이는 화면만) · 본인 계정 키 사용', async () => {
  const page = await readFile(resolve(root, 'src/renderer/src/pages/BackOfficeDeskPage.tsx'), 'utf8')
  const badge = await readFile(resolve(root, 'src/renderer/src/components/customer/RegistrationWorkerBadge.tsx'), 'utf8')
  const service = await readFile(
    resolve(root, 'src/renderer/src/services/commercial/registrationWorkerStatusService.ts'),
    'utf8'
  )

  // 첫 번째 Card(고객등록 현황) 안, 안내 문단보다 먼저 배지가 나온다.
  const badgeAt = page.indexOf('<RegistrationWorkerBadge staffId={session.id} />')
  const descAt = page.indexOf('FC가 고객등록을 저장하면 여기에 카드가 올라옵니다.')
  assert.ok(badgeAt > 0, '고객등록 현황에 배지가 있다')
  assert.ok(descAt > badgeAt, '배지는 카드 맨 위(안내 문단 앞)에 있다')
  assert.match(page, /import RegistrationWorkerBadge from '@renderer\/components\/customer\/RegistrationWorkerBadge'/)

  assert.match(badge, /const REFRESH_MS = 30_000/)
  assert.match(badge, /document\.visibilityState === 'hidden'/)
  assert.match(badge, /addEventListener\('visibilitychange'/)
  assert.match(badge, /setInterval\(\(\) => void refresh\(\), REFRESH_MS\)/)
  assert.match(badge, /registrationWorkerStatusLabel\(status\)/)
  assert.equal(/holder/.test(badge), false, '컴포넌트는 PC 이름 등 슬롯 원문을 화면에 그리지 않는다')

  assert.match(service, /registration_worker_slot|REGISTRATION_WORKER_SLOT_PREFIX/)
  assert.match(service, /\.from\('app_settings'\)/)
  assert.match(service, /\.select\('value'\)/)
})
