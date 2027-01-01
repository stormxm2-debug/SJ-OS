import { useEffect, useState } from 'react'
import { NavigationProvider } from './navigation/NavigationContext'
import { AppModeProvider } from './navigation/AppModeContext'
import { SessionProvider, StaffModeSession, useSession } from './navigation/SessionContext'
import { useIsMobile } from './navigation/appTarget'
import AppShell from './components/layout/AppShell'
import MobileShell from './components/layout/MobileShell'
import LoginScreen from './components/layout/LoginScreen'
import BrandSplash from './components/brand/BrandSplash'
import { BRAND } from './brand/brand'
import { getAutoLogin } from './services/commercial/autoLoginStore'
import CallerLookupOverlay from './components/caller/CallerLookupOverlay'
import PublicApplyPage from './pages/PublicApplyPage'
import HealthInputPage from './pages/HealthInputPage'
import HiraUploadPage from './pages/HiraUploadPage'
import HiraAuthPage from './pages/HiraAuthPage'
import CustomerRequestHubPublicPage from './pages/CustomerRequestHubPublicPage'
import PrivacyPolicyPage from './pages/PrivacyPolicyPage'

const SPLASH_KEY = 'sj-os:brand-splash-seen'
function readSplashSeen(): boolean {
  try {
    return sessionStorage.getItem(SPLASH_KEY) === '1'
  } catch {
    return false
  }
}
function writeSplashSeen(): void {
  try {
    sessionStorage.setItem(SPLASH_KEY, '1')
  } catch {
    /* 저장이 막혀도 이번 화면에서는 넘어간다 */
  }
}

/**
 * Gates login, then picks the shell by viewport: mobile-width → MobileShell
 * (staff-only), otherwise the full desktop AppShell (Electron desktop unchanged).
 */
function AppGate(): JSX.Element {
  const { authState } = useSession()
  const isMobile = useIsMobile()
  // 회사별 배포: 로그인 전에 시작 화면을 한 번 보여 준다(이 창을 연 동안 한 번).
  // 자동 로그인이 저장돼 있으면 건너뛴다 — 로그인 화면이 떠야 자동 로그인이 돈다.
  const [splashSeen, setSplashSeen] = useState<boolean>(() => !BRAND.slogan || Boolean(getAutoLogin()) || readSplashSeen())
  if (authState !== 'logged-in') {
    if (!splashSeen) {
      return (
        <BrandSplash
          onStart={() => {
            writeSplashSeen()
            setSplashSeen(true)
          }}
        />
      )
    }
    return <LoginScreen />
  }
  return (
    <>
      {isMobile ? <MobileShell /> : <AppShell />}
      {/* 발신자 확인 — ?caller=<번호>로 들어오면 어느 화면 위에도 뜬다 */}
      <CallerLookupOverlay />
    </>
  )
}

/** 셀프 유입 퍼널 공개 랜딩(?apply=1) — 로그인·세션 없이 렌더 (외부 방문자용). */
function isPublicApply(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('apply') === '1'
  } catch {
    return false
  }
}

/** 건강기록 고객 입력 공개 페이지(?hr=1&r=&t=) — 로그인·세션 없이 렌더 (고객용). */
function isHealthInput(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('hr') === '1'
  } catch {
    return false
  }
}

/** 고객용 심평원 PDF 10초 업로드 공개 페이지(?hira-upload=1&r=&t=) — 로그인·세션 없이 렌더 (고객용). */
function isHiraUpload(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('hira-upload') === '1'
  } catch {
    return false
  }
}

/** 고객용 심평원 간편인증 공개 페이지(?hira-auth=1&r=&t=) — 로그인·세션 없이 렌더 (고객용). */
function isHiraAuth(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('hira-auth') === '1'
  } catch {
    return false
  }
}

/** 고객용 '내 요청 한 장' 공개 페이지(?hub=1&d=) — 로그인·세션 없이 렌더 (고객용). */
function isCustomerRequestHub(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('hub') === '1'
  } catch {
    return false
  }
}

/** 개인정보 처리방침 공개 페이지(?privacy=1) — 로그인·세션 없이 렌더. */
function isPrivacyPolicy(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('privacy') === '1'
  } catch {
    return false
  }
}

export default function App(): JSX.Element {
  // 전역 드롭 가드 — 드롭존 밖에 파일을 놓아도 브라우저/Electron이 파일을 열거나
  // 페이지를 떠나지 않게 한다. 각 업로드 영역의 FileDropZone이 존 내부 드롭을 처리.
  useEffect(() => {
    const prevent = (e: Event): void => {
      e.preventDefault()
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  if (isPrivacyPolicy()) return <PrivacyPolicyPage />
  if (isCustomerRequestHub()) return <CustomerRequestHubPublicPage />
  if (isHiraAuth()) return <HiraAuthPage />
  if (isHiraUpload()) return <HiraUploadPage />
  if (isHealthInput()) return <HealthInputPage />
  if (isPublicApply()) return <PublicApplyPage />
  return (
    <SessionProvider>
      <AppModeProvider>
        <StaffModeSession>
          <NavigationProvider>
            <AppGate />
          </NavigationProvider>
        </StaffModeSession>
      </AppModeProvider>
    </SessionProvider>
  )
}
