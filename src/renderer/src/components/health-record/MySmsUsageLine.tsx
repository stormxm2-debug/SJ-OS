import { useEffect, useState } from 'react'
import { MessageSquareText } from 'lucide-react'
import { listStaffSmsUsage } from '@renderer/services/health-record/smsUsageService'
import {
  aggregateStaffSmsUsage,
  formatSmsWon,
  smsMonthKeyKst,
  type SmsUsageTotals
} from '@shared/insurance/smsUsage'

/**
 * 건강기록 조회 화면 맨 위 — 이번 달 내 문자 사용량 한 줄 (직원 본인 것만).
 * 관리 → 문자 사용량(전 직원 표)과 같은 원장(staff_sms_usage_logs)을 본인 행만 집계한다.
 * 표가 아직 없거나 오류면 조용히 숨긴다(직원 화면 방해 없음).
 */
export function MySmsUsageLineView({
  totals,
  monthLabel
}: {
  totals: SmsUsageTotals
  monthLabel: string
}): JSX.Element {
  return (
    <div
      data-testid="my-sms-usage"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border border-[#e2e8f0] bg-white px-4 py-2.5 text-[12.5px] text-[#475569]"
    >
      <span className="inline-flex items-center gap-1 font-bold text-[#0e1e3a]">
        <MessageSquareText className="h-3.5 w-3.5 text-[#1b64da]" /> {monthLabel} 내 문자 사용량
      </span>
      <span data-testid="my-sms-usage-total" className="font-extrabold text-[#0e1e3a]">
        총 {totals.total}건
      </span>
      <span className="text-[#64748b]">
        (SMS {totals.sms} · LMS {totals.lms})
      </span>
      <span className="font-bold text-[#1b64da]">예상 {formatSmsWon(totals.cost)}</span>
      <span className="text-[11px] text-[#94a3b8]">단가 설정 기준 참고치 · 실제 청구는 솔라피 정산 기준</span>
    </div>
  )
}

export default function MySmsUsageLine(): JSX.Element | null {
  const [month] = useState<string>(() => smsMonthKeyKst())
  const [totals, setTotals] = useState<SmsUsageTotals | null>(null)

  useEffect(() => {
    let alive = true
    void listStaffSmsUsage(month, { mine: true }).then((r) => {
      if (!alive) return
      if (!r.configured || r.error) {
        setTotals(null)
        return
      }
      const agg = aggregateStaffSmsUsage(r.rows, { names: r.names })
      setTotals(agg.totals)
    })
    return () => {
      alive = false
    }
  }, [month])

  if (!totals) return null
  const [y, m] = month.split('-')
  return <MySmsUsageLineView totals={totals} monthLabel={`${y}년 ${Number(m)}월`} />
}
