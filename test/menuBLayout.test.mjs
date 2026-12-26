import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

/**
 * B안(6칸) 메뉴 개편 + 1280/390 가로 잘림 방지 레이아웃 불변식 (2026-12-27).
 * 실제 브라우저 검증은 별도 스크린샷 하네스로 확인하고, 여기서는 소스가 다시
 * 넘침/잘림 패턴(w-max 가로 스크롤 탭, shrink-0 없는 사이드바 등)으로 돌아가지 않게 잠근다.
 */
const src = (p) => readFile(p, 'utf8')

test('앱 껍데기: 사이드바 shrink-0 + 본문 min-w-0/overflow-x-hidden + 1160px 중앙 폭 유지', async () => {
  const shell = await src('src/renderer/src/components/layout/AppShell.tsx')
  assert.ok(shell.includes('flex min-w-0 flex-1 flex-col overflow-hidden'), '본문 열 min-w-0')
  assert.ok(shell.includes('min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-6'), 'main 가로 넘침 차단')
  assert.ok(shell.includes('mx-auto w-full min-w-0 max-w-[1160px]'), '1160px 중앙 정렬 + min-w-0')
  const side = await src('src/renderer/src/components/layout/Sidebar.tsx')
  assert.ok(side.includes('flex shrink-0 flex-col'), '사이드바가 눌려 찌그러지지 않게 shrink-0')
})

test('허브 탭 줄: PC·폰 모두 flex-wrap — 18개 넘는 영업·관리 탭도 잘리지 않고 여러 줄로 보인다', async () => {
  const tabs = await src('src/renderer/src/components/layout/HubTabs.tsx')
  assert.ok(tabs.includes('flex max-w-full flex-wrap items-center gap-1'), '탭 줄 flex-wrap')
  assert.ok(!tabs.includes('w-max'), '가로 스크롤(w-max) 제거 — 오른쪽 탭이 숨지 않는다')
})

test('고객관리 머리줄: 제목·버튼 줄은 flex-wrap + 버튼 shrink-0/whitespace-nowrap', async () => {
  const page = await src('src/renderer/src/components/customer/SupabaseCustomerManager.tsx')
  assert.ok(page.includes('flex min-w-0 flex-wrap items-center justify-between gap-2'), '머리줄 flex-wrap + min-w-0')
  assert.ok(page.includes('flex shrink-0 items-center gap-1.5'), '새로고침·고객 등록 버튼 묶음 shrink-0')
  assert.ok(page.includes('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap'), '고객 등록 버튼이 두 줄로 깨지거나 밀리지 않게')
  assert.ok(page.includes('ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5'), '고객 카드 버튼 줄도 좁은 폭에서 줄바꿈')
})

test('7일 안 생일 줄: 생일 칩 영역 min-w-0/flex-wrap + 오늘 연락할 고객 버튼 shrink-0(390px에서 다음 줄)', async () => {
  const strip = await src('src/renderer/src/components/customer/CustomerTodayStrip.tsx')
  assert.ok(strip.includes('flex min-w-0 max-w-full flex-wrap items-center gap-2'), '바깥 줄 min-w-0/flex-wrap')
  assert.ok(strip.includes('flex min-w-0 flex-1 basis-[220px] flex-wrap items-center gap-1.5'), '390px에서 버튼이 다음 줄로 내려가게 basis')
  assert.ok(strip.includes('ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap'), '오늘 연락할 고객 버튼 shrink-0')
  assert.ok(strip.includes('truncate rounded-full'), '긴 이름 칩은 말줄임')
})
