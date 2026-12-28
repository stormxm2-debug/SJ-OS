import { BRAND } from '@renderer/brand/brand'
import { setCustomerOwnOnlyDefault } from '@renderer/services/commercial/customerScope'
import { Fragment, useEffect, useRef, useState } from 'react'
import { stackWideTables } from '@renderer/components/mobile/stackWideTables'
import { JARVIS_UI_VISIBLE } from '@renderer/components/jarvis/jarvisVisibility'
import OtpLiveToast from '@renderer/components/notifications/OtpLiveToast'
import HiraConsentLiveToast from '@renderer/components/notifications/HiraConsentLiveToast'
import { HUB_MENU_ITEMS, hubOfView } from '@renderer/navigation/menuHubs'
import Router from '@renderer/components/Router'
import KeepAliveHost from './KeepAliveHost'
import HubTabs from './HubTabs'
import SubTabs from './SubTabs'
import { Home, Clock, UserRound, CalendarDays, TrendingUp, Menu, ShieldAlert, RefreshCw, Camera, Loader2, ArrowLeftRight, ZoomIn, ZoomOut } from 'lucide-react'
import { captureAndShareElement } from '@renderer/services/share/screenCapture'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import type { View, ViewName } from '@renderer/navigation/types'
import { useSession } from '@renderer/navigation/SessionContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import BrandLogo from '@renderer/components/brand/BrandLogo'
import InsurerLinksMenu from '@renderer/components/navigation/InsurerLinksMenu'
import { routeCategory, canAccessRoute, isAdminRole, type UserRole } from '@renderer/navigation/roleAccess'
import { jarvisService } from '@renderer/services/jarvis/JarvisService'
import JarvisPanel from '@renderer/components/jarvis/JarvisPanel'
import JarvisClapListener from '@renderer/components/jarvis/JarvisClapListener'
import MobileHome from '@renderer/components/mobile/MobileHome'
import MobilePerformance from '@renderer/components/mobile/MobilePerformance'
import SalaryCalculatorPage from '@renderer/pages/SalaryCalculatorPage'
import MobileMenuPage from '@renderer/components/mobile/MobileMenuPage'
import SupabaseCustomerManager from '@renderer/components/customer/SupabaseCustomerManager'
import SupabaseConsultationManager from '@renderer/components/consultation/SupabaseConsultationManager'
import SupabaseScheduleManager from '@renderer/components/schedule/SupabaseScheduleManager'
import SharedSchedulePage from '@renderer/pages/SharedSchedulePage'
import SupabaseAttendanceManager from '@renderer/components/attendance/SupabaseAttendanceManager'
import InsuranceAnalysisPage from '@renderer/pages/InsuranceAnalysisPage'
import CoverageAnalysisPage from '@renderer/pages/CoverageAnalysisPage'
import HospitalCoveragePage from '@renderer/pages/HospitalCoveragePage'
import ComboDesignPage from '@renderer/pages/ComboDesignPage'
import InsuranceWikiPage from '@renderer/pages/InsuranceWikiPage'
import UnderwritingGuidePage from '@renderer/pages/UnderwritingGuidePage'
import PreUnderwritingPage from '@renderer/pages/PreUnderwritingPage'
import ExceptionDiseasePage from '@renderer/pages/ExceptionDiseasePage'
import LeadDistributionPage from '@renderer/pages/LeadDistributionPage'
import LeadSheetsPage from '@renderer/pages/LeadSheetsPage'
import ReferralEnginePage from '@renderer/pages/ReferralEnginePage'
import TodayContactsPage from '@renderer/pages/TodayContactsPage'
import PlanRequestPage from '@renderer/pages/PlanRequestPage'
import ManagerContactsPage from '@renderer/pages/ManagerContactsPage'
import InsuranceClaimAssistantPage from '@renderer/pages/InsuranceClaimAssistantPage'
import ClaimFormPage from '@renderer/pages/ClaimFormPage'
import OtpRelayPage from '@renderer/pages/OtpRelayPage'
import ExemptionsPage from '@renderer/pages/ExemptionsPage'
import SharedFilesPage from '@renderer/pages/SharedFilesPage'
import MemoPage from '@renderer/pages/MemoPage'
import ContentBoardPage from '@renderer/pages/ContentBoardPage'
import AiTeamGuidePage from '@renderer/pages/AiTeamGuidePage'
import AppInstallPage from '@renderer/pages/AppInstallPage'
import StaffOverviewPage from '@renderer/pages/StaffOverviewPage'
import StaffTablePage from '@renderer/pages/StaffTablePage'
import FamilyBirthdayAdminPage from '@renderer/pages/FamilyBirthdayAdminPage'
import SalesActivityWorkspacePage from '@renderer/pages/SalesActivityWorkspacePage'
import KnowledgeBriefingPage from '@renderer/pages/KnowledgeBriefingPage'
import FamilyCaregiverPage from '@renderer/pages/FamilyCaregiverPage'
import HealthRecordPage from '@renderer/pages/HealthRecordPage'
import CustomerRequestHubPage from '@renderer/pages/CustomerRequestHubPage'
import ClaimFinderPage from '@renderer/pages/ClaimFinderPage'
import FcOsPage from '@renderer/pages/FcOsPage'
import FamilyBirthdayGate from '@renderer/components/welfare/FamilyBirthdayGate'
import PasswordChangeGate from '@renderer/components/security/PasswordChangeGate'
import ErrorBoundary from '@renderer/components/system/ErrorBoundary'
import RegistrationAdminPage from '@renderer/pages/RegistrationAdminPage'
import BackOfficeDeskPage from '@renderer/pages/BackOfficeDeskPage'
import StaffManagePage from '@renderer/pages/StaffManagePage'
import Dashboard from '@renderer/components/dashboard/Dashboard'
import CommandCenterPage from '@renderer/pages/CommandCenterPage'
import AiRoomPage from '@renderer/pages/AiRoomPage'
import CompanyBoardPage from '@renderer/pages/CompanyBoardPage'
import AnnouncementAdminPage from '@renderer/pages/AnnouncementAdminPage'
import ApprovalCenterPage from '@renderer/pages/ApprovalCenterPage'
import SjMarketingPage from '@renderer/pages/SjMarketingPage'
import NotificationCenter from '@renderer/components/notifications/NotificationCenter'
import MorningBriefing from '@renderer/components/notifications/MorningBriefing'
import ResolutionLockGate from '@renderer/components/attendance/ResolutionLockGate'
import NoticePage from '@renderer/pages/NoticePage'
import NotificationSettingsPage from '@renderer/pages/NotificationSettingsPage'
import PolicyCoverPage from '@renderer/pages/PolicyCoverPage'
import BirthdayPage from '@renderer/pages/BirthdayPage'
import StatsReportPage from '@renderer/pages/StatsReportPage'
import ContentStudioPage from '@renderer/pages/ContentStudioPage'
import FcQuickToolsPage from '@renderer/pages/FcQuickToolsPage'
import TrainingStudioPage from '@renderer/pages/TrainingStudioPage'
import { useWakeKey } from '@renderer/services/commercial/wakeResync'

