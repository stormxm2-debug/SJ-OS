import { clearAllDrafts } from '@renderer/services/draft/draftStore'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAppMode } from './AppModeContext'
import { DEMO_USERS, type DemoUser, type UserRole } from './roleAccess'
import type { AuthMode } from '@shared/commercial/apiContract'
import { getSupabaseConfigStatus } from '@renderer/services/commercial/supabaseClient'
import {
  onAuthStateChange,
  resolveSessionAndProfile,
  signInWithEmailPassword,
  signInWithPhonePassword,
  signOut as supabaseSignOut
} from '@renderer/services/commercial/supabaseAuth'
import { resolvePhoneLogin, claimPhoneAccount, requestPhonePasswordReset, type ServerActionResult } from '@renderer/services/commercial/phoneAuthService'
import { clearAutoLogin } from '@renderer/services/commercial/autoLoginStore'

/**
 * Session shell for both auth modes.
 *
 * - local-demo (default, no Supabase env): the existing demo login shell — owner
 *   pre-logged-in, role switcher, logout. Unchanged behavior.
 * - supabase-auth (only when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY are set):
 *   real Supabase Auth email/password login; the app role comes from the user's
 *   public.profiles row. Never stores/logs tokens or the service_role key.
 *
 * The role exposed here drives all role-based menu visibility + route guards.
 */

export interface UserSession {
  id: string
  name: string
  role: UserRole
  teamName?: string
  position?: string
  isLoggedIn: boolean
  lastLoginAt?: string
  /**
   * 실제 로그인 역할. 대표·관리자가 '직원 모드'를 켜면 role 은 'fc'(일반 직원)로 보이고
   * 이 값에 원래 역할이 남는다 — 대표/직원 모드 전환 버튼만 이 값을 본다.
   */
  realRole?: UserRole
}

export type AuthUiState = 'loading' | 'logged-out' | 'logged-in' | 'profile-missing' | 'blocked'

export type PhoneOutcome =
  | { kind: 'ok' }
  | { kind: 'needs-setup'; normalizedPhone: string }
  | { kind: 'error'; message: string }

interface SessionValue {
  session: UserSession
  authMode: AuthMode
  supabaseConfigured: boolean
  authState: AuthUiState
  authError?: string
  login: (user: DemoUser) => void
  logout: () => void
  switchUser: (userId: string) => void
  supabaseSignIn: (email: string, password: string) => Promise<void>
  phoneSignIn: (phone: string, password: string) => Promise<PhoneOutcome>
  claimPhonePassword: (normalizedPhone: string, password: string, approvalCode?: string) => Promise<ServerActionResult>
  requestPhoneReset: (phone: string) => ServerActionResult
}

const STORAGE_KEY = 'sj-os:session:v1'

function nowIso(): string {
  return new Date().toISOString()
}
function defaultSession(): UserSession {
  const owner = DEMO_USERS[0]
  return { ...owner, isLoggedIn: true, lastLoginAt: nowIso() }
}
function loggedOutSession(): UserSession {
  return { id: '', name: '', role: 'fc', isLoggedIn: false }
}

