import { useSession } from '@renderer/navigation/SessionContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import { setCustomerOwnOnlyDefault } from '@renderer/services/commercial/customerScope'
import { Fragment, useEffect } from 'react'
import { JARVIS_UI_VISIBLE } from '@renderer/components/jarvis/jarvisVisibility'
import OtpLiveToast from '@renderer/components/notifications/OtpLiveToast'
import HiraConsentLiveToast from '@renderer/components/notifications/HiraConsentLiveToast'
import HubTabs from './HubTabs'
import SubTabs from './SubTabs'
import Sidebar from './Sidebar'
import Topbar from './Topbar'
import Router from '../Router'
import KeepAliveHost from './KeepAliveHost'
import ErrorBoundary from '@renderer/components/system/ErrorBoundary'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import JarvisPanel from '@renderer/components/jarvis/JarvisPanel'
import JarvisClapListener from '@renderer/components/jarvis/JarvisClapListener'
import NotificationCenter from '@renderer/components/notifications/NotificationCenter'
import NotificationPromptBanner from '@renderer/components/notifications/NotificationPromptBanner'
import MorningBriefing from '@renderer/components/notifications/MorningBriefing'
import ResolutionLockGate from '@renderer/components/attendance/ResolutionLockGate'
import FamilyBirthdayGate from '@renderer/components/welfare/FamilyBirthdayGate'
import PasswordChangeGate from '@renderer/components/security/PasswordChangeGate'
import { useWakeKey } from '@renderer/services/commercial/wakeResync'

/**
 * The CEO command center frame: persistent sidebar + topbar wrapping the
 * active view, which is chosen by the in-renderer Router.
 */
export default function AppShell(): JSX.Element {
  // 모바일/절전 복귀 시 전체 화면 재조회 — key 리마운트로 모든 화면이 최신 데이터를 다시 불러온다.
  const { wakeKey } = useWakeKey()
  const { route, navigate } = useNavigation()
  // 대표·관리자의 직원 모드 = FC와 같은 화면 → 고객 검색·선택 목록은 내 고객만 (렌더마다 맞춘다)
  const { session } = useSession()
  const { mode } = useAppMode()
  setCustomerOwnOnlyDefault(isAdminRole(session.realRole ?? session.role) && mode === 'staff')

  // Interaction watchdog (long-session stability). A single 5s interval that
  // guarantees the app can never be left unclickable: if anything ever leaves
  // global pointer-events disabled on <body>/<html>, it is cleared. Registered
  // once, cleaned up on unmount — no accumulation, negligible overhead.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (typeof document === 'undefined') return
      if (document.body.style.pointerEvents === 'none') document.body.style.pointerEvents = ''
      if (document.documentElement.style.pointerEvents === 'none') {
        document.documentElement.style.pointerEvents = ''
      }
    }, 5000)
    return () => window.clearInterval(id)
  }, [])

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-gradient-to-br from-[#eef3fb] via-[#f5f8fd] to-[#e9eff9] text-slate-100">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar />
        <main className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-6">
          {/* 모든 창의 화면 폭 통일 — 1920 와이드에서도 좌우로 퍼지지 않고 한눈에 들어오게 1160px 중앙 정렬 */}
          <div className="mx-auto w-full min-w-0 max-w-[1160px]">
          <Fragment key={wakeKey}>
            {/* 알림 꺼진 기기에 '알림 켜기' 안내 (각자 한 번만 허용하면 됨) */}
            <NotificationPromptBanner />
            {/* 메뉴 묶음 탭 — 같은 묶음의 다른 화면으로 바로 이동 */}
            <HubTabs />
            <SubTabs />
          </Fragment>
          {/* 작업 화면(보장분석·청구서 등)은 다른 메뉴로 가거나 창을 바꿨다 와도 그대로 유지한다.
              그 외 화면은 기존대로 복귀 시(wakeKey) 다시 불러온다. */}
          <KeepAliveHost
            key={mode}
            wakeKey={wakeKey}
            render={(r) => (
              // 한 화면이 렌더 중 죽어도 앱 전체가 백화면이 되지 않게 막는다.
              <ErrorBoundary key={r.name} onGoHome={() => navigate({ name: 'staff-home' })}>
                <Router />
              </ErrorBoundary>
            )}
          />
          </div>
        </main>
      </div>
      {/* 자비스 플로팅 버튼은 대표 지시로 제거 (2026-07) — 자비스는 대시보드
          빠른 실행/단축키로 열 수 있고, 패널 자체는 유지된다. */}
      {JARVIS_UI_VISIBLE ? <JarvisPanel /> : null}
      {/* 박수 두 번으로 자비스 열기 (옵트인) — 설정 ON일 때만 마이크 감지 */}
      {/* '박수로 자비스 열기' 플로팅 핀 — 대표 지시(2026-11) 임시 숨김. 복구하려면 false→true. */}
      {false && <JarvisClapListener />}
      {/* 우하단 알림 (고객등록 요청/처리) + 출근 후 다짐 잠금 — wakeKey로 함께
          리마운트해 realtime 구독도 복귀 시 새로 맺는다. */}
      <NotificationCenter key={`nc-${wakeKey}`} />
      {/* 인증번호 도착 카드 — 대표·관리자·총무, 어느 화면에서든 */}
      <OtpLiveToast />
      {/* 심평원 고객 동의·업로드 도착 카드 — 링크 주인 설계사에게만, 어느 화면에서든 */}
      <HiraConsentLiveToast key={`hira-toast-${wakeKey}`} />
      {/* 하루 첫 접속 시 "오늘 접촉할 고객 N명" 브리핑 (자체생산 루틴 시작점) */}
      <MorningBriefing />
      <ResolutionLockGate key={`rg-${wakeKey}`} />
      <FamilyBirthdayGate />
      <PasswordChangeGate />
    </div>
  )
}
