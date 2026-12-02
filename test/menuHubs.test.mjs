import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/navigation/menuHubs.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-hub-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

const keys = (role) => m.HUB_MENU_ITEMS.filter((h) => m.menuItemAllowed(role, h)).map((h) => h.key)

test('FC 메뉴는 묶음 9개 (관리·경영 제외)', () => {
  assert.deepEqual(keys('fc'), ['hub-home', 'hub-attendance', 'hub-schedule', 'hub-customer', 'hub-sales', 'hub-coverage', 'hub-claim', 'hub-library', 'hub-settings'])
})

test('대표는 11개, 총무는 출퇴근 없이 관리 포함 (경영 묶음엔 경영 비서만)', () => {
  assert.equal(keys('owner').length, 11)
  const bo = keys('back-office')
  assert.ok(!bo.includes('hub-attendance'))
  assert.ok(bo.includes('hub-admin'))
  assert.ok(bo.includes('hub-schedule'), '총무는 전 직원 일정으로 들어간다')
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-ceo'), 'back-office').map((x) => x.key), ['assistant'])
})

test('묶음을 누르면 역할이 열 수 있는 첫 화면으로', () => {
  const sched = m.findHub('hub-schedule')
  assert.equal(m.hubEntryView(sched, 'fc').name, 'schedule')
  assert.equal(m.hubEntryView(sched, 'back-office').name, 'shared-schedule')
})

test('FC 탭에서는 막힌 화면·메뉴에서 뺀 화면이 빠진다', () => {
  const sales = m.hubMembersFor(m.findHub('hub-sales'), 'fc').map((x) => x.key)
  assert.ok(!sales.includes('lead-sheets'), 'DB 업체별 시트는 관리자 전용')
  assert.ok(sales.includes('leads'))
})

test('모든 화면은 한 묶음에만 속한다 (탭 줄이 헷갈리지 않게)', () => {
  const seen = new Set()
  for (const h of m.MENU_HUBS) for (const x of h.members) {
    assert.ok(!seen.has(x.key), x.key)
    seen.add(x.key)
  }
  assert.equal(m.hubOfView('customer').key, 'hub-customer')
})

test('관리: 직원 화면 4개가 탭 2개로 (상세·팀역할은 부모 탭에 딸림)', () => {
  const admin = m.findHub('hub-admin')
  const tabs = m.hubMembersFor(admin, 'owner').map((x) => x.key)
  assert.ok(tabs.includes('staff-table') && tabs.includes('staff-manage'))
  assert.ok(!tabs.includes('staff-overview') && !tabs.includes('staff-team'))
  const table = admin.members.find((x) => x.key === 'staff-table')
  const manage = admin.members.find((x) => x.key === 'staff-manage')
  assert.ok(m.hubTabActive(admin, table, 'staff-overview'))
  assert.ok(m.hubTabActive(admin, manage, 'staff-team'))
  assert.ok(!m.hubTabActive(admin, manage, 'staff-overview'))
  assert.equal(m.hubOfView('staff-team').key, 'hub-admin')
})

test('총무: 계정·팀 관리 탭은 안 보이고 직원 현황은 보인다', () => {
  const tabs = m.hubMembersFor(m.findHub('hub-admin'), 'back-office').map((x) => x.key)
  assert.ok(tabs.includes('staff-table'))
  assert.ok(!tabs.includes('staff-manage'))
})
