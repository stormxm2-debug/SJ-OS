import { useEffect, useMemo, useRef, useState } from 'react'
import { LogIn, Loader2, AlertTriangle, KeyRound, Smartphone, FlaskConical, Trash2 } from 'lucide-react'
import BrandLogo from '@renderer/components/brand/BrandLogo'
import { useSession } from '@renderer/navigation/SessionContext'
import { DEMO_USERS, ROLE_LABEL } from '@renderer/navigation/roleAccess'
import { validatePassword } from '@renderer/services/commercial/phoneAuthService'
import { getAutoLogin, setAutoLogin, clearAutoLogin } from '@renderer/services/commercial/autoLoginStore'
import { isDemoMode } from '@renderer/services/commercial/supabaseClient'

/**
 * SJ OS login — simple, admin-managed phone + password.
 *
 * EVERYONE (staff AND admin/owner) logs in with 휴대폰 번호 / 비밀번호 — there is no
 * email login. 비밀번호 설정 칸은 첫 로그인이거나 재설정이 승인된 번호에만 뜨고,
 * 관리자·총무가 직접 알려준 6자리 코드(초대 코드 / 재설정 확인 코드)가 있어야 적용된다. The local-demo picker shows ONLY when Supabase is not
 * configured (dev machines). Never shows or logs phone/password/tokens.
 */
