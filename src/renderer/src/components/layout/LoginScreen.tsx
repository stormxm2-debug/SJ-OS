import { useEffect, useMemo, useRef, useState } from 'react'
import { LogIn, Loader2, AlertTriangle, KeyRound, Smartphone, FlaskConical, Trash2 } from 'lucide-react'
import BrandLogo from '@renderer/components/brand/BrandLogo'
import { useSession } from '@renderer/navigation/SessionContext'
import { DEMO_USERS, ROLE_LABEL } from '@renderer/navigation/roleAccess'
import { validatePassword } from '@renderer/services/commercial/phoneAuthService'
import { getAutoLogin, setAutoLogin, clearAutoLogin } from '@renderer/services/commercial/autoLoginStore'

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

  // 테스트 빠른 로그인은 '숨긴 주소'(?qa=TOKEN)일 때만 노출. 자격증명은 이 기기(localStorage)에만
  // 저장하고 앱 코드에는 넣지 않는다 → 공개 소스로는 아무도 못 들어온다.
  const qaEnabled = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('qa') === QA_TOKEN
    } catch {
      return false
    }
  }, [])
  const qaLogin = async (phoneV: string, passwordV: string): Promise<void> => {
    setError(undefined)
    setSetupPhone(null)
    setBusy(true)
    const r = await phoneSignIn(phoneV, passwordV)
    setBusy(false)
    if (r.kind === 'needs-setup') {
      setSetupPhone(r.normalizedPhone)
      return
    }
    if (r.kind === 'error') {
      setError(r.message)
    }
    // 'ok' → AppGate가 앱으로 전환
  }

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

        {/* 테스트 빠른 로그인 — 숨긴 주소(?qa=…)에서만. 자격증명은 이 기기에만 저장. */}
        {qaEnabled ? <QaQuickLogin signIn={qaLogin} busy={busy} /> : null}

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

/** 숨긴 주소(?qa=…)에서만 보이는 '역할별 테스트 빠른 로그인'. */
const QA_TOKEN = 'sjtest'
type QaCred = { phone: string; password: string }
const QA_ROLES: { key: string; label: string }[] = [
  { key: 'owner', label: '대표' },
  { key: 'backoffice', label: '총무' },
  { key: 'fc', label: '직원' }
]
function qaKey(role: string): string {
  return `sj_qa_login_${role}`
}
function getQaCred(role: string): QaCred | null {
  try {
    const s = localStorage.getItem(qaKey(role))
    if (!s) return null
    const v = JSON.parse(s) as QaCred
    return v.phone && v.password ? v : null
  } catch {
    return null
  }
}
function setQaCred(role: string, v: QaCred): void {
  try {
    localStorage.setItem(qaKey(role), JSON.stringify(v))
  } catch {
    /* 저장 차단 시 무시 */
  }
}
function clearQaCred(role: string): void {
  try {
    localStorage.removeItem(qaKey(role))
  } catch {
    /* ignore */
  }
}

function QaQuickLogin({ signIn, busy }: { signIn: (phone: string, password: string) => Promise<void>; busy: boolean }): JSX.Element {
  const [, bump] = useState(0)
  const refresh = (): void => bump((n) => n + 1)

  return (
    <div className="mt-4 border-t border-dashed border-amber-300 pt-3">
      <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-2.5">
        <div className="mb-1.5 flex items-center gap-1 text-[10px] font-bold text-[#b0821f]">
          <FlaskConical className="h-3 w-3" /> 테스트 빠른 로그인 · 이 기기에만 저장 (공용 PC 금지)
        </div>
        <div className="space-y-1.5">
          {QA_ROLES.map((r) => (
            <QaSlot key={r.key} role={r.key} label={r.label} busy={busy} signIn={signIn} onChange={refresh} />
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-slate-500">처음 한 번만 번호·비번을 저장하면, 이후엔 버튼 한 번으로 로그인됩니다.</p>
      </div>
    </div>
  )
}

function QaSlot({
  role,
  label,
  busy,
  signIn,
  onChange
}: {
  role: string
  label: string
  busy: boolean
  signIn: (phone: string, password: string) => Promise<void>
  onChange: () => void
}): JSX.Element {
  const saved = getQaCred(role)
  const [editing, setEditing] = useState(!saved)
  const [phone, setPhone] = useState(saved?.phone ?? '')
  const [password, setPassword] = useState(saved?.password ?? '')

  if (!editing && saved) {
    return (
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void signIn(saved.phone, saved.password)}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#0e1e3a] py-2 text-[12px] font-bold text-white hover:opacity-90 disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogIn className="h-3.5 w-3.5" />} {label}로 로그인
        </button>
        <button type="button" onClick={() => setEditing(true)} className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-[11px] font-semibold text-slate-500 hover:bg-slate-950">
          수정
        </button>
        <button
          type="button"
          onClick={() => {
            clearQaCred(role)
            setPhone('')
            setPassword('')
            setEditing(true)
            onChange()
          }}
          className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-slate-400 hover:text-rose-600"
          aria-label="삭제"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-amber-200 bg-white p-2">
      <div className="mb-1 text-[11px] font-bold text-slate-500">{label} 계정 저장</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          inputMode="tel"
          placeholder="휴대폰 번호"
          className="min-w-[120px] flex-1 rounded-md border border-slate-800 px-2 py-1.5 text-[12px] focus:outline-none"
        />
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="비밀번호"
          className="min-w-[120px] flex-1 rounded-md border border-slate-800 px-2 py-1.5 text-[12px] focus:outline-none"
        />
        <button
          type="button"
          disabled={!phone.trim() || !password}
          onClick={() => {
            setQaCred(role, { phone: phone.trim(), password })
            setEditing(false)
            onChange()
          }}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-50"
        >
          저장
        </button>
      </div>
    </div>
  )
}
