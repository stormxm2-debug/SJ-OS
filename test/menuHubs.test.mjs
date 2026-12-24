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

test('보장·심사 허브 (2026-12-24 PR A): 보장분석 3탭 · 인수·심사 3탭으로 초압축', () => {
  const cov = m.findHub('hub-coverage')
  const row = m.hubMembersFor(cov, 'fc').map((x) => x.key)
  assert.deepEqual(row, ['coverage-before-after', 'underwriting'], '허브 탭 줄에는 두 묶음만 (외부 한장보험료 링크 제거)')
  assert.ok(!row.includes('bojang114'))
  // 보장분석 3탭 — 보장분석표 · 첫 상담 증권분석 · 복합설계·담보 비교 (담보 합산은 모드 전환으로 통합)
  const ba = m.subTabsFor('coverage-before-after', 'fc')
  assert.deepEqual(ba.map((x) => x.key), ['coverage-before-after', 'insurance-analysis', 'combo-design'])
  assert.deepEqual(ba.map((x) => x.label), ['① 보장분석표 (이전→이후)', '② 첫 상담 증권분석', '③ 복합설계·담보 비교'])
  assert.equal(ba[0].group, '보장분석')
  assert.ok(!ba.some((x) => x.key === 'coverage-analysis'), '직접 정리(수기)는 메뉴에서 제거')
  assert.ok(!ba.some((x) => x.key === 'hospital-coverage'), '제안서 담보 합산 중복 탭 제거')
  assert.ok(!ba.some((x) => x.label.includes('AI 부족보장')), '첫 상담 증권분석으로 이름 변경')
  // 인수·심사 3탭 — 인수기준·예외질환 · AI 사전심사 · 고지의무 정리 (예외질환은 모드 전환으로 통합)
  const uw = m.subTabsFor('underwriting', 'fc')
  assert.deepEqual(uw.map((x) => x.key), ['underwriting', 'pre-underwriting', 'fc-tools'])
  assert.deepEqual(uw.map((x) => x.label), ['① 인수기준·예외질환', '② AI 사전심사', '③ 고지의무 정리'])
  assert.equal(uw[0].group, '인수·심사')
  assert.ok(!uw.some((x) => x.key === 'disease-exceptions'), '유병자 예외질환 중복 탭 제거')
  assert.equal(m.hubEntryView(cov, 'fc').name, 'coverage-before-after')
  // 모드 전환으로 합친 화면: 탭은 늘리지 않고 부모 탭이 켜지며, 직접 진입 라우트도 같은 탭 줄을 본다
  assert.deepEqual(m.subTabsFor('hospital-coverage', 'fc').map((x) => x.key), ['coverage-before-after', 'insurance-analysis', 'combo-design'])
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'combo-design'), 'hospital-coverage'))
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'coverage-before-after'), 'combo-design'))
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'coverage-before-after'), 'hospital-coverage'))
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'coverage-before-after'), 'insurance-analysis'))
  assert.ok(!m.hubTabActive(cov, cov.members.find((x) => x.key === 'insurance-analysis') ?? { key: 'x' }, 'hospital-coverage'))
  assert.deepEqual(m.subTabsFor('disease-exceptions', 'fc').map((x) => x.key), ['underwriting', 'pre-underwriting', 'fc-tools'])
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'underwriting'), 'disease-exceptions'))
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'underwriting'), 'pre-underwriting'))
  assert.ok(m.hubTabActive(cov, cov.members.find((x) => x.key === 'underwriting'), 'fc-tools'), 'fc-tools 는 인수·심사 탭 아래')
  assert.equal(m.hubOfView('fc-tools').key, 'hub-coverage')
  assert.equal(m.hubOfView('hospital-coverage').key, 'hub-coverage')
  assert.equal(m.hubOfView('disease-exceptions').key, 'hub-coverage')
  assert.deepEqual(m.subTabsFor('fc-tools', 'fc').map((x) => x.key), ['underwriting', 'pre-underwriting', 'fc-tools'])
})

test('보험금 허브 (2026-12-23 PR 1·3, 12-24 제목 개편): 1겹 3칸 — 보험금 발굴·청구비서·보험금 청구', () => {
  const claim = m.findHub('hub-claim')
  const tabs = m.hubMembersFor(claim, 'fc')
  assert.deepEqual(tabs.map((x) => x.key), ['claim-finder', 'claim-assistant', 'claim-form'])
  assert.deepEqual(tabs.map((x) => x.label), ['① 보험금 발굴', '② 청구비서 (AI 계산)', '③ 보험금 청구'])
  assert.equal(m.hubEntryView(claim, 'fc').name, 'claim-finder')
  assert.deepEqual(m.subTabsFor('claim-assistant', 'fc'), [], '평탄화되어 하위 탭 줄이 없다')
  assert.deepEqual(m.subTabsFor('claim-form', 'fc'), [], '보험금 청구는 독립 화면 — 하위 탭 없음')
  assert.equal(m.hubOfView('claim-form').key, 'hub-claim')
  assert.ok(!tabs.some((x) => x.key === 'family-caregiver'), '가족 간병인 중복 탭 제거')
})

test('전체 메뉴 중복 제거용 HUB_VIEW_KEYS에 허브 화면이 모두 들어간다 (모드 통합 화면 포함)', () => {
  for (const k of ['insurance-analysis', 'hospital-coverage', 'combo-design', 'coverage-analysis', 'underwriting', 'disease-exceptions', 'pre-underwriting', 'claim-finder', 'claim-assistant', 'claim-form', 'fc-tools']) {
    assert.ok(m.HUB_VIEW_KEYS.has(k), k)
  }
})

test('하위 탭: 연락처·보험금·소개·고객·증권 보관함 묶음', () => {
  assert.deepEqual(m.subTabsFor('manager-contacts', 'fc').map((x) => x.key), ['contacts', 'manager-contacts'])
  assert.deepEqual(m.subTabsFor('referrals', 'fc').map((x) => x.key), ['referral-board', 'referrals'])
  assert.deepEqual(m.subTabsFor('customer', 'fc').map((x) => x.key), ['customer', 'consultation'])
  assert.deepEqual(m.subTabsFor('birthdays', 'fc').map((x) => x.key), ['today-contacts', 'birthdays'])
  assert.equal(m.hubOfView('exemptions').key, 'hub-customer', '면책기간 알람은 증권 보관함 아래로')
  assert.deepEqual(m.subTabsFor('exemptions', 'fc').map((x) => x.key), ['policy-vault', 'exemptions'])
})

test('하위 탭도 역할 권한을 따른다 (FC는 DB 업체별 시트 없음 → 하위 탭 줄 없음)', () => {
  assert.deepEqual(m.subTabsFor('leads', 'fc'), [])
  assert.deepEqual(m.subTabsFor('leads', 'owner').map((x) => x.key), ['leads', 'lead-sheets'])
  assert.deepEqual(m.subTabsFor('performance', 'owner'), [], '묶음 없는 화면은 하위 탭 없음')
})

test('업무 외 화면은 메뉴에서만 숨김 (승인 센터·개발 요청함·SJ마케팅)', () => {
  const ceo = m.hubMembersFor(m.findHub('hub-ceo'), 'owner').map((x) => x.key)
  assert.ok(!ceo.includes('dev-requests') && !ceo.includes('sj-marketing'))
  assert.ok(!m.hubMembersFor(m.findHub('hub-admin'), 'owner').map((x) => x.key).includes('approvals'))
})