/**
 * Mobile-first staff shell: top bar + scrollable content + bottom tab nav. Shows
 * ONLY staff/mobile workflows — developer/release/deployment tools are hidden for
 * every role on mobile. No fullscreen blocking backdrop; the 더보기 sheet is a
 * non-modal panel above the tab bar. Reuses the shared Supabase managers so mobile
 * and desktop share the same data path.
 */

const hubMatch = (key: string, fallback: ViewName[]): ViewName[] => HUB_MENU_ITEMS.find((h) => h.key === key)?.match ?? fallback
// 홈 탭은 출퇴근 탭과 따로 있다 — 홈 묶음에 들어온 출퇴근은 홈 탭 하이라이트에서 뺀다 (2026-12-27 B안)
const HOME_TAB_MATCH = hubMatch('hub-home', ['staff-home']).filter((n) => n !== 'attendance')

// 하단 탭 = 자주 쓰는 묶음. 묶음 안 어느 화면에 있어도 그 탭이 켜진다 (2026-12 메뉴 정리 1단계).
const TABS: { key: string; label: string; icon: typeof Home; view: View; match: ViewName[] }[] = [
  { key: 'home', label: '홈', icon: Home, view: { name: 'staff-home' }, match: HOME_TAB_MATCH },
  { key: 'attendance', label: '출퇴근', icon: Clock, view: { name: 'attendance' }, match: ['attendance'] },
  { key: 'customer', label: '고객', icon: UserRound, view: { name: 'customer' }, match: hubMatch('hub-customer', ['customer']) },
  { key: 'schedule', label: '일정', icon: CalendarDays, view: { name: 'schedule' }, match: hubMatch('hub-schedule', ['schedule']) },
  { key: 'sales', label: '영업', icon: TrendingUp, view: { name: 'performance' }, match: hubMatch('hub-more', ['performance']) }
]


