import { useEffect, useRef, useState } from 'react'
import { KeyRound, Copy, Check, X } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { getBackendConfig } from '@renderer/services/commercial/backendConfig'
import { listRecentCodes, subscribeCodes, type OtpCode } from '@renderer/services/commercial/otpRelayService'
import { copyText } from '@renderer/services/share/clipboard'

/**
 * 인증번호 도착 카드 — 대표·관리자·총무 화면 어디에 있든, FC 폰으로 보험사 인증번호가 오면
 * 오른쪽 위에 바로 뜬다(남은 시간·복사 버튼). 인증번호는 3분이면 만료되므로 전달함 화면을
 * 열어 두지 않아도 놓치지 않게 한다. 만료되면 자동으로 사라진다.
 */

// 인증번호(OTP) 실시간 알림은 총무비서(back-office) 계정에만 뜬다. (대표 지시 — 대표/관리자 제외)
const OTP_TOAST_ROLES = new Set(['back-office'])

export default function OtpLiveToast(): JSX.Element | null {
  const { session } = useSession()
  const { route, navigate } = useNavigation()
  const enabled = session.isLoggedIn && OTP_TOAST_ROLES.has(session.role) && getBackendConfig().mode === 'supabase'
  const [codes, setCodes] = useState<OtpCode[]>([])
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const seen = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!enabled) return
    let alive = true
    // 화면을 연 시점에 아직 살아 있는 코드도 보여 준다
    void listRecentCodes(10).then((rows) => {
      if (!alive) return
      rows.forEach((r) => seen.current.add(r.id))
      setCodes(rows.filter((r) => new Date(r.expires_at).getTime() > Date.now()))
    })
    const off = subscribeCodes((row) => {
      if (seen.current.has(row.id)) return
      seen.current.add(row.id)
      // 실시간 행에는 FC 이름이 없어 보충 조회
      void listRecentCodes(5).then((rows) => {
        const match = rows.find((r) => r.id === row.id) ?? row
        setCodes((prev) => [match, ...prev.filter((p) => p.id !== match.id)].slice(0, 5))
      })
    })
    return () => {
      alive = false
      off()
    }
  }, [enabled])

  // 남은 시간 표시용 1초 타이머 (보일 코드가 있을 때만)
  const hasLive = codes.some((c) => new Date(c.expires_at).getTime() > now)
  useEffect(() => {
    if (!hasLive) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [hasLive])

  if (!enabled || route.name === 'otp-relay') return null // 전달함 화면에서는 보드가 이미 보여 준다
  const live = codes.filter((c) => new Date(c.expires_at).getTime() > now && !dismissed.has(c.id))
  if (live.length === 0) return null

  const copy = async (c: OtpCode): Promise<void> => {
    if (await copyText(c.code)) {
      setCopiedId(c.id)
      window.setTimeout(() => setCopiedId(null), 1500)
    }
  }

  return (
    <div className="fixed right-3 top-3 z-[60] flex w-[300px] max-w-[calc(100vw-24px)] flex-col gap-2">
      {live.map((c) => {
        const left = Math.max(0, Math.round((new Date(c.expires_at).getTime() - now) / 1000))
        return (
          <div key={c.id} className="rounded-2xl border-2 border-[#c6982f] bg-[#0e1e3a] p-3 text-white shadow-2xl">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#e6c877]">
              <KeyRound className="h-3.5 w-3.5" /> 인증번호 도착
              {c.insurer ? <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px]">{c.insurer}</span> : null}
              <button
                type="button"
                aria-label="닫기"
                onClick={() => setDismissed((d) => new Set(d).add(c.id))}
                className="ml-auto rounded p-0.5 text-white/60 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-mono text-[26px] font-extrabold tracking-[0.18em]">{c.code}</span>
              <button
                type="button"
                onClick={() => void copy(c)}
                className="ml-auto inline-flex items-center gap-1 rounded-lg bg-[#c6982f] px-2.5 py-1.5 text-[12px] font-bold text-[#201603]"
              >
                {copiedId === c.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedId === c.id ? '복사됨' : '복사'}
              </button>
            </div>
            <div className="mt-1 flex items-center justify-between text-[11px] text-white/75">
              <span>{c.staffName ?? '직원'} 폰</span>
              <span className={left <= 30 ? 'font-bold text-rose-300' : ''}>
                {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} 남음
              </span>
            </div>
            <button type="button" onClick={() => navigate({ name: 'otp-relay' })} className="mt-1 text-[10px] text-[#e6c877] underline">
              인증번호 전달함 열기
            </button>
          </div>
        )
      })}
    </div>
  )
}
