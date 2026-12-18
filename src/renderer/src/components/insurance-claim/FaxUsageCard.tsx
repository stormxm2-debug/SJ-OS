import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2, Receipt } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { canSeeAdminMenu } from '@renderer/navigation/roleAccess'
import { listFaxUsage, type FaxUsageRow } from '@renderer/services/insurance-claim/claimFaxService'
import { FAX_PRICE_PER_PAGE, faxCost, formatWon } from '@renderer/services/insurance-claim/faxPages'

/**
 * FC별 팩스 사용료 — 자동청구 팩스 발송 장수 × 장당 110원(VAT 포함).
 * 대표·관리자·총무는 전 직원 정산표(+엑셀 CSV), FC는 본인 사용료만 본다.
 */

function thisMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export default function FaxUsageCard(): JSX.Element {
  const { session } = useSession()
  const manager = canSeeAdminMenu(session.role)
  const [month, setMonth] = useState(thisMonth())
  const [rows, setRows] = useState<FaxUsageRow[]>([])
  const [configured, setConfigured] = useState(true)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    void listFaxUsage(month).then((r) => {
      if (!alive) return
      setRows(r.rows)
      setConfigured(r.configured)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [month])

  const total = useMemo(() => rows.reduce((a, r) => ({ sends: a.sends + r.sends, pages: a.pages + r.pages }), { sends: 0, pages: 0 }), [rows])

  const downloadCsv = (): void => {
    const lines = [['FC', '발송 건수', '장수', `사용료(원, 장당 ${FAX_PRICE_PER_PAGE}원)`].join(',')]
    for (const r of rows) lines.push([`"${r.staffName.replace(/"/g, '""')}"`, r.sends, r.pages, faxCost(r.pages)].join(','))
    lines.push(['합계', total.sends, total.pages, faxCost(total.pages)].join(','))
    const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `팩스사용료_${month}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[14px] font-extrabold text-[#0e1e3a]">
            <Receipt className="h-4 w-4 text-[#2272eb]" /> {manager ? 'FC별 팩스 사용료' : '내 팩스 사용료'}
          </h3>
          <p className="text-[11px] text-[#64748b]">자동청구 팩스 1장당 {FAX_PRICE_PER_PAGE}원(VAT 포함) · 발송 완료 건만 집계</p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="rounded-lg border border-[#cbd5e1] bg-white px-2 py-1.5 text-[12px] text-[#0e1e3a]"
          />
          {manager && rows.length > 0 ? (
            <button
              type="button"
              onClick={downloadCsv}
              className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#0e1e3a] hover:bg-[#f1f5f9]"
            >
              <Download className="h-3.5 w-3.5" /> 엑셀
            </button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="mt-3 flex items-center gap-1.5 text-[12px] text-[#64748b]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> 불러오는 중…
        </div>
      ) : !configured ? (
        <p className="mt-3 text-[12px] text-[#b45309]">정산 기능이 서버에 아직 적용되지 않았습니다.</p>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-[12px] text-[#64748b]">{month} 팩스 발송 내역이 없습니다.</p>
      ) : (
        <table className="mt-3 w-full text-[12px]">
          <thead>
            <tr className="border-b border-[#e2e8f0] text-left text-[11px] text-[#64748b]">
              <th className="py-1.5 font-semibold">FC</th>
              <th className="py-1.5 text-right font-semibold">건수</th>
              <th className="py-1.5 text-right font-semibold">장수</th>
              <th className="py-1.5 text-right font-semibold">사용료</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.staffId} className="border-b border-[#f1f5f9] text-[#0e1e3a]">
                <td className="py-1.5 font-semibold">{r.staffName}</td>
                <td className="py-1.5 text-right">{r.sends}건</td>
                <td className="py-1.5 text-right">{r.pages}장</td>
                <td className="py-1.5 text-right font-bold">{formatWon(faxCost(r.pages))}</td>
              </tr>
            ))}
          </tbody>
          {manager && rows.length > 1 ? (
            <tfoot>
              <tr className="text-[#0e1e3a]">
                <td className="py-1.5 font-extrabold">합계</td>
                <td className="py-1.5 text-right">{total.sends}건</td>
                <td className="py-1.5 text-right">{total.pages}장</td>
                <td className="py-1.5 text-right font-extrabold text-[#1b64da]">{formatWon(faxCost(total.pages))}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      )}
    </div>
  )
}
