import { useEffect, useState } from 'react'
import { Target, TrendingDown, CheckCircle2 } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { currentMonth, myStatus, won, type MyStatus } from '@renderer/services/commercial/performanceCoachingService'

/**
 * FC 본인용 '이번달 내 실적 상태' 카드.
 * - 목표금액이 설정돼 있을 때만, FC 본인에게만 보인다.
 * - 면담(코칭) 메모는 표시하지 않는다(대표·관리자 전용).
 */
export default function MyTargetStatusCard(): JSX.Element | null {
  const { session } = useSession()
  const [st, setSt] = useState<MyStatus | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const s = await myStatus(currentMonth())
      if (alive) setSt(s)
    })()
    return () => {
      alive = false
    }
  }, [])

  // FC 본인에게만. 목표 미설정이면 숨긴다.
  if (session.role !== 'fc') return null
  if (!st || !st.hasTarget || st.target == null) return null

  const pct = st.target > 0 ? Math.min(100, Math.round((st.total / st.target) * 100)) : 0

  return (
    <div className={['rounded-2xl border p-4 shadow-sm', st.under ? 'border-rose-200 bg-white' : 'border-emerald-200 bg-white'].join(' ')}>
      <div className="flex items-center gap-1.5">
        <Target className="h-4 w-4 text-indigo-600" />
        <h3 className="text-sm font-bold text-slate-100">이번달 내 실적</h3>
        {st.under ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">
            <TrendingDown className="h-3 w-3" /> 목표 미달
          </span>
        ) : (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
            <CheckCircle2 className="h-3 w-3" /> 목표 달성
          </span>
        )}
      </div>

      <div className="mt-2 flex items-end justify-between">
        <span className="text-xl font-extrabold text-slate-100">{won(st.total)}</span>
        <span className="text-[12px] text-slate-500">목표 {won(st.target)}</span>
      </div>

      <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800">
        <div className={['h-full rounded-full', st.under ? 'bg-rose-500' : 'bg-emerald-500'].join(' ')} style={{ width: `${pct}%` }} />
      </div>

      {st.under ? (
        <p className="mt-2 text-[12px] font-semibold text-rose-600">목표까지 {won(st.shortfall)} 남았습니다 — 조금만 더!</p>
      ) : (
        <p className="mt-2 text-[12px] font-semibold text-emerald-700">목표를 달성했습니다. 수고하셨어요! 🎉</p>
      )}
    </div>
  )
}
