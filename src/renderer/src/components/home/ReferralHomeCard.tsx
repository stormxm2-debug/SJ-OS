import { useEffect, useState } from 'react'
import { HeartHandshake, ChevronRight } from 'lucide-react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listOpportunities } from '@renderer/services/commercial/policyReferralService'

/**
 * 홈 '소개 받을 타이밍' 카드. 대기중이고 임박(D-7 이내)한 소개 기회가 있을 때만 표시.
 * 누르면 소개 보드로 이동.
 */
export default function ReferralHomeCard(): JSX.Element | null {
  const { navigate } = useNavigation()
  const [count, setCount] = useState(0)
  const [topName, setTopName] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const ops = (await listOpportunities()).filter((o) => o.status === 'pending' && o.dday <= 7)
        if (!alive) return
        setCount(ops.length)
        setTopName(ops[0]?.customerName ?? null)
      } catch {
        /* 무시 */
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  if (count === 0) return null

  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'referral-board' })}
      className="flex w-full items-center gap-3 rounded-2xl border border-[#e6c877] bg-white p-4 text-left shadow-sm transition hover:shadow"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-[#c6982f]">
        <HeartHandshake className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-extrabold text-slate-100">오늘 소개 받을 타이밍 {count}건</div>
        <div className="truncate text-[12px] text-slate-500">{topName ? `${topName} 고객 외 — 바로 멘트 복사해 보내세요` : '바로 멘트 복사해 보내세요'}</div>
      </div>
      <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" />
    </button>
  )
}
