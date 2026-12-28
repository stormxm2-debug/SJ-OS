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
const mainKeys = (role) => m.MAIN_HUB_MENU_ITEMS.filter((h) => m.menuItemAllowed(role, h)).map((h) => h.key)

test('B안 · 보험 일 순서형 6칸: FC 메뉴는 메인 묶음 6개뿐 (관리·경영 제외)', () => {
  const six = ['hub-home', 'hub-schedule', 'hub-customer', 'hub-coverage', 'hub-claim', 'hub-more']
  assert.deepEqual(m.MAIN_MENU_HUBS.map((h) => h.key), six)
  assert.deepEqual(m.MAIN_HUB_MENU_ITEMS.map((h) => h.key), six)
  assert.deepEqual(m.MAIN_HUB_MENU_ITEMS.map((h) => h.label), ['홈', '일정', '고객', '설계·심사', '보험금', '영업·관리'])
  assert.deepEqual(mainKeys('fc'), six)
  assert.deepEqual(keys('fc'), six, 'FC는 관리·경영 묶음이 아예 안 보인다')
  assert.deepEqual(keys('team-leader'), six)
})

test('대표는 메인 6칸 + 관리·경영 2묶음 (adminOnly), 총무도 관리·경영 포함 (경영 묶음엔 경영 비서만)', () => {
  assert.deepEqual(keys('owner'), [...m.MAIN_HUB_MENU_ITEMS.map((h) => h.key), 'hub-admin', 'hub-ceo'])
  assert.equal(m.MAIN_HUB_MENU_ITEMS.some((h) => h.key === 'hub-admin' || h.key === 'hub-ceo'), false, '메인 6칸에 관리·경영은 없다')
  assert.ok(keys('admin').includes('hub-admin') && keys('admin').includes('hub-ceo'))
  const bo = keys('back-office')
  assert.ok(bo.includes('hub-admin'))
  assert.ok(bo.includes('hub-ceo'))
  assert.ok(bo.includes('hub-schedule'), '총무는 전 직원 일정으로 들어간다')
  assert.ok(!bo.includes('hub-attendance'), '출퇴근은 이제 홈 묶음 안 — 총무는 홈으로 들어간다')
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-ceo'), 'back-office').map((x) => x.key), ['assistant'])
})

test('관리·경영은 관리자형 역할에만 — FC는 hub-admin/hub-ceo 항목·탭 모두 비어 있다 (권한 누수 0)', () => {
  assert.equal(m.findHub('hub-admin').adminOnly, true)
  assert.equal(m.findHub('hub-ceo').adminOnly, true)
  for (const h of m.MAIN_MENU_HUBS) assert.ok(!h.adminOnly, h.key)
  assert.equal(m.menuItemAllowed('fc', { key: 'hub-admin' }), false)
  assert.equal(m.menuItemAllowed('team-leader', { key: 'hub-ceo' }), false)
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-admin'), 'fc'), [])
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-ceo'), 'fc'), [])
  assert.ok(m.hubMembersFor(m.findHub('hub-admin'), 'owner').some((x) => x.key === 'staff-table'))
  assert.equal(m.hubEntryView(m.findHub('hub-admin'), 'fc'), undefined)
})

test('직원 모드(FC와 같은 메뉴): hiddenInStaffMode 는 관리·경영만 숨기고 메인 6칸은 그대로 둔다', () => {
  assert.equal(m.hiddenInStaffMode('hub-admin'), true)
  assert.equal(m.hiddenInStaffMode('hub-ceo'), true)
  for (const h of m.MAIN_HUB_MENU_ITEMS) assert.equal(m.hiddenInStaffMode(h.key), false, h.key)
  // 직원 모드 목록 = HUB_NAV.filter(!hiddenInStaffMode) → 6개
  assert.deepEqual(m.HUB_MENU_ITEMS.filter((h) => !m.hiddenInStaffMode(h.key)).map((h) => h.key), m.MAIN_HUB_MENU_ITEMS.map((h) => h.key))
})

test('B안 6칸 안 구성 — 홈·일정·고객·설계·심사·보험금·영업·관리', () => {
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-home'), 'fc').map((x) => x.key), ['staff-home', 'attendance', 'otp-relay', 'quick-actions', 'notice'])
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-schedule'), 'fc').map((x) => x.key), ['schedule', 'birthdays'])
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-schedule'), 'owner').map((x) => x.key), ['schedule', 'shared-schedule', 'birthdays'])
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-customer'), 'fc').map((x) => x.key), ['customer', 'today-contacts', 'health-record', 'policy-vault'])
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-coverage'), 'fc').map((x) => x.key), ['coverage-before-after', 'underwriting'])
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-claim'), 'fc').map((x) => x.key), ['claim-assistant', 'claim-form'])
  assert.equal(m.findHub('hub-coverage').label, '설계·심사')
  assert.equal(m.findHub('hub-more').label, '영업·관리')
})

