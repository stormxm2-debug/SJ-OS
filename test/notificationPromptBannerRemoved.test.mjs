/**
 * 상단 '알림이 꺼져 있어요' 배너 제거 회귀 테스트 (2026-12-28, 대표 지시).
 * - MobileShell·AppShell 이 NotificationPromptBanner 를 더 이상 렌더하지 않는다.
 * - 알림 설정 화면·메뉴 경로(notification-settings)는 그대로 살아 있다.
 * 실행: node --test test/notificationPromptBannerRemoved.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

test('상단 알림 안내 배너 컴포넌트가 제거됐고 셸(모바일·PC)에서 렌더하지 않는다', () => {
  assert.equal(existsSync(join(root, 'src/renderer/src/components/notifications/NotificationPromptBanner.tsx')), false)
  for (const f of ['src/renderer/src/components/layout/MobileShell.tsx', 'src/renderer/src/components/layout/AppShell.tsx']) {
    const src = read(f)
    assert.ok(!src.includes('NotificationPromptBanner'), `${f}: 배너 import/렌더 없음`)
    assert.ok(!src.includes('알림이 꺼져 있어요'), `${f}: 안내 문구 없음`)
  }
})

test('알림 켜기 설정 화면과 메뉴 경로는 그대로 남아 있다', () => {
  const page = read('src/renderer/src/pages/NotificationSettingsPage.tsx')
  assert.ok(page.includes('알림 켜기'))
  assert.ok(page.includes('ensureWebPushSubscription'))
  assert.ok(read('src/renderer/src/components/Router.tsx').includes("case 'notification-settings'"), 'PC 라우터')
  assert.ok(read('src/renderer/src/components/layout/MobileShell.tsx').includes("case 'notification-settings'"), '모바일 라우터')
  assert.ok(read('src/renderer/src/navigation/menuHubs.ts').includes("v('notification-settings', '알림·지도 설정')"))
  assert.ok(read('src/renderer/src/navigation/roleAccess.ts').includes("'notification-settings'"))
  assert.ok(read('src/renderer/src/navigation/menuVisibility.ts').includes("'notification-settings'"))
  assert.ok(read('src/renderer/src/components/mobile/mobileMenu.ts').includes("view: { name: 'notification-settings' }"))
  assert.ok(read('src/renderer/src/components/layout/Sidebar.tsx').includes("name: 'notification-settings'"))
})