export default function LoginScreen(): JSX.Element {
  const { phoneSignIn, claimPhonePassword, requestPhoneReset, login, supabaseConfigured, authState } = useSession()

  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  // 자동 로그인 — 이 기기에 번호·비번 저장 (대표 승인). 저장돼 있으면 기본 체크.
  const [autoLogin, setAutoLoginOn] = useState<boolean>(() => Boolean(getAutoLogin()))
  const autoTried = useRef(false)

  // 저장된 자격증명이 있으면 자동 로그인 시도(1회). 세션 복원(로딩)과 경쟁하지
  // 않도록 authState가 'logged-out'으로 확정됐을 때만 발동한다(유효 세션이 있으면
  // 이 화면은 뜨지도 않음). 실패(비번 변경 등)하면 저장분을 지우고 수동 화면으로.
  useEffect(() => {
    if (autoTried.current || !supabaseConfigured || authState !== 'logged-out') return
    const saved = getAutoLogin()
    if (!saved) return
    autoTried.current = true
    setPhone(saved.phone)
    setPassword(saved.password)
    void (async () => {
      setBusy(true)
      const r = await phoneSignIn(saved.phone, saved.password)
      setBusy(false)
      if (r.kind === 'error') {
        clearAutoLogin()
        setAutoLoginOn(false)
        setError('자동 로그인에 실패했습니다 (비밀번호가 변경되었을 수 있어요). 다시 로그인해 주세요.')
      }
      // 'ok' → AppGate가 앱으로 전환. 'needs-setup'은 저장 자격증명에선 발생하지 않음.
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState])

  // first-password setup
  const [setupPhone, setSetupPhone] = useState<string | null>(null)
  const [pw1, setPw1] = useState('')
  const [pw2, setPw2] = useState('')
  const [resetCode, setResetCode] = useState('')
  const [setupMsg, setSetupMsg] = useState<string | undefined>()

  // forgot password
  const [forgotOpen, setForgotOpen] = useState(false)
  const [forgotPhone, setForgotPhone] = useState('')
  const [forgotMsg, setForgotMsg] = useState<string | undefined>()

  const onLogin = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setError(undefined); setSetupMsg(undefined); setSetupPhone(null)
    setBusy(true)
    const r = await phoneSignIn(phone, password)
    setBusy(false)
    if (r.kind === 'needs-setup') { setSetupPhone(r.normalizedPhone); return }
    if (r.kind === 'error') { setError(r.message); return }
    // 'ok' → 자동 로그인 체크 시 이 기기에 저장, 아니면 저장분 제거. AppGate가 앱으로 전환.
    if (autoLogin) setAutoLogin({ phone, password })
    else clearAutoLogin()
  }

  const onSetup = async (): Promise<void> => {
    if (!setupPhone) return
    const v = validatePassword(pw1, pw2)
    if (!v.ok) { setSetupMsg(v.errors[0]); return }
    if (!/^\d{6}$/.test(resetCode.replace(/\D/g, ''))) { setSetupMsg('관리자에게 받은 6자리 코드를 입력해 주세요.'); return }
    setBusy(true)
    const res = await claimPhonePassword(setupPhone, pw1, resetCode)
    setBusy(false)
    setSetupMsg(res.message)
    if (res.ok) { setPw1(''); setPw2(''); setResetCode(''); setSetupPhone(null); setPassword('') }
  }

  const onForgot = (): void => {
    const res = requestPhoneReset(forgotPhone)
    setForgotMsg(res.message)
  }

  // 테스트 빠른 로그인은 '숨긴 주소'(?qa=TOKEN)일 때만 노출.
  const qaEnabled = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('qa') === QA_TOKEN
    } catch {
      return false
    }
  }, [])

  // 데모 모드로 전환된 뒤(새로고침) 대기 중인 역할이 있으면 자동 로그인(원탭). 목 데이터라 안전.
  useEffect(() => {
    if (supabaseConfigured) return
    let pending: string | null = null
    try {
      pending = localStorage.getItem('sj_demo_login')
      if (pending) localStorage.removeItem('sj_demo_login')
    } catch {
      pending = null
    }
    if (!pending) return
    const u = DEMO_USERS.find((x) => x.role === pending)
    if (u) login(u)
  }, [supabaseConfigured, login])

  return (
    <div className="flex min-h-screen w-screen items-center justify-center overflow-y-auto bg-gradient-to-br from-[#eef3fb] via-[#f5f8fd] to-[#e9eff9] p-6">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-white p-7 shadow-lg">
        <div className="mb-6 flex flex-col items-center gap-1.5">
          <BrandLogo markClassName="h-12" showTagline wordmarkClassName="text-2xl" />
          <div className="mt-1 text-xs font-medium text-slate-500">보험 업무 플랫폼 · 로그인</div>
        </div>

        {/* Primary: phone + password */}
        <form onSubmit={onLogin} className="space-y-2">
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 px-3">
            <Smartphone className="h-4 w-4 text-slate-400" />
            <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="휴대폰 번호" autoComplete="username"
              className="w-full py-2.5 text-sm text-slate-100 focus:outline-none" />
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 px-3">
            <KeyRound className="h-4 w-4 text-slate-400" />
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="비밀번호" autoComplete="current-password"
              className="w-full py-2.5 text-sm text-slate-100 focus:outline-none" />
          </div>
          {/* 자동 로그인 — 이 기기에 번호·비번 저장 (개인 기기 전용) */}
          <label className="flex cursor-pointer items-start gap-2 px-1 pt-0.5">
            <input
              type="checkbox"
              checked={autoLogin}
              onChange={(e) => {
                setAutoLoginOn(e.target.checked)
                if (!e.target.checked) clearAutoLogin()
              }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600"
            />
            <span className="text-[12px] leading-4 text-slate-400">
              자동 로그인
              <span className="ml-1 text-[10px] text-slate-400">· 이 기기에 저장(개인 기기만, 공용 PC 금지)</span>
            </span>
          </label>
          <button type="submit" disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:shadow-md disabled:opacity-60">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />} 로그인
          </button>
        </form>

        {error ? <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-600"><AlertTriangle className="mr-1 inline h-3 w-3" />{error}</div> : null}

        {/* First-password setup (only when phone is registered & not set) */}
        {setupPhone ? (
          <div className="mt-3 rounded-xl border border-[#c7d2fe] bg-indigo-50/50 p-3">
            <div className="text-[12px] font-semibold text-slate-300">새 비밀번호를 설정해 주세요 (처음 로그인 또는 재설정 승인됨).</div>
            <p className="mt-0.5 text-[11px] text-slate-400">관리자에게 받은 6자리 코드가 필요합니다(처음이면 초대 코드, 비밀번호를 잊었으면 재설정 확인 코드).</p>
            <input value={resetCode} onChange={(e) => setResetCode(e.target.value)} inputMode="numeric" maxLength={6} placeholder="초대 코드 / 확인 코드 6자리" autoComplete="one-time-code" className="mt-2 w-full rounded-lg border border-slate-800 px-3 py-2 text-sm tracking-widest focus:outline-none" />
            <input type="password" value={pw1} onChange={(e) => setPw1(e.target.value)} placeholder="새 비밀번호 (8자 이상, 영문+숫자)" className="mt-2 w-full rounded-lg border border-slate-800 px-3 py-2 text-sm focus:outline-none" />
            <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} placeholder="새 비밀번호 확인" className="mt-1.5 w-full rounded-lg border border-slate-800 px-3 py-2 text-sm focus:outline-none" />
            <button type="button" onClick={() => void onSetup()} disabled={busy} className="mt-2 w-full rounded-lg bg-emerald-600 py-2 text-sm font-semibold text-white disabled:opacity-60">비밀번호 설정</button>
            {setupMsg ? <p className="mt-2 text-[11px] text-slate-300">{setupMsg}</p> : null}
          </div>
        ) : null}

        {/* Forgot password */}
        <div className="mt-3 text-center">
          <button type="button" onClick={() => { setForgotOpen((v) => !v); setForgotMsg(undefined) }} className="text-[12px] font-medium text-indigo-600">비밀번호 찾기</button>
        </div>
        {forgotOpen ? (
          <div className="mt-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
            <input value={forgotPhone} onChange={(e) => setForgotPhone(e.target.value)} inputMode="tel" placeholder="휴대폰 번호" className="w-full rounded-lg border border-slate-800 px-3 py-2 text-sm focus:outline-none" />
            <button type="button" onClick={onForgot} className="mt-2 w-full rounded-lg border border-indigo-300 bg-white py-2 text-sm font-semibold text-indigo-600">재설정 요청</button>
            {forgotMsg ? <p className="mt-2 text-[11px] text-slate-300">{forgotMsg}</p> : null}
          </div>
        ) : null}

        <p className="mt-4 text-center text-[11px] text-slate-400">등록된 직원만 이용할 수 있습니다.</p>

        {/* 테스트 빠른 로그인 — 숨긴 주소(?qa=…)에서만. 데모(목 데이터) 모드라 개인정보 노출 0. */}
        {qaEnabled && !isDemoMode() ? <QaDemoLogin /> : null}
        {isDemoMode() ? <DemoModeBar /> : null}

        {/* Local dev ONLY (Supabase not configured): demo-user picker. Production has no email login. */}
        {!supabaseConfigured ? (
          <div className="mt-4 border-t border-slate-800 pt-3">
            <div className="rounded-lg border border-slate-800 bg-white p-2">
              <div className="mb-1 text-[10px] font-semibold text-slate-500">로컬 MVP 로그인 (개발/테스트)</div>
              <div className="flex flex-wrap gap-1">
                {DEMO_USERS.map((u) => (
                  <button key={u.id} type="button" onClick={() => login(u)} className="rounded border border-slate-800 bg-white px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-950">
                    {u.name}·{ROLE_LABEL[u.role]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** 숨긴 주소(?qa=…)에서만 보이는 '역할별 테스트 빠른 로그인' — 데모(목 데이터) 모드. */
const QA_TOKEN = 'sjtest'
const QA_ROLES: { role: string; label: string }[] = [
  { role: 'owner', label: '대표' },
  { role: 'back-office', label: '총무' },
  { role: 'fc', label: '직원' }
]

/** 데모 모드로 전환 후 새로고침 → 자동 로그인(원탭). 실제 고객 데이터는 접근하지 않는다. */
function startDemo(role: string): void {
  try {
    localStorage.setItem('sj_demo_mode', '1')
    localStorage.setItem('sj_demo_login', role)
  } catch {
    /* 저장 차단 시 무시 */
  }
  window.location.reload()
}
function exitDemo(): void {
  try {
    localStorage.removeItem('sj_demo_mode')
    localStorage.removeItem('sj_demo_login')
  } catch {
    /* ignore */
  }
  window.location.reload()
}

function QaDemoLogin(): JSX.Element {
  return (
    <div className="mt-4 border-t border-dashed border-amber-300 pt-3">
      <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-2.5">
        <div className="mb-1.5 flex items-center gap-1 text-[10px] font-bold text-[#b0821f]">
          <FlaskConical className="h-3 w-3" /> 테스트 로그인 (데모 · 샘플 데이터) — 버튼 한 번
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {QA_ROLES.map((r) => (
            <button
              key={r.role}
              type="button"
              onClick={() => startDemo(r.role)}
              className="flex items-center justify-center gap-1 rounded-lg bg-[#0e1e3a] py-2 text-[12px] font-bold text-white hover:opacity-90"
            >
              <LogIn className="h-3.5 w-3.5" /> {r.label}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-slate-500">실제 고객 개인정보는 보이지 않는 안전한 테스트 모드입니다.</p>
      </div>
    </div>
  )
}

/** 데모 모드일 때 상단에 표시 — 실서버 로그인으로 돌아가는 버튼. */
function DemoModeBar(): JSX.Element {
  return (
    <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
      <span className="flex items-center gap-1 text-[11px] font-bold text-[#b0821f]">
        <FlaskConical className="h-3.5 w-3.5" /> 데모(테스트) 모드
      </span>
      <button type="button" onClick={exitDemo} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-950">
        <Trash2 className="h-3 w-3" /> 실서버 로그인으로
      </button>
    </div>
  )
}
