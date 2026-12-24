import { useEffect, useState } from 'react'
import { Check, Copy, KeyRound, Loader2 } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { copyText } from '@renderer/services/share/clipboard'
import {
  latestLiveCode,
  latestLiveCodeForInsurer,
  listRecentCodes,
  subscribeCodes,
  type OtpCode
} from '@renderer/services/commercial/otpRelayService'

/**
 * SJ 인증번호 실시간 스트립 — 대표·관리자·총무 화면용.
 *
 * 기존 otp_codes(FC 폰 포워더 → SJ 인증번호 전달함)를 그대로 읽는다(DB·엣지함수 변경 없음).
 *  - subscribeCodes 로 새 INSERT 즉시 반영
 *  - 5초 폴링 폴백(WebSocket 이 간헐적으로 안 붙는 환경 대비)
 *  - 3분 만료 필터 후 가장 최근 '살아 있는' 코드 1건만 표시(직원명·남은 초·복사)
 *  - insurer 를 넘기면 **그 보험사 OTP만** 표시한다(보험사가 다르면 다른 번호로 폴백하지 않고 대기 문구).
 */

const OTP_STRIP_ROLES = new Set(['owner', 'admin', 'back-office'])
const POLL_MS = 5000

export default function OtpLiveStrip({ insurer }: { insurer?: string } = {}): JSX.Element | null {
  const insurerName = String(insurer ?? '').trim()
  const { session } = useSession()
  const enabled = session.isLoggedIn && OTP_STRIP_ROLES.has(session.role)
  const [rows, setRows] = useState<OtpCode[]>([])
  const [now, setNow] = useState(Date.now())
  const [loading, setLoading] = useState(true)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const refresh = async (): Promise<void> => {
      const next = await listRecentCodes(15)
      if (!alive) return
      setRows(next)
      setNow(Date.now())
      setLoading(false)
    }
    void refresh()

    const off = subscribeCodes((row) => {
      // 실시간 행에는 staffName 이 없으므로 먼저 행을 붙인 뒤 이름 포함 목록으로 보충한다.
      setRows((prev) => [row, ...prev.filter((p) => p.id !== row.id)].slice(0, 20))
      setNow(Date.now())
      void refresh()
    })
    const poll = window.setInterval(() => void refresh(), POLL_MS)
    return () => {
      alive = false
      off()
      window.clearInterval(poll)
    }
  }, [enabled])

  const live = insurerName ? latestLiveCodeForInsurer(rows, insurerName, now) : latestLiveCode(rows, now)
  const liveId = live?.id
  useEffect(() => {
    if (!liveId) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [liveId])

  if (!enabled) return null

  const left = live ? Math.max(0, Math.ceil((Date.parse(live.expires_at) - now) / 1000)) : 0
  const copy = async (): Promise<void> => {
    if (!live) return
    if (await copyText(live.code)) {
      setCopiedId(live.id)
      window.setTimeout(() => setCopiedId((id) => (id === live.id ? null : id)), 1500)
    }
  }

  return (
    <div className="rounded-xl border-2 border-[#c6982f] bg-[#0e1e3a] p-3 text-white">
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-bold text-[#e6c877]">
        <KeyRound className="h-3.5 w-3.5" /> SJ 인증번호
        <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/80">
          3분 내 최신
        </span>
        {loading ? (
          <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-medium text-white/60">
            <Loader2 className="h-3 w-3 animate-spin" /> 불러오는 중
          </span>
        ) : null}
      </div>

      {!live ? (
        <p className="mt-2 text-[12.5px] leading-5 text-white/70">
          {insurerName
            ? `${insurerName} 인증번호 대기 중`
            : '지금 살아 있는 인증번호가 없습니다. 직원이 보험사 전산에 로그인하면 여기에 자동으로 뜹니다.'}
        </p>
      ) : (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <span className="font-mono text-[26px] font-extrabold leading-none tracking-[0.18em]">{live.code}</span>
          <button
            type="button"
            onClick={() => void copy()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#c6982f] px-2.5 py-1.5 text-[12px] font-bold text-[#201603] hover:brightness-110"
          >
            {copiedId === live.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedId === live.id ? '복사됨' : '복사'}
          </button>
          <span className="ml-auto flex items-center gap-2 text-[11px] text-white/80">
            {live.insurer ? (
              <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold">{live.insurer}</span>
            ) : null}
            <span>{live.staffName || '직원'} 폰</span>
            <span className={left <= 30 ? 'font-bold text-rose-300' : 'font-semibold text-[#e6c877]'}>
              {left}초 남음
            </span>
          </span>
        </div>
      )}
      <p className="mt-1.5 text-[10px] text-white/45">인증번호 전달함과 자동 연동 · 5초마다 새 번호 확인</p>
    </div>
  )
}