test('6번째 묶음(영업·관리): 영업·자료·설정이 한 묶음에, 역할별로 막힌 화면은 빠진다', () => {
  const more = m.findHub('hub-more')
  const fc = m.hubMembersFor(more, 'fc').map((x) => x.key)
  assert.deepEqual(fc, [
    'performance', 'leads', 'card-check-leads', 'referral-board', 'files', 'knowledge', 'wiki', 'contacts',
    'notification-settings', 'app-install', 'my-birthday', 'my-password',
    'objection-rp', 'ai-call', 'policy-cover', 'plan-request', 'sales-recruiting', 'a4-print', 'content-studio'
  ])
  assert.ok(!fc.includes('lead-sheets'), 'DB 업체별 시트는 관리자 전용')
  assert.ok(fc.includes('leads'))
  assert.ok(!fc.includes('memo'), '메모장은 대표 전용')
  const owner = m.hubMembersFor(more, 'owner').map((x) => x.key)
  assert.ok(owner.includes('memo'))
  assert.ok(!owner.includes('lead-sheets'), '하위 탭(DB 배정→업체별 시트)은 묶음 탭 줄에 직접 나오지 않는다')
  assert.ok(!owner.includes('manager-contacts'), '하위 탭(연락처 목록→엑셀 일괄등록)은 묶음 탭 줄에 직접 나오지 않는다')
  assert.deepEqual(m.subTabsFor('leads', 'owner').map((x) => x.key), ['leads', 'lead-sheets'])
})

