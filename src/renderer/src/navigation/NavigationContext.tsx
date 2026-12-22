import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { View } from './types'
import { recordFeatureVisit } from './newFeatures'
import { isKeepAliveRoute } from './keepAlive'
import { parseInitialView } from './deepLink'

interface NavigationValue {
  route: View
  navigate: (view: View) => void
}

const NavigationContext = createContext<NavigationValue | null>(null)

/**
 * Minimal in-renderer navigation — no router dependency, no backend. Holds the
 * active view in React state.
 *
 * 브라우저 히스토리 연동 (2026-07-11 대표 지시 "뒤로가기 누르면 전 화면"):
 * 화면 이동마다 pushState로 히스토리에 쌓고, 뒤로가기(popstate)면 그 화면으로
 * 복원한다 — 폰 PWA의 안드로이드 뒤로가기·브라우저 ← 버튼이 앱 내부에서 동작.
 * 첫 화면에서 한 번 더 누르면 브라우저 기본 동작(사이트 이탈)은 그대로 둔다.
 */
export function NavigationProvider({
  children
}: {
  children: ReactNode
}): JSX.Element {
  // 시작 화면 = 홈. (구: 'assistant' — 경영 비서가 관리자 전용이 되면서 직원 첫
  // 화면이 접근거부로 뜨는 문제를 막기 위해 역할 무관 홈으로 통일, 2026-07-20)
  // 시작 화면 우선순위
  //  1) 새로고침: 히스토리에 남아 있는 화면(sjView)이 keep-alive 작업 화면이면 그대로 되돌아간다.
  //  2) 폰 홈 화면 PWA 딥링크(`?view=schedule` 등)로 열면 그 화면에서 시작한다(새로 열림).
  //     딥링크로 시작한 화면을 새로고침했을 때도 그 화면을 유지한다.
  //  3) 그 외(히스토리에 화면이 남아 있으면)는 기존처럼 홈.
  const [route, setRoute] = useState<View>(() => {
    const home: View = { name: 'staff-home' }
    const linked: View = typeof window !== 'undefined' ? parseInitialView(window.location.search) : home
    try {
      const v = (window.history.state as { sjView?: View } | null)?.sjView
      if (v && typeof v.name === 'string') {
        if (isKeepAliveRoute(v.name)) return v
        if (linked.name !== 'staff-home' && v.name === linked.name) return linked
        return home
      }
    } catch {
      /* ignore */
    }
    return linked
  })
  const routeRef = useRef(route)
  routeRef.current = route

  useEffect(() => {
    // 시작 화면을 히스토리 기준점으로 심는다 (뒤로가기 복원용 상태 포함).
    try {
      window.history.replaceState({ sjView: routeRef.current }, '')
    } catch {
      /* Electron file:// 등 히스토리 미지원 환경은 조용히 무시 */
    }
    const onPop = (e: PopStateEvent): void => {
      const v = (e.state as { sjView?: View } | null)?.sjView
      if (v && typeof v.name === 'string') setRoute(v)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = (view: View): void => {
    // NEW 뱃지 방문 기록 — 같은 화면 재클릭 가드보다 먼저: "2번 누르면 사라짐"이
    // 연속 두 번 클릭에도 성립해야 한다.
    recordFeatureVisit(view.name)
    // 같은 화면 재클릭은 히스토리를 쌓지 않는다 (뒤로가기가 무의미하게 늘어남 방지).
    if (JSON.stringify(routeRef.current) === JSON.stringify(view)) return
    try {
      window.history.pushState({ sjView: view }, '')
    } catch {
      /* ignore */
    }
    setRoute(view)
  }

  return (
    <NavigationContext.Provider value={{ route, navigate }}>
      {children}
    </NavigationContext.Provider>
  )
}

export function useNavigation(): NavigationValue {
  const ctx = useContext(NavigationContext)
  if (!ctx) {
    throw new Error('useNavigation must be used within a NavigationProvider')
  }
  return ctx
}

/**
 * 뒤에 살려둔(keep-alive) 화면용 — 그 화면이 열렸을 때의 route 를 고정해서 내려준다.
 * (Router 가 현재 route 가 아니라 '자기' route 로 화면을 그리게 한다. navigate 는 그대로.)
 */
export function RouteOverride({ route, children }: { route: View; children: ReactNode }): JSX.Element {
  const ctx = useNavigation()
  return <NavigationContext.Provider value={{ route, navigate: ctx.navigate }}>{children}</NavigationContext.Provider>
}