const ZOOM_KEY = 'sj-os:mobile-zoom:v1'
const ZOOM_MIN = 50
const ZOOM_MAX = 200
export default function MobileShell(): JSX.Element {
  const { route, navigate } = useNavigation()
  const { session, logout } = useSession()
  const { mode, setMode } = useAppMode()
  // 대표·관리자만: 상단바에서 바로 대표↔직원 모드 전환 (기존엔 전체메뉴 안에만 있었음)
  // 직원 모드에서는 role 이 'fc' 로 보이므로 전환 버튼은 실제 역할(realRole)로 판단
  const canSwitchMode = isAdminRole(session.realRole ?? session.role)
  // 대표·관리자의 직원 모드 = FC와 같은 화면 → 고객 검색·선택 목록은 내 고객만 (렌더마다 맞춘다)
  setCustomerOwnOnlyDefault(isAdminRole(session.realRole ?? session.role) && mode === 'staff')
  const [moreOpen, setMoreOpen] = useState(false)
  // 화면 배율(축소·확대) — 폰에서 넓은 표를 한눈에 보거나 글자를 키울 때. 기기에 저장.
  const [zoomPct, setZoomPct] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(ZOOM_KEY))
      return Number.isFinite(n) && n >= ZOOM_MIN && n <= ZOOM_MAX ? n : 100
    } catch {
      return 100
    }
  })
  const changeZoom = (next: number): void => {
    const v = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(next / 10) * 10))
    setZoomPct(v)
    try {
      localStorage.setItem(ZOOM_KEY, String(v))
    } catch {
      /* 저장 실패는 무시 — 이번 화면에서는 그대로 적용 */
    }
  }
  // 폰 절전/백그라운드 복귀 시 전체 재조회 (잠들었다 깨어난 화면의 옛 데이터 문제 해결)
  // 폰: 다른 앱에 갔다 와도 화면을 자동으로 다시 그리지 않는다 — [↻] 버튼으로만 (2026-12-11)
  const { wakeKey, lastSyncAt, refresh, stale } = useWakeKey({ auto: false })

  // 화면 캡처 → 카톡 공유 (현재 콘텐츠 영역을 이미지로 떠서 공유창으로)
  const mainRef = useRef<HTMLElement>(null)
  // 폰: 가로로 넘치는 표를 카드형으로 — 화면이 바뀌거나 목록이 채워질 때마다 다시 살핀다.
  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    let raf = 0
    const run = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => stackWideTables(el))
    }
    run()
    const mo = new MutationObserver(run)
    mo.observe(el, { childList: true, subtree: true })
    return () => {
      mo.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [])
  const [snapBusy, setSnapBusy] = useState(false)
  const [snapNote, setSnapNote] = useState<string | null>(null)
  const snap = async (): Promise<void> => {
    if (!mainRef.current || snapBusy) return
    setSnapBusy(true)
    const res = await captureAndShareElement(mainRef.current)
    setSnapBusy(false)
    setSnapNote(res.message ?? null)
    if (res.message) window.setTimeout(() => setSnapNote(null), 5000)
  }

  // Interaction watchdog (same guarantee as desktop): never leave the app unclickable.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (typeof document === 'undefined') return
      if (document.body.style.pointerEvents === 'none') document.body.style.pointerEvents = ''
      if (document.documentElement.style.pointerEvents === 'none') document.documentElement.style.pointerEvents = ''
    }, 5000)
    return () => window.clearInterval(id)
  }, [])

  const go = (view: View): void => {
    setMoreOpen(false)
    navigate(view)
  }

  // 뒤로가기(popstate)로 화면이 바뀐 경우에도 전체 메뉴가 떠 있지 않게 닫는다.
  useEffect(() => {
    setMoreOpen(false)
  }, [route.name])

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-200">
      {/* Top bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[#e6eaf2] bg-white px-3 py-2.5">
        <div className="flex min-w-0 flex-1 items-center">
          <BrandLogo showMark={false} onClick={() => navigate({ name: 'staff-home' })} className="min-w-0" wordmarkClassName="truncate text-[14px]" />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canSwitchMode ? (
            <button
              type="button"
              onClick={() => setMode(mode === 'ceo' ? 'staff' : 'ceo')}
              title="대표 ↔ 직원 모드 전환"
              aria-label={`현재 ${mode === 'ceo' ? '대표' : '직원'} 모드 — 누르면 전환`}
              className={[
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-1.5 text-[10px] font-bold active:brightness-95',
                mode === 'ceo' ? 'bg-[#0e1e3a] text-[#e6c877]' : 'border border-[#0e1e3a]/30 bg-[#eef3fa] text-[#1f3864]'
              ].join(' ')}
            >
              <ArrowLeftRight className="h-3 w-3" />
              {mode === 'ceo' ? '대표' : '직원'}
            </button>
          ) : null}
          {BRAND.isDefault ? (
          <a
            href="https://www.ssfirefs.com/login"
            target="_blank"
            rel="noopener noreferrer"
            title="삼성화재 금융서비스 전산(블루넷) 열기"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-gradient-to-r from-[#0b5fd6] to-[#1428A0] px-2 py-1.5 text-[10px] font-bold text-white active:brightness-110"
          >
            <span className="flex h-3.5 w-3.5 items-center justify-center rounded bg-white/25 text-[8px] font-black leading-none">B</span>
            블루넷
          </a>
          ) : null}
          <div className="shrink-0">
            <InsurerLinksMenu compact />
          </div>
          <button
            type="button"
            onClick={() => void snap()}
            disabled={snapBusy}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#c6982f] bg-[#fdf7ea] px-2 py-1.5 text-[10px] font-bold text-[#8a6a1f] active:brightness-95 disabled:opacity-60"
            aria-label="화면 캡처해서 공유"
          >
            {snapBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Camera className="h-3 w-3" />}
            캡처
          </button>
          <button
            type="button"
            onClick={refresh}
            className={[
              'flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1.5 text-[10px] font-bold',
              stale ? 'animate-pulse border-[#c6982f] bg-[#c6982f] text-[#201603]' : 'border-[#c7d2fe] bg-[#eef2ff] text-[#4338ca] active:bg-[#e0e7ff]'
            ].join(' ')}
            aria-label="새로고침"
          >
            <RefreshCw className="h-3 w-3" />
            {stale ? '새로고침' : lastSyncAt.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}
          </button>
        </div>
      </header>

      {/* 캡처 결과 안내 (폴백/실패 시에만) */}
      {snapNote ? (
        <div className="fixed inset-x-4 top-14 z-[60] rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-center text-[11px] font-semibold text-amber-800 shadow-lg">
          {snapNote}
        </div>
      ) : null}

      {/* Content — wakeKey 리마운트로 복귀 시 모든 화면 재조회 */}
      <main ref={mainRef} className={['flex-1 overflow-y-auto p-3 pb-24', zoomPct > 100 ? 'overflow-x-auto' : 'overflow-x-hidden'].join(' ')}>
        <Fragment key={wakeKey}>
          {/* 메뉴 묶음 탭 — 같은 묶음의 다른 화면으로 바로 이동 */}
          <HubTabs compact canOpen={mobileCanOpen} />
          <SubTabs canOpen={mobileCanOpen} />
        </Fragment>
        {/* 작업 화면(보장분석·청구서 등)은 다른 메뉴를 보고 와도 그대로 유지한다. 그 외는 새로고침 시 다시 불러온다. */}
        <div style={{ zoom: zoomPct / 100 }}>
          <KeepAliveHost
            key={mode}
            wakeKey={wakeKey}
            render={(r) => (
              // 한 화면이 렌더 중 죽어도 앱 전체가 백화면이 되지 않게 막는다
              <ErrorBoundary key={r.name} onGoHome={() => navigate({ name: 'staff-home' })}>
                <MobileContent routeName={r.name} role={session.role} />
              </ErrorBoundary>
            )}
          />
        </div>
      </main>

      {/* 화면 배율 — 축소 / 100% / 확대 */}
      {!moreOpen ? (
        <div className="fixed bottom-[72px] right-2 z-20 flex items-center overflow-hidden rounded-full border border-[#cbd5e1] bg-white text-[#0e1e3a] shadow-lg">
          <button type="button" onClick={() => changeZoom(zoomPct - 10)} disabled={zoomPct <= ZOOM_MIN} aria-label="화면 축소" className="flex h-9 w-9 items-center justify-center text-[#334155] disabled:opacity-30">
            <ZoomOut className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => changeZoom(100)} aria-label="화면 배율 100%로" className="h-9 min-w-[44px] border-x border-[#e2e8f0] px-1 text-[11px] font-extrabold text-[#0e1e3a]">
            {zoomPct}%
          </button>
          <button type="button" onClick={() => changeZoom(zoomPct + 10)} disabled={zoomPct >= ZOOM_MAX} aria-label="화면 확대" className="flex h-9 w-9 items-center justify-center text-[#334155] disabled:opacity-30">
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* 전체 메뉴 — 더보기를 누르면 새 창처럼 전체 화면으로 열린다 */}
      {moreOpen ? (
        <MobileMenuPage
          onClose={() => setMoreOpen(false)}
          onNavigate={go}
          onJarvis={() => {
            setMoreOpen(false)
            jarvisService.open()
          }}
          onLogout={() => {
            setMoreOpen(false)
            logout()
          }}
        />
      ) : null}

      {/* Bottom tab nav */}
      <nav className="fixed inset-x-0 bottom-0 z-10 flex h-16 items-stretch border-t border-slate-800 bg-white">
        {TABS.map((t) => {
          const active = t.match.includes(route.name)
          const Icon = t.icon
          return (
            <button key={t.key} type="button" onClick={() => go(t.view)} className={['flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition', active ? 'text-indigo-600' : 'text-slate-500'].join(' ')}>
              <Icon className={['h-5 w-5', active ? 'text-indigo-600' : 'text-slate-400'].join(' ')} />
              {t.label}
            </button>
          )
        })}
        <button type="button" onClick={() => setMoreOpen((v) => !v)} className={['flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition', moreOpen ? 'text-indigo-600' : 'text-slate-500'].join(' ')}>
          <Menu className={['h-5 w-5', moreOpen ? 'text-indigo-600' : 'text-slate-400'].join(' ')} />
          더보기
        </button>
      </nav>

      {JARVIS_UI_VISIBLE ? <JarvisPanel /> : null}
      {/* '박수로 자비스 열기' 플로팅 핀 — 대표 지시(2026-11) 임시 숨김. 복구하려면 false→true. */}
      {false && <JarvisClapListener />}
      {/* wakeKey로 함께 리마운트 — 복귀 시 realtime 알림 구독을 새로 맺는다. */}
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