function load(): UserSession {
  if (typeof localStorage === 'undefined') return defaultSession()
  // 데모(테스트) 모드: 로그인 버튼이 지정한 역할로 바로 로그인.
  try {
    const pending = localStorage.getItem('sj_demo_login')
    if (pending) {
      const u = DEMO_USERS.find((d) => d.role === pending)
      if (u) return { ...u, isLoggedIn: true, lastLoginAt: nowIso() }
    }
  } catch {
    /* ignore */
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultSession()
    const p = JSON.parse(raw) as Partial<UserSession>
    if (!p.id || !p.role) return defaultSession()
    return {
      id: p.id,
      name: p.name ?? '사용자',
      role: p.role,
      teamName: p.teamName,
      position: p.position,
      isLoggedIn: p.isLoggedIn !== false,
      lastLoginAt: p.lastLoginAt
    }
  } catch {
    return defaultSession()
  }
}
function save(s: UserSession): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
  } catch {
    /* storage unavailable */
  }
}

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const supabaseConfigured = getSupabaseConfigStatus().isConfigured
  const authMode: AuthMode = supabaseConfigured ? 'supabase-auth' : 'local-demo'

  const [session, setSession] = useState<UserSession>(() => (supabaseConfigured ? loggedOutSession() : load()))
  const [authState, setAuthState] = useState<AuthUiState>(() =>
    supabaseConfigured ? 'loading' : load().isLoggedIn ? 'logged-in' : 'logged-out'
  )
  const [authError, setAuthError] = useState<string | undefined>()

  // 데모 모드: 대기 중인 역할을 소비(한 번 사용) 후 현재 세션을 저장해, 이후엔
  // 사이드바 '대표/직원 모드' 전환이 유지되도록 한다.
  useEffect(() => {
    try {
      if (localStorage.getItem('sj_demo_login')) {
        localStorage.removeItem('sj_demo_login')
        save(session)
      }
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Supabase auth lifecycle (only when configured).
  useEffect(() => {
    if (!supabaseConfigured) return
    let active = true
    const apply = async (): Promise<void> => {
      const res = await resolveSessionAndProfile()
      if (!active) return
      if (res.state === 'ok') {
        const p = res.profile
        // 같은 사람·역할이면 그대로 둔다 (주기 재확인 때 화면 전체가 다시 그려지지 않게)
        setSession((prev) =>
          prev.isLoggedIn && prev.id === p.id && prev.role === p.role && prev.name === p.name && prev.teamName === p.teamId
            ? prev
            : { id: p.id, name: p.name, role: p.role, teamName: p.teamId, isLoggedIn: true, lastLoginAt: nowIso() }
        )
        setAuthError(undefined)
        setAuthState('logged-in')
      } else if (res.state === 'profile-missing') {
        setSession(loggedOutSession())
        setAuthError(res.message)
        setAuthState('profile-missing')
      } else if (res.state === 'blocked') {
        setSession(loggedOutSession())
        setAuthError(res.message)
        setAuthState('blocked')
      } else {
        setSession(loggedOutSession())
        setAuthState('logged-out')
      }
    }
    void apply()
    const unsub = onAuthStateChange(() => void apply())
    // 로그인이 서버에서 풀렸는데(토큰 만료·다른 기기 등) 화면만 로그인 상태로 남아
    // 데이터가 안 뜨던 문제 — 5분마다, 그리고 앱으로 돌아올 때 다시 확인한다.
    // 비활동 처리·역할 변경도 이때 바로 반영된다.
    const timer = window.setInterval(() => void apply(), 5 * 60 * 1000)
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void apply()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      unsub()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [supabaseConfigured])

  const value = useMemo<SessionValue>(() => {
    const applyLocal = (next: UserSession): void => {
      setSession(next)
      save(next)
      setAuthState(next.isLoggedIn ? 'logged-in' : 'logged-out')
    }
    return {
      session,
      authMode,
      supabaseConfigured,
      authState,
      authError,
      login: (user) => {
        if (supabaseConfigured) return // demo login disabled in supabase mode
        applyLocal({ ...user, isLoggedIn: true, lastLoginAt: nowIso() })
      },
      logout: () => {
        // 저장된 자동 로그인 자격증명을 먼저 지운다 — 안 그러면 로그인 화면이
        // 다시 자동 로그인해 로그아웃이 되지 않는다.
        clearAutoLogin()
        clearAllDrafts() // 이 기기에 남은 작업 초안(고객 정보 포함)을 지운다
        if (supabaseConfigured) {
          void supabaseSignOut().then(() => {
            setSession(loggedOutSession())
            setAuthState('logged-out')
            setAuthError(undefined)
          })
        } else {
          applyLocal({ ...session, isLoggedIn: false })
        }
      },
      switchUser: (userId) => {
        if (supabaseConfigured) return
        const u = DEMO_USERS.find((d) => d.id === userId)
        if (u) applyLocal({ ...u, isLoggedIn: true, lastLoginAt: nowIso() })
      },
      supabaseSignIn: async (email, password) => {
        setAuthError(undefined)
        setAuthState('loading')
        const r = await signInWithEmailPassword(email, password)
        if (!r.ok) {
          setAuthError(r.message ?? '이메일/비밀번호를 확인해주세요.')
          setAuthState('logged-out')
          return
        }
        // onAuthStateChange will fire resolveSessionAndProfile; also resolve now.
        const res = await resolveSessionAndProfile()
        if (res.state === 'ok') {
          setSession({ id: res.profile.id, name: res.profile.name, role: res.profile.role, teamName: res.profile.teamId, isLoggedIn: true, lastLoginAt: nowIso() })
          setAuthState('logged-in')
        } else if (res.state === 'profile-missing' || res.state === 'blocked') {
          setAuthError(res.message)
          setAuthState(res.state)
        } else {
          setAuthState('logged-out')
        }
      },
      phoneSignIn: async (phone, password) => {
        const r = await resolvePhoneLogin(phone)
        if (r.kind === 'invalid-phone' || r.kind === 'not-registered' || r.kind === 'inactive') {
          return { kind: 'error', message: r.message }
        }
        if (r.kind === 'needs-password-setup') return { kind: 'needs-setup', normalizedPhone: r.normalizedPhone }
        // attempt: real phone/password auth requires Supabase.
        if (!supabaseConfigured) return { kind: 'error', message: '서버 로그인 설정이 필요합니다. 관리자에게 문의하세요.' }
        setAuthState('loading')
        const res = await signInWithPhonePassword(r.normalizedPhone, password)
        if (!res.ok) {
          setAuthState('logged-out')
          return { kind: 'error', message: res.message ?? '휴대폰 번호 또는 비밀번호를 확인해주세요.' }
        }
        const s = await resolveSessionAndProfile()
        if (s.state === 'ok') {
          setSession({ id: s.profile.id, name: s.profile.name, role: s.profile.role, teamName: s.profile.teamId, isLoggedIn: true, lastLoginAt: nowIso() })
          setAuthState('logged-in')
          return { kind: 'ok' }
        }
        if (s.state === 'profile-missing' || s.state === 'blocked') {
          setAuthError(s.message)
          setAuthState(s.state)
          return { kind: 'error', message: s.message }
        }
        setAuthState('logged-out')
        return { kind: 'error', message: '로그인에 실패했습니다.' }
      },
      claimPhonePassword: (normalizedPhone, password, approvalCode) => claimPhoneAccount(normalizedPhone, password, approvalCode),
      requestPhoneReset: (phone) => requestPhonePasswordReset(phone)
    }
  }, [session, authMode, supabaseConfigured, authState, authError])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/**
 * 직원 모드 = 직원 화면 그대로 (2026-12-19 대표 지시: "내 아이디로 로그인해도 직원 누를 경우
 * 직원이랑 똑같이 뜨게"). 대표·관리자가 직원 모드를 켜면 앱 전체에 역할을 'fc'로 보여 준다 —
 * 메뉴·화면 접근·출근 현황판 같은 관리자 칸이 일반 직원과 똑같아진다.
 * 화면 표시만 바꾸는 것이고 서버 권한(로그인 토큰)은 그대로다. AppModeProvider 안에 둔다.
 */
export function StaffModeSession({ children }: { children: ReactNode }): JSX.Element {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('StaffModeSession must be used within SessionProvider')
  const { mode } = useAppMode()
  const real = ctx.session.role
  const staffView = mode === 'staff' && (real === 'owner' || real === 'admin')
  const value = useMemo<SessionValue>(
    () => ({ ...ctx, session: { ...ctx.session, role: staffView ? 'fc' : real, realRole: real } }),
    [ctx, staffView, real]
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used within SessionProvider')
  return ctx
}
