// SJ-OS 홈 A안 모노클린 타일 그리드 — 메뉴 그룹핑·권한 필터·대표 모드 숨김·0건 배지 숨김.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = process.cwd()
const out = await build({
  entryPoints: ['src/renderer/src/components/home/homeGrid.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  tsconfig: 'tsconfig.web.json',
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-home-grid-'))
const file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

const sec = (role, mode = 'ceo') => Object.fromEntries(m.buildHomeSections(role, mode).map((s) => [s.id, s]))
const labels = (s) => s.tiles.map((t) => t.label)
const keys = (s) => s.tiles.map((t) => t.key)

test('섹션 그룹핑 — 시안 순서 그대로: 자주 쓰는 메뉴 · 홈·일정 · 고객·설계·보험금 · 영업·관리 · 관리·경영', () => {
  const all = m.buildHomeSections('owner', 'ceo')
  assert.deepEqual(all.map((s) => s.id), ['fav', 'home', 'cust', 'sales', 'admin'])
  assert.deepEqual(all.map((s) => s.title), ['자주 쓰는 메뉴', '홈 · 일정', '고객 · 설계 · 보험금', '영업 · 관리', '관리 · 경영'])
  assert.deepEqual(all.map((s) => s.tiles.length), [4, 7, 8, 18, 13])
})

test('자주 쓰는 메뉴 4칸 — 기본 4개(청구비서·보장분석·고객관리·건강기록 조회)', () => {
  const fc = sec('fc')
  assert.deepEqual(labels(fc.fav), ['청구비서', '보장분석', '고객관리', '건강기록 조회'])
  assert.equal(fc.fav.tone, 'fav')
  assert.ok(fc.fav.tiles.every((t) => t.view), '타일마다 기존 menuHubs 의 view 가 그대로 붙는다')
})

test('권한 필터 — FC 는 관리·경영이 없고, 대표 전용(메모장 등)은 빠진다', () => {
  const fc = sec('fc')
  assert.equal(fc.admin, undefined)
  assert.equal(fc.sales.tiles.length, 17)
  assert.ok(!keys(fc.sales).includes('memo'), '메모장은 대표 전용')
  assert.ok(keys(fc.sales).includes('card-check-leads'))
  assert.ok(keys(fc.cust).includes('today-contacts'))
  // FC 는 전 직원 일정(관리자 전용 화면)이 빠져 홈·일정 6개
  assert.deepEqual(labels(fc.home), ['출퇴근', '인증번호', '즐겨찾기', '공지사항', '내 일정', '생일 챙기기'])
  assert.deepEqual(labels(sec('owner', 'ceo').home), ['출퇴근', '인증번호', '즐겨찾기', '공지사항', '내 일정', '전 직원 일정', '생일 챙기기'])
})

test('총무비서 — 막힌 화면(출퇴근·내 일정·건강기록)은 빠지고, 자주 쓰는 메뉴는 대체 항목으로 4칸을 채운다', () => {
  const bo = sec('back-office')
  assert.equal(bo.admin, undefined, '관리·경영은 대표·관리자(대표 모드)만')
  assert.ok(!keys(bo.home).includes('attendance'))
  assert.ok(!keys(bo.home).includes('schedule'))
  assert.ok(!keys(bo.cust).includes('health-record'))
  assert.deepEqual(labels(bo.fav), ['청구비서', '보장분석', '고객관리', '보험금 청구'])
  assert.equal(bo.fav.tiles.length, 4)
})

test('관리·경영(대표 전용) — 대표 모드에서만, 메뉴에서 뺀 항목(REMOVED_MENU_KEYS)은 되살리지 않는다', () => {
  const ceo = sec('owner', 'ceo')
  assert.ok(ceo.admin)
  assert.equal(ceo.admin.tone, 'admin')
  const adminKeys = keys(ceo.admin)
  assert.equal(adminKeys.length, 13)
  assert.ok(!adminKeys.includes('approvals'), '승인 센터 = REMOVED_MENU_KEYS')
  assert.ok(!adminKeys.includes('dev-requests'))
  assert.ok(!adminKeys.includes('sj-marketing'))
  assert.ok(adminKeys.includes('registration-admin'))
  assert.ok(adminKeys.includes('dashboard'))

  // 직원 모드에서는 대표도 관리·경영이 통째로 숨는다
  assert.equal(sec('owner', 'staff').admin, undefined)
  assert.equal(sec('admin', 'staff').admin, undefined)
  assert.ok(sec('admin', 'ceo').admin)
  assert.equal(sec('team-leader', 'ceo').admin, undefined)
})

test('실시간 배지 — 0·음수·미조회는 숨김(null), 99 초과는 99+', () => {
  assert.equal(m.formatBadgeCount(0), null)
  assert.equal(m.formatBadgeCount(-3), null)
  assert.equal(m.formatBadgeCount(undefined), null)
  assert.equal(m.formatBadgeCount(NaN), null)
  assert.equal(m.formatBadgeCount(1), '1')
  assert.equal(m.formatBadgeCount(12), '12')
  assert.equal(m.formatBadgeCount(100), '99+')

  // 조회 전(null) → 모든 배지 숨김
  for (const k of ['schedule', 'leads', 'card-check-leads', 'today-contacts', 'registration-admin', 'notice']) {
    assert.equal(m.badgeForTile(k, null), null, k)
    assert.equal(m.badgeForTile(k, m.EMPTY_HOME_COUNTS), null, k)
  }
  const counts = { ...m.EMPTY_HOME_COUNTS, todayMySchedules: 3, uncalledLeads: 4, cardLeads: 2, todayContacts: 5, registrationPending: 1, unreadNotices: 1 }
  assert.deepEqual(m.badgeForTile('schedule', counts), { kind: 'count', text: '3' })
  assert.deepEqual(m.badgeForTile('leads', counts), { kind: 'count', text: '4' })
  assert.deepEqual(m.badgeForTile('card-check-leads', counts), { kind: 'count', text: '2' })
  assert.deepEqual(m.badgeForTile('today-contacts', counts), { kind: 'count', text: '5' })
  assert.deepEqual(m.badgeForTile('registration-admin', counts), { kind: 'count', text: '1' })
  assert.deepEqual(m.badgeForTile('notice', counts), { kind: 'dot' })
  // 배지가 없는 타일은 건수가 있어도 null
  assert.equal(m.badgeForTile('customer', counts), null)
})

test('상단 요약 바 — 오늘 일정 · 미콜 DB · 명함 리드 (권한 없는 항목은 빠지고, 조회 전엔 …)', () => {
  assert.deepEqual(m.buildHomeSummary('owner', null).map((s) => [s.label, s.value]), [['오늘 일정', '…'], ['미콜 DB', '…'], ['명함 리드', '…']])
  const counts = { ...m.EMPTY_HOME_COUNTS, todayMySchedules: 3, uncalledLeads: 4, cardLeads: 2 }
  assert.deepEqual(m.buildHomeSummary('owner', counts).map((s) => [s.label, s.value]), [['오늘 일정', '3'], ['미콜 DB', '4'], ['명함 리드', '2']])
  // 총무는 일정 화면이 없어 '오늘 일정'만 빠진다
  assert.deepEqual(m.buildHomeSummary('back-office', counts).map((s) => s.label), ['미콜 DB', '명함 리드'])
})

test('날짜 라벨 — PC “2027년 1월 2일 토요일 · 오전 9:12” / 모바일 “1.2 토”', () => {
  const d = new Date(2027, 0, 2, 9, 12)
  assert.equal(m.formatHomeDate(d, 'pc'), '2027년 1월 2일 토요일 · 오전 9:12')
  assert.equal(m.formatHomeDate(d, 'mobile'), '1.2 토')
  const pm = new Date(2027, 0, 2, 15, 5)
  assert.equal(m.formatHomeDate(pm, 'pc'), '2027년 1월 2일 토요일 · 오후 3:05')
})