/** 모바일에서 관리자·총무비서에게 열어주는 관리자 라우트 (개발/배포 도구는 계속 차단). */
const MOBILE_ADMIN_ROUTES: ViewName[] = [
  'staff-overview',
  'staff-table',
  'family-birthdays',
  'registration-admin',
  'lead-sheets',
  'backoffice-desk',
  'shared-schedule',
  'staff-manage',
  'staff-login',
  // 폰 대표 모드 (2026-07-20 대표 지정 4종): 관제·경영 비서·공지 관리·승인
  'dashboard',
  'assistant',
  'announcements',
  'approvals',
  'sj-marketing',
  // AI 협업방 — 대표가 폰에서도 명령을 넣을 수 있게 연다(대표 전용은 canAccessRoute 가 지킨다).
  'ai-room',
  // 회사 상황판 — 폰에서도 명령·결재를 할 수 있게 연다.
  'company-board'
]

/** 폰에서 열 수 있는 화면인지 (관리자 화면은 MOBILE_ADMIN_ROUTES 만) — 묶음 탭 줄 필터. */
function mobileCanOpen(name: ViewName): boolean {
  return routeCategory(name) !== 'admin' || MOBILE_ADMIN_ROUTES.includes(name)
}

/** Mobile router: staff routes only; admin/dev routes → mobile access-denied card. */
function MobileContent({ routeName, role }: { routeName: ViewName; role: UserRole }): JSX.Element {
  // Hide developer/release/deployment tools on mobile for EVERY role — except the
  // three admin pages above, which admins may open from the 전체 메뉴.
  if (routeCategory(routeName) === 'admin') {
    // 관리자 라우트 목록에 있고 + 역할이 접근 가능할 때만 허용(총무비서는 canAccessRoute가
    // 막힌 화면을 걸러낸다). 그 외 관리자/개발 라우트는 모바일에서 계속 차단.
    if (!(MOBILE_ADMIN_ROUTES.includes(routeName) && canAccessRoute(role, routeName))) return <MobileAccessDenied />
  }
  switch (routeName) {
    case 'staff-home':
      return <MobileHome />
    case 'attendance':
      return <SupabaseAttendanceManager />
    case 'customer':
      return <SupabaseCustomerManager />
    case 'birthdays':
      return <BirthdayPage />
    case 'stats-report':
      return <StatsReportPage />
    case 'knowledge':
      return <KnowledgeBriefingPage />
    case 'family-caregiver':
      return <FamilyCaregiverPage />
    case 'health-record':
      return <HealthRecordPage />
    case 'request-hub':
      return <CustomerRequestHubPage />
    case 'fc-tools':
      return <FcQuickToolsPage />
    case 'claim-finder':
      return <ClaimFinderPage />
    case 'content-studio':
      return <ContentStudioPage />
    case 'training-studio':
      return <TrainingStudioPage />
    case 'consultation':
      return <SupabaseConsultationManager />
    case 'schedule':
      return <SupabaseScheduleManager />
    case 'shared-schedule':
      return <SharedSchedulePage />
    case 'performance':
      return <MobilePerformance />
    case 'salary':
      return <SalaryCalculatorPage />
    case 'insurance-analysis':
      return <InsuranceAnalysisPage />
    case 'coverage-analysis':
      return <CoverageAnalysisPage />
    case 'hospital-coverage':
      return <HospitalCoveragePage />
    case 'combo-design':
      return <ComboDesignPage />
    case 'claim-assistant':
      return <InsuranceClaimAssistantPage />
    case 'claim-form':
      return <ClaimFormPage />
    case 'otp-relay':
      return <OtpRelayPage />
    case 'exemptions':
      return <ExemptionsPage />
    case 'wiki':
      return <InsuranceWikiPage />
    case 'underwriting':
      return <UnderwritingGuidePage />
    case 'pre-underwriting':
      return <PreUnderwritingPage />
    case 'disease-exceptions':
      return <ExceptionDiseasePage />
    case 'leads':
      return <LeadDistributionPage />
    case 'lead-sheets':
      return <LeadSheetsPage />
    case 'referrals':
      return <ReferralEnginePage />
    case 'today-contacts':
      return <TodayContactsPage />
    case 'plan-request':
      return <PlanRequestPage />
    case 'contacts':
      return <ManagerContactsPage />
    case 'files':
      return <SharedFilesPage />
    case 'memo':
      return canAccessRoute(role, 'memo') ? <MemoPage /> : <MobileAccessDenied />
    case 'content-board':
      return canAccessRoute(role, 'content-board') ? <ContentBoardPage /> : <MobileAccessDenied />
    case 'ai-team-guide':
      // 대표 전용 — 직접 주소로 들어와도 차단
      return canAccessRoute(role, 'ai-team-guide') ? <AiTeamGuidePage /> : <MobileAccessDenied />
    case 'app-install':
      return <AppInstallPage />
    case 'notice':
      return <NoticePage />
    case 'notification-settings':
      return <NotificationSettingsPage />
    case 'policy-cover':
      return <PolicyCoverPage />
    case 'staff-overview':
      return <StaffOverviewPage />
    case 'family-birthdays':
      return <FamilyBirthdayAdminPage />
    // 경영 비서의 [화면 열기]가 sales-activity로 보내는데 케이스가 없어 홈으로 튕겼다.
    case 'sales-activity':
      return <SalesActivityWorkspacePage />
    case 'fcos':
      return <FcOsPage />
    case 'staff-table':
      return <StaffTablePage />
    case 'registration-admin':
      return <RegistrationAdminPage />
    case 'backoffice-desk':
      return <BackOfficeDeskPage />
    case 'dashboard':
      return <Dashboard />
    case 'assistant':
      return <CommandCenterPage />
    case 'ai-room':
      return <AiRoomPage />
    case 'company-board':
      return <CompanyBoardPage />
    case 'announcements':
      return <AnnouncementAdminPage />
    case 'approvals':
      return <ApprovalCenterPage />
    case 'sj-marketing':
      return <SjMarketingPage />
    case 'staff-manage':
    case 'staff-login':
      return <StaffManagePage />
    default:
      // 모바일 전용 화면이 없는 메뉴 묶음 화면(빠른 실행·증권 보관함·영업 리스트 등)은 PC 화면을 그대로 띄운다.
      if (hubOfView(routeName)) return <Router />
      return <MobileHome />
  }
}

function MobileAccessDenied(): JSX.Element {
  const { navigate } = useNavigation()
  return (
    <div className="mt-8 rounded-2xl border border-slate-800 bg-white p-6 text-center shadow-sm">
      <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50">
        <ShieldAlert className="h-6 w-6 text-amber-600" />
      </div>
      <h2 className="text-base font-bold text-slate-100">관리자 기능</h2>
      <p className="mt-1.5 text-sm text-slate-500">모바일에서는 사용할 수 없는 관리자 기능입니다.</p>
      <button type="button" onClick={() => navigate({ name: 'staff-home' })} className="mt-4 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-sm font-semibold text-white">홈으로 이동</button>
    </div>
  )
}