test('모든 화면은 한 묶음에만 속한다 (탭 줄이 헷갈리지 않게)', () => {
  const seen = new Set()
  for (const h of m.MENU_HUBS) for (const x of h.members) {
    assert.ok(!seen.has(x.key), x.key)
    seen.add(x.key)
  }
  assert.equal(m.hubOfView('customer').key, 'hub-customer')
  assert.equal(m.hubOfView('attendance').key, 'hub-home')
  assert.equal(m.hubOfView('otp-relay').key, 'hub-home')
  assert.equal(m.hubOfView('birthdays').key, 'hub-schedule')
  assert.equal(m.hubOfView('performance').key, 'hub-more')
  assert.equal(m.hubOfView('memo').key, 'hub-more')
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

test('설계·심사 허브 (2026-12-24 PR A): 보장분석 3탭 · 인수·심사 3탭으로 초압축', () => {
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

test('보험금 허브 (2026-12-23 PR 1·3, 12-24 제목 개편 · 12-28 ① 발굴 탭 숨김): 2칸 — 청구비서·보험금 청구', () => {
  const claim = m.findHub('hub-claim')
  const tabs = m.hubMembersFor(claim, 'fc')
  assert.deepEqual(tabs.map((x) => x.key), ['claim-assistant', 'claim-form'])
  assert.deepEqual(tabs.map((x) => x.label), ['청구비서 (AI 계산)', '보험금 청구'])
  assert.equal(m.hubEntryView(claim, 'fc').name, 'claim-assistant', '기본 진입은 첫 노출 탭 청구비서')
  assert.deepEqual(m.subTabsFor('claim-assistant', 'fc'), [], '평탄화되어 하위 탭 줄이 없다')
  assert.deepEqual(m.subTabsFor('claim-form', 'fc'), [], '보험금 청구는 독립 화면 — 하위 탭 없음')
  assert.equal(m.hubOfView('claim-form').key, 'hub-claim')
  assert.ok(!tabs.some((x) => x.key === 'family-caregiver'), '가족 간병인 중복 탭 제거')
  // ① 보험금 발굴은 탭에서만 숨김 — 화면·라우트·직접 진입은 그대로
  const hidden = claim.members.find((x) => x.key === 'claim-finder')
  assert.ok(hidden && hidden.hidden === true, '묶음 정의에 hidden flag 로 남아 있다')
  assert.equal(m.hubOfView('claim-finder').key, 'hub-claim')
  assert.ok(m.HUB_VIEW_KEYS.has('claim-finder'))
  for (const role of ['fc', 'owner', 'back-office']) {
    assert.ok(!m.hubMembersFor(claim, role).some((x) => x.key === 'claim-finder'), `${role} 탭에서 숨김`)
  }
})

test('전체 메뉴 중복 제거용 HUB_VIEW_KEYS에 허브 화면이 모두 들어간다 (기존 화면 삭제 0개)', () => {
  const all = [
    // 홈·일정·고객
    'staff-home', 'attendance', 'otp-relay', 'quick-actions', 'notice', 'schedule', 'shared-schedule', 'birthdays',
    'customer', 'consultation', 'today-contacts', 'health-record', 'policy-vault', 'exemptions', 'request-hub',
    // 설계·심사
    'coverage-before-after', 'insurance-analysis', 'combo-design', 'hospital-coverage', 'underwriting', 'pre-underwriting', 'fc-tools', 'disease-exceptions', 'coverage-analysis',
    // 보험금
    'claim-finder', 'claim-assistant', 'claim-form',
    // 영업·관리
    'performance', 'leads', 'lead-sheets', 'card-check-leads', 'referral-board', 'referrals', 'files', 'knowledge', 'training-studio', 'wiki',
    'contacts', 'manager-contacts', 'notification-settings', 'memo', 'app-install', 'objection-rp', 'ai-call', 'policy-cover',
    'plan-request', 'sales-recruiting', 'a4-print', 'content-studio',
    // 관리·경영
    'staff-table', 'staff-overview', 'staff-manage', 'staff-team', 'registration-admin', 'sms-usage', 'announcements',
    'perf-coaching', 'approvals', 'family-birthdays', 'config-status', 'company-board', 'dashboard', 'assistant', 'board-meeting', 'ai-room',
    'content-board', 'dev-requests', 'sj-marketing'
  ]
  for (const k of all) assert.ok(m.HUB_VIEW_KEYS.has(k), k)
})

test('하위 탭: 연락처·보험금·소개·고객·증권 보관함 묶음 (생일은 일정 묶음 탭으로 이동)', () => {
  assert.deepEqual(m.subTabsFor('manager-contacts', 'fc').map((x) => x.key), ['contacts', 'manager-contacts'])
  assert.deepEqual(m.subTabsFor('referrals', 'fc').map((x) => x.key), ['referral-board', 'referrals'])
  assert.deepEqual(m.subTabsFor('customer', 'fc').map((x) => x.key), ['customer', 'consultation'])
  assert.equal(m.hubOfView('exemptions').key, 'hub-customer', '면책기간 알람은 증권 보관함 아래로')
  assert.deepEqual(m.subTabsFor('exemptions', 'fc').map((x) => x.key), ['policy-vault', 'exemptions'])
  // B안: 생일 챙기기는 오늘의 접촉 하위 탭이 아니라 일정 묶음의 독립 탭
  assert.deepEqual(m.subTabsFor('birthdays', 'fc'), [])
  assert.deepEqual(m.subTabsFor('today-contacts', 'fc'), [])
  const sched = m.findHub('hub-schedule')
  assert.ok(m.hubTabActive(sched, sched.members.find((x) => x.key === 'birthdays'), 'birthdays'))
  assert.equal(m.hubEntryView(sched, 'fc').name, 'schedule')
  assert.equal(m.hubEntryView(sched, 'back-office').name, 'shared-schedule')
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

test('고객 허브 탭 4개 한 줄 — 내 요청 한 장 탭만 숨기고 화면·라우트·직접 URL 은 그대로 (2026-12-28)', () => {
  const customer = m.findHub('hub-customer')
  assert.deepEqual(
    m.hubMembersFor(customer, 'fc').map((x) => x.group ?? x.label),
    ['고객관리', '오늘의 접촉', '건강기록 조회', '증권 보관함'],
    '고객관리 | 오늘의 접촉 | 건강기록 조회 | 증권 보관함 4개'
  )
  const hidden = customer.members.find((x) => x.key === 'request-hub')
  assert.ok(hidden, '묶음 정의에는 남아 있다')
  assert.equal(hidden.hidden, true, '탭 줄에서만 숨김')
  assert.equal(hidden.label, '내 요청 한 장')
  // 화면은 살아 있다 — 묶음 소속·전체 메뉴 중복 제거 키 모두 유지
  assert.equal(m.hubOfView('request-hub').key, 'hub-customer')
  assert.ok(m.HUB_VIEW_KEYS.has('request-hub'))
  for (const role of ['fc', 'owner', 'back-office']) {
    assert.ok(!m.hubMembersFor(customer, role).some((x) => x.key === 'request-hub'), `${role} 탭에서 숨김`)
  }
  // 다른 묶음 탭은 그대로(보험금은 12-28 ① 발굴 탭 숨김으로 2칸)
  assert.deepEqual(m.hubMembersFor(m.findHub('hub-claim'), 'fc').map((x) => x.key), ['claim-assistant', 'claim-form'])
})
