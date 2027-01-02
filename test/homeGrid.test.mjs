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

test('토스 6색 컬러 아이콘 — 모든 타일에 컬러 톤 배정 누락 0건, 팔레트는 토스 6색 그대로', () => {
  // build_toss.py 매핑 그대로 (틴트 칩 / 아이콘 잉크)
  assert.deepEqual(m.HOME_TILE_PALETTE, {
    blue: { tint: '#e8f3ff', ink: '#3182f6', ring: 'rgba(49,130,246,0.08)' },
    green: { tint: '#e6f9f1', ink: '#03b26c', ring: 'rgba(3,178,108,0.08)' },
    amber: { tint: '#fff5e0', ink: '#f59f00', ring: 'rgba(245,159,0,0.08)' },
    violet: { tint: '#f1effe', ink: '#6b5ce7', ring: 'rgba(107,92,231,0.08)' },
    coral: { tint: '#ffeff0', ink: '#f04452', ring: 'rgba(240,68,82,0.08)' },
    slate: { tint: '#eef1f4', ink: '#333d4b', ring: 'rgba(51,61,75,0.08)' }
  })
  const expected = {
    blue: ['청구비서', '출퇴근', '내 일정', '전 직원 일정', '고객관리', '보장분석', 'DB 배정', '설계 요청서', '연락처', 'CEO 대시보드', '앱 설치'],
    green: ['건강기록 조회', '오늘의 접촉', '보험금 청구', '매출현황', '실적 미달', '승인 센터', '고객등록 관리'],
    amber: ['인증번호', '즐겨찾기', '생일 챙기기', '증권 보관함', '명함 리드', '메모장', '직원 생일 복지', '알림·지도 설정'],
    violet: ['AI 자료 정리', 'AI 콘텐츠', 'AI 전화', 'AI 협업방', '경영 비서', '경영 회의실', '개발 요청함'],
    coral: ['공지사항', '공지 관리', '거절 대응 RP', 'SJ마케팅', '인수·심사'],
    slate: ['자료실', '보험 백과사전', '증권 표지', '서류 A4 인쇄', '소개 보드', '영업·리쿠르팅', '직원 현황', '계정·팀 관리', '문자 사용량', '서버 설정 상태', '콘텐츠 보드']
  }
  for (const k of Object.keys(expected)) expected[k].sort()
  const got = {}
  for (const [label, tone] of Object.entries(m.HOME_TILE_TONE)) (got[tone] ??= []).push(label)
  for (const k of Object.keys(got)) got[k].sort()
  assert.deepEqual(got, expected)

  // 홈에 있는 모든 타일(라벨 기준)이 빠짐없이 색을 갖는다 — 누락 0건
  const allLabels = [...new Set(m.HOME_SECTIONS.flatMap((s) => s.tiles.map((t) => t.label)))]
  assert.deepEqual(allLabels.filter((l) => !(l in m.HOME_TILE_TONE)), [])
  // 라벨이 있으나 홈에 없는 유령 매핑도 0건
  assert.deepEqual(Object.keys(m.HOME_TILE_TONE).filter((l) => !allLabels.includes(l)), [])

  // 해석된 타일마다 tone 이 붙는다 (fav 포함 — fav 표시는 컴포넌트에서 꽉 찬 블루 고정)
  const resolved = m.buildHomeSections('owner', 'ceo').flatMap((s) => s.tiles)
  assert.deepEqual(resolved.filter((t) => !t.tone).map((t) => t.label), [])
  assert.equal(resolved.find((t) => t.label === '공지사항').tone, 'coral')
  assert.equal(resolved.find((t) => t.label === 'CEO 대시보드').tone, 'blue')
  assert.equal(resolved.find((t) => t.label === '건강기록 조회').tone, 'green')
  assert.equal(resolved.find((t) => t.label === '경영 회의실').tone, 'violet')
  assert.equal(resolved.find((t) => t.label === '직원 현황').tone, 'slate')
})
