import { useEffect, useState } from 'react'
import { Loader2, RefreshCw, ChevronRight } from 'lucide-react'
import {
  loadStaffTable,
  setStaffOverviewPrefill,
  type StaffTableRow
} from '@renderer/services/commercial/staffOverviewService'
import { currentMonth } from '@renderer/services/commercial/performanceRecordsService'
import { ROLE_LABEL } from '@renderer/navigation/roleAccess'
import { useNavigation } from '@renderer/navigation/NavigationContext'

/**
 * 전 직원 정리표 (관리자 전용) — 전 직원의 고객·실적·일정·출퇴근을 한 표로.
 * 행 클릭 → 직원 현황 상세(탭)로 이동. 읽기 전용.
 */
export default function StaffTablePage(): JSX.Element {
  const { navigate } = useNavigation()
  const [rows, setRows] = useState<StaffTableRow[]>([])
  const [loading, setLoading] = useState(true)
  const month = currentMonth()

  const load = async (): Promise<void> => {
    setLoading(true)
    setRows(await loadStaffTable(month))
    setLoading(false)
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openDetail = (id: string): void => {
    setStaffOverviewPrefill(id)
    navigate({ name: 'staff-overview' })
  }

  const won = (n: number): string => n.toLocaleString('ko-KR')
  const totals = rows.reduce(
    (t, r) => ({ cust: t.cust + r.customerCount, total: t.total + r.total, up: t.up + r.upcoming, fee: t.fee + r.lateFee }),
    { cust: 0, total: 0, up: 0, fee: 0 }
  )

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[12px] font-bold text-[#64748b]">{month} · {rows.length}명</span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#e2e8f0] px-2.5 py-1.5 text-[12.5px] font-semibold text-[#0e1e3a] hover:bg-[#f1f5f9]"
        >
          <RefreshCw className={['h-3.5 w-3.5', loading ? 'animate-spin' : ''].join(' ')} /> 새로고침
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 rounded-2xl border border-[#e2e8f0] bg-white p-6 text-[15px] text-[#64748b]">
          <Loader2 className="h-4 w-4 animate-spin" /> 전 직원 데이터를 모으는 중…
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a]">
          <table className="w-full min-w-[860px] text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[12.5px] text-[#64748b]">
                <th className="px-3 py-2.5 font-semibold">직원</th>
                <th className="px-2 py-2.5 text-right font-semibold">고객</th>
                <th className="px-2 py-2.5 text-right font-semibold">생보</th>
                <th className="px-2 py-2.5 text-right font-semibold">손보</th>
                <th className="px-2 py-2.5 text-right font-semibold">단기납</th>
                <th className="px-2 py-2.5 text-right font-semibold">총매출</th>
                <th className="px-2 py-2.5 text-right font-semibold">계약</th>
                <th className="px-2 py-2.5 text-right font-semibold">예정일정</th>
                <th className="px-2 py-2.5 text-right font-semibold">출근</th>
                <th className="px-2 py-2.5 text-right font-semibold">지각</th>
                <th className="px-2 py-2.5 text-right font-semibold">벌금</th>
                <th className="px-2 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e2e8f0]/40">
              {rows.map((r, i) => (
                <tr key={r.id} onClick={() => openDetail(r.id)} className="cursor-pointer transition hover:bg-[#2272eb]/5">
                  <td className="px-3 py-2.5">
                    <span className="flex items-center gap-2">
                      <span className={['flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-black', i === 0 && r.total > 0 ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#64748b]'].join(' ')}>
                        {i + 1}
                      </span>
                      <span>
                        <span className="block text-[14.5px] font-bold text-[#0e1e3a]">{r.name}</span>
                        <span className="block text-[12px] text-[#64748b]">{ROLE_LABEL[r.role as keyof typeof ROLE_LABEL] ?? r.role}</span>
                      </span>
                    </span>
                  </td>
                  <td className="px-2 py-2.5 text-right font-semibold text-[#1e293b]">{r.customerCount}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-[#475569]">{won(r.life)}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-[#475569]">{won(r.nonLife)}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-[#475569]">{won(r.shortTerm)}</td>
                  <td className="px-2 py-2.5 text-right">
                    <span className="tabular-nums text-[14.5px] font-extrabold text-[#1b64da]">{won(r.total)}</span>
                    {r.perfSource === 'excel' ? <span className="ml-1 rounded bg-emerald-50 px-1 text-[11px] font-bold text-emerald-600">엑셀</span> : null}
                  </td>
                  <td className="px-2 py-2.5 text-right text-[#334155]">{r.contractCount}</td>
                  <td className="px-2 py-2.5 text-right text-[#334155]">{r.upcoming}</td>
                  <td className="px-2 py-2.5 text-right text-[#334155]">{r.workDays}일</td>
                  <td className={['px-2 py-2.5 text-right font-semibold', r.lateDays > 0 ? 'text-rose-600' : 'text-[#475569]'].join(' ')}>{r.lateDays}</td>
                  <td className={['px-2 py-2.5 text-right tabular-nums', r.lateFee > 0 ? 'font-bold text-rose-600' : 'text-[#475569]'].join(' ')}>{won(r.lateFee)}</td>
                  <td className="px-2 py-2.5 text-[#475569]">
                    <ChevronRight className="h-3.5 w-3.5" />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-[#e2e8f0] bg-[#f8fafc] text-[13.5px] font-extrabold">
                <td className="px-3 py-2.5 text-[#334155]">합계</td>
                <td className="px-2 py-2.5 text-right text-[#0e1e3a]">{totals.cust}</td>
                <td colSpan={3} />
                <td className="px-2 py-2.5 text-right tabular-nums text-[#1b64da]">{won(totals.total)}</td>
                <td colSpan={2} />
                <td className="px-2 py-2.5 text-right text-[#334155]" colSpan={2}>예정 {totals.up}건</td>
                <td className="px-2 py-2.5 text-right tabular-nums text-rose-600">{won(totals.fee)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="text-[12.5px] text-[#64748b]">행을 클릭하면 해당 직원의 상세(고객·일정·상담·실적·출퇴근 탭)로 이동합니다. 총매출 = 생보+손보+단기납×60%, 엑셀 배지 = 관리자 엑셀 우선 적용.</p>
    </div>
  )
}
