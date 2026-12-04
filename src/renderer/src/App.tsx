import { useEffect } from 'react'
import { NavigationProvider } from './navigation/NavigationContext'
import { AppModeProvider } from './navigation/AppModeContext'
import { SessionProvider, useSession } from './navigation/SessionContext'
import { useIsMobile } from './navigation/appTarget'
import AppShell from './components/layout/AppShell'
import MobileShell from './components/layout/MobileShell'
import LoginScreen from './components/layout/LoginScreen'
import CallerLookupOverlay from './components/caller/CallerLookupOverlay'
import PublicApplyPage from './pages/PublicApplyPage'
import HealthInputPage from './pages/HealthInputPage'

/**
 * Gates login, then picks the shell by viewport: mobile-width → MobileShell
 * (staff-only), otherwise the full desktop AppShell (Electron desktop unchanged).
 */
function AppGate(): JSX.Element {
  const { authState } = useSession()
  const isMobile = useIsMobile()
  if (authState !== 'logged-in') return <LoginScreen />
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

  if (isHealthInput()) return <HealthInputPage />
  if (isPublicApply()) return <PublicApplyPage />
  return (
    <SessionProvider>
      <AppModeProvider>
        <NavigationProvider>
          <AppGate />
        </NavigationProvider>
      </AppModeProvider>
    </SessionProvider>
  )
}
