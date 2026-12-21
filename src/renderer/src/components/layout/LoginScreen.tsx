import { useEffect, useMemo, useRef, useState } from 'react'
import { LogIn, Loader2, AlertTriangle, FlaskConical, Trash2 } from 'lucide-react'
import { BRAND } from '@renderer/brand/brand'

// 로그인 화면 마크 — 회사별 배포는 자기 마크, SJ 는 앱 아이콘과 같은 금색 SJ.
const LOGIN_MARK = BRAND.markUrl || new URL('../../assets/sj-glyph.png', import.meta.url).href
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

  // 데모 로그인 노출: 숨긴 주소(?qa=TOKEN) 또는 공유용 데모 링크(?demo=1).
  const qaEnabled = useMemo(() => {
    try {
      const p = new URLSearchParams(window.location.search)
      return p.get('qa') === QA_TOKEN || p.get('demo') === '1'
    } catch {
      return false
    }
  }, [])


  const inputBox = 'flex items-center gap-2 rounded-xl border border-[#cbd5e1] bg-white px-3.5 focus-within:border-[#2272eb]'
  const inputCls = 'w-full bg-transparent py-3 text-[15px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none'
  const smallInput = 'w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[14px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none focus:border-[#2272eb]'

  return (
    <div className="flex min-h-screen w-screen flex-col overflow-y-auto bg-[#0e1e3a] text-[#0e1e3a] md:flex-row md:bg-white">
      {/* 브랜드 — 앱 아이콘·시작 화면과 같은 남색 그라데이션 + 금색 SJ */}
      <div className="flex shrink-0 flex-col items-center justify-center bg-gradient-to-br from-[#0e1e3a] via-[#142c52] to-[#1d3d6e] px-6 pb-14 pt-14 text-center md:min-h-screen md:w-1/2 md:pb-0 md:pt-0">
        <img src={LOGIN_MARK} alt={BRAND.name || '회사 로고'} draggable={false} className="h-20 w-auto select-none object-contain md:h-28" />
        <div className="mt-5 text-[26px] font-bold tracking-[0.22em] text-white md:mt-7 md:text-[40px]">{BRAND.name || '회사 이름'}</div>
        {BRAND.tagline ? (
          <div className="mt-2 text-[11px] font-semibold tracking-[0.2em] text-[#d9b56a] md:text-[13px]">{BRAND.tagline}</div>
        ) : null}
      </div>

      {/* 로그인 — 모바일은 흰 카드가 위로 살짝 올라온다 */}
      <div className="-mt-6 flex flex-1 justify-center rounded-t-[28px] bg-white md:mt-0 md:items-center md:rounded-none">
        <div className="w-full max-w-[400px] px-6 pb-10 pt-8 md:py-10">
          <div className="flex items-center gap-3">
            <h1 className="text-[26px] font-extrabold text-[#0e1e3a]">로그인</h1>
            <span className="h-[2px] w-10 rounded-full bg-[#c9a34e]" />
          </div>
          <p className="mt-1 text-[14px] text-[#64748b]">{BRAND.name || '회사'} 임직원 전용</p>

          <form onSubmit={onLogin} className="mt-6 space-y-3">
            <label className="block">
              <span className="mb-1.5 block text-[13.5px] font-bold text-[#334155]">휴대폰 번호</span>
              <div className={inputBox}>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="휴대폰 번호를 입력해 주세요" autoComplete="username" className={inputCls} />
              </div>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[13.5px] font-bold text-[#334155]">비밀번호</span>
              <div className={inputBox}>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="비밀번호를 입력해 주세요" autoComplete="current-password" className={inputCls} />
              </div>
            </label>
            {/* 자동 로그인 — 이 기기에 번호·비번 저장 (개인 기기 전용) */}
            <label className="flex cursor-pointer items-start gap-2 pt-0.5">
              <input
                type="checkbox"
                checked={autoLogin}
                onChange={(e) => {
                  setAutoLoginOn(e.target.checked)
                  if (!e.target.checked) clearAutoLogin()
                }}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#2272eb]"
              />
              <span className="text-[14px] leading-5 text-[#334155]">
                자동 로그인
                <span className="ml-1 text-[11.5px] text-[#64748b]">· 개인 기기에서만 (공용 PC 금지)</span>
              </span>
            </label>
            <button type="submit" disabled={busy}
              className="!mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] py-3.5 text-[16px] font-extrabold text-white transition hover:brightness-110 disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 로그인
            </button>
          </form>

          {error ? (
            <div className="mt-3 rounded-xl bg-[#ffe4e6] px-3 py-2.5 text-[12.5px] font-semibold text-[#be123c]">
              <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />{error}
            </div>
          ) : null}

          {/* First-password setup (only when phone is registered & not set) */}
          {setupPhone ? (
            <div className="mt-4 rounded-2xl bg-[#e0f2fe] p-4">
              <div className="text-[13.5px] font-bold text-[#075985]">새 비밀번호를 설정해 주세요 (처음 로그인 또는 재설정 승인됨).</div>
              <p className="mt-0.5 text-[12px] text-[#334155]">관리자에게 받은 6자리 코드가 필요합니다(처음이면 초대 코드, 비밀번호를 잊었으면 재설정 확인 코드).</p>
              <input value={resetCode} onChange={(e) => setResetCode(e.target.value)} inputMode="numeric" maxLength={6} placeholder="초대 코드 / 확인 코드 6자리" autoComplete="one-time-code" className={`mt-2 tracking-widest ${smallInput}`} />
              <input type="password" value={pw1} onChange={(e) => setPw1(e.target.value)} placeholder="새 비밀번호 (8자 이상, 영문+숫자)" className={`mt-2 ${smallInput}`} />
              <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} placeholder="새 비밀번호 확인" className={`mt-1.5 ${smallInput}`} />
              <button type="button" onClick={() => void onSetup()} disabled={busy} className="mt-2.5 w-full rounded-xl bg-[#059669] py-3 text-[14.5px] font-bold text-white disabled:opacity-60">비밀번호 설정</button>
              {setupMsg ? <p className="mt-2 text-[12px] text-[#334155]">{setupMsg}</p> : null}
            </div>
          ) : null}

          {/* Forgot password */}
          <div className="mt-4 text-center">
            <button type="button" onClick={() => { setForgotOpen((v) => !v); setForgotMsg(undefined) }} className="text-[14px] font-semibold text-[#475569] hover:text-[#2272eb]">비밀번호 찾기</button>
          </div>
          {forgotOpen ? (
            <div className="mt-2 rounded-2xl bg-[#f1f5f9] p-3.5">
              <input value={forgotPhone} onChange={(e) => setForgotPhone(e.target.value)} inputMode="tel" placeholder="휴대폰 번호" className={smallInput} />
              <button type="button" onClick={onForgot} className="mt-2 w-full rounded-xl border border-[#2272eb] bg-white py-2.5 text-[14px] font-bold text-[#2272eb]">재설정 요청</button>
              {forgotMsg ? <p className="mt-2 text-[12px] text-[#334155]">{forgotMsg}</p> : null}
            </div>
          ) : null}

          <div className="mt-5 border-t border-[#e2e8f0] pt-4 text-center text-[12.5px] text-[#64748b]">등록된 직원만 이용할 수 있습니다.</div>

          {/* 테스트 빠른 로그인 — 숨긴 주소(?qa=…)에서만. 데모(목 데이터) 모드라 개인정보 노출 0. */}
          {qaEnabled && !isDemoMode() ? <QaDemoLogin /> : null}
          {isDemoMode() ? <DemoModeBar /> : null}

          {/* Local dev ONLY (Supabase not configured): demo-user picker. Production has no email login. */}
          {!supabaseConfigured ? (
            <div className="mt-4 border-t border-[#e2e8f0] pt-3">
              <div className="rounded-xl border border-[#e2e8f0] bg-white p-2">
                <div className="mb-1 text-[11px] font-semibold text-[#64748b]">로컬 MVP 로그인 (개발/테스트)</div>
                <div className="flex flex-wrap gap-1">
                  {DEMO_USERS.map((u) => (
                    <button key={u.id} type="button" onClick={() => login(u)} className="rounded-lg border border-[#e2e8f0] bg-white px-2 py-1 text-[11.5px] text-[#334155] hover:bg-[#f1f5f9]">
                      {u.name}·{ROLE_LABEL[u.role]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </div>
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
        <div className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-[#b0821f]">
          <FlaskConical className="h-3 w-3" /> 데모로 둘러보기 — 역할을 고르면 바로 체험
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {QA_ROLES.map((r) => (
            <button
              key={r.role}
              type="button"
              onClick={() => startDemo(r.role)}
              className="flex flex-col items-center justify-center gap-0.5 rounded-lg bg-[#0e1e3a] py-2.5 text-[12px] font-bold text-white hover:opacity-90"
            >
              <LogIn className="h-3.5 w-3.5" /> {r.label}
              <span className="text-[9px] font-medium text-white/70">체험</span>
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-slate-500">샘플(가짜) 데이터로 둘러보는 안전한 체험 모드입니다. 실제 고객 개인정보는 보이지 않습니다.</p>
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
