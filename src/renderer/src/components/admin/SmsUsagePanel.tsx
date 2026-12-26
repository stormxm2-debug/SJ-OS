import { AlertTriangle, BarChart3, Loader2, MessageSquareText, RefreshCw } from 'lucide-react'
import {
  formatSmsKstDateTime,
  formatSmsWon,
  SMS_USAGE_MIGRATION_FILE,
  smsMonthLabel,
  smsUsageFootnote,
  type SmsUnitCosts,
  type SmsUsageTotals,
  type StaffSmsUsageRow
} from '@shared/insurance/smsUsage'

/**
 * 관리 → 문자 사용량 화면의 표시 부분 (데이터는 SmsUsagePage 가 불러온다).
 *
 * - 상단: 제목 · 조회 달(input month, 기본 현재 한국 시간 달) · 새로고침
 * - KPI 카드: 이번 달 총 발송 건수 · SMS · LMS · 예상 총 비용(원)
 * - 회원별 표(1280): 이름 · SMS 건수 · LMS 건수 · 합계 건수 · 예상 금액(원) · 마지막 발송일
 *   좁은 화면(390)에서는 같은 값을 회원별 카드로 보여 준다(가로 넘침 없음).
 * - 표 미적용(SQL 전): 깨끗한 안내 배너 — 오류·빈 화면 없음.
 * - 각주: 예상 금액은 단가 설정 기준 참고치, 실제 청구는 솔라피 정산 내역 기준.
 */
export default function SmsUsagePanel({
  month,
  manager,
  loading,
  configured,
  error,
  rows,
  totals,
  costs,
  maxMonth,
  onMonthChange,
  onRefresh
}: {
  month: string
  /** 대표·관리자·총무 = true (전 직원 표). 그 외 = 본인 것만. */
  manager: boolean
  loading: boolean
  configured: boolean
  error?: string
  rows: StaffSmsUsageRow[]
  totals: SmsUsageTotals
  costs: SmsUnitCosts
  maxMonth?: string
  onMonthChange?: (month: string) => void
  onRefresh?: () => void
}): JSX.Element {
  const label = smsMonthLabel(month)
  const empty = !loading && !error && rows.length === 0

  return (
    <div className="space-y-4" data-testid="sms-usage-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-[20px] font-extrabold text-[#0e1e3a]">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#e8f3ff] text-[#1b64da]">
              <MessageSquareText className="h-4 w-4" />
            </span>
            {manager ? '문자 사용량' : '내 문자 사용량'}
          </h1>
          <p className="mt-1 text-[12.5px] text-[#64748b]">
            건강기록 조회 고객 링크 문자(send-hira-link-sms) 발송 기준 · 한국 시간 월 단위
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="sms-usage-month" className="sr-only">
            조회할 달
          </label>
          <input
            id="sms-usage-month"
            type="month"
            aria-label="조회할 달"
            value={month}
            max={maxMonth}
            onChange={(e) => {
              if (e.target.value && onMonthChange) onMonthChange(e.target.value)
            }}
            className="min-h-[40px] rounded-xl border border-[#cbd5e1] bg-white px-3 py-1.5 text-[13.5px] font-semibold text-[#0e1e3a] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2272eb]"
          />
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              aria-label="새로고침"
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 py-1.5 text-[12.5px] font-semibold text-[#0e1e3a] hover:bg-[#f8fafc]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> 새로고침
            </button>
          ) : null}
        </div>
      </div>

      {!configured ? (
        <div className="flex items-start gap-2 rounded-[22px] border border-[#fcd34d] bg-amber-50 p-4 text-[13.5px] leading-relaxed text-amber-900" data-testid="sms-usage-not-applied">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-bold">문자 사용량 표가 서버에 아직 적용되지 않았어요.</p>
            <p className="mt-1">
              Supabase SQL 편집기에서 <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[12.5px]">{SMS_USAGE_MIGRATION_FILE}</code>{' '}
              을 1회 실행하면 회원별 건수·예상 금액이 여기에 쌓입니다. 문자 발송은 지금도 그대로 동작합니다.
            </p>
          </div>
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 rounded-[22px] border border-[#fecaca] bg-red-50 p-4 text-[13.5px] text-red-800" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : loading ? (
        <div className="flex items-center gap-2 rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-[14px] text-[#64748b]">
          <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3" data-testid="sms-usage-kpis">
            <div className="rounded-[20px] border border-[#e2e8f0] bg-white p-3.5 sm:p-4">
              <div className="flex items-center gap-1 text-[12px] font-semibold text-[#64748b]">
                <BarChart3 className="h-3.5 w-3.5 shrink-0" /> 총 발송 건수
              </div>
              <div className="mt-1 text-[22px] font-extrabold leading-tight text-[#0e1e3a]" data-testid="sms-kpi-total">
                {totals.total.toLocaleString('ko-KR')}건
              </div>
              <div className="mt-0.5 text-[11.5px] text-[#94a3b8]">
                {label} · {manager ? `직원 ${totals.staffCount}명` : '내 발송'}
              </div>
            </div>
            <div className="rounded-[20px] border border-[#e2e8f0] bg-white p-3.5 sm:p-4">
              <div className="text-[12px] font-semibold text-[#64748b]">SMS</div>
              <div className="mt-1 text-[22px] font-extrabold leading-tight text-[#0e1e3a]" data-testid="sms-kpi-sms">
                {totals.sms.toLocaleString('ko-KR')}건
              </div>
              <div className="mt-0.5 text-[11.5px] text-[#94a3b8]">단가 {formatSmsWon(costs.SMS)}</div>
            </div>
            <div className="rounded-[20px] border border-[#e2e8f0] bg-white p-3.5 sm:p-4">
              <div className="text-[12px] font-semibold text-[#64748b]">LMS</div>
              <div className="mt-1 text-[22px] font-extrabold leading-tight text-[#0e1e3a]" data-testid="sms-kpi-lms">
                {totals.lms.toLocaleString('ko-KR')}건
              </div>
              <div className="mt-0.5 text-[11.5px] text-[#94a3b8]">단가 {formatSmsWon(costs.LMS)}</div>
            </div>
            <div className="rounded-[20px] border border-[#dbe6f5] bg-[#f5f9ff] p-3.5 sm:p-4">
              <div className="text-[12px] font-semibold text-[#475569]">예상 총 비용</div>
              <div className="mt-1 text-[22px] font-extrabold leading-tight text-[#1b64da]" data-testid="sms-kpi-cost">
                {formatSmsWon(totals.cost)}
              </div>
              <div className="mt-0.5 text-[11.5px] text-[#64748b]">참고치(정산 전)</div>
            </div>
          </div>

          {empty ? (
            <div className="rounded-[22px] border border-dashed border-[#cbd5e1] bg-white py-10 text-center text-[14px] text-[#64748b]" data-testid="sms-usage-empty">
              {label} 문자 발송 내역이 없습니다.
              <div className="mt-1 text-[12px] text-[#94a3b8]">건강기록 조회 화면에서 고객 링크 문자를 보내면 여기에 집계됩니다.</div>
            </div>
          ) : (
            <>
              {/* 1280px — 회원별 표 */}
              <div className="hidden overflow-hidden rounded-[22px] border border-[#e2e8f0] bg-white md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-[13px]" data-testid="sms-usage-table">
                    <thead>
                      <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-left text-[12px] text-[#64748b]">
                        <th scope="col" className="px-4 py-2.5 font-semibold">이름</th>
                        <th scope="col" className="px-3 py-2.5 text-right font-semibold">SMS 건수</th>
                        <th scope="col" className="px-3 py-2.5 text-right font-semibold">LMS 건수</th>
                        <th scope="col" className="px-3 py-2.5 text-right font-semibold">합계 건수</th>
                        <th scope="col" className="px-3 py-2.5 text-right font-semibold">예상 금액(원)</th>
                        <th scope="col" className="px-4 py-2.5 text-right font-semibold">마지막 발송일</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.staffId} className="border-b border-[#f1f5f9] text-[#0e1e3a]">
                          <td className="px-4 py-2.5 font-bold">{r.staffName}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{r.sms.toLocaleString('ko-KR')}건</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{r.lms.toLocaleString('ko-KR')}건</td>
                          <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{r.total.toLocaleString('ko-KR')}건</td>
                          <td className="px-3 py-2.5 text-right font-bold tabular-nums text-[#1b64da]">{formatSmsWon(r.cost)}</td>
                          <td className="px-4 py-2.5 text-right text-[12.5px] tabular-nums text-[#475569]">{formatSmsKstDateTime(r.lastSentAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-[#f8fafc] text-[#0e1e3a]">
                        <td className="px-4 py-2.5 font-extrabold">합계{manager ? ` · ${totals.staffCount}명` : ''}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{totals.sms.toLocaleString('ko-KR')}건</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{totals.lms.toLocaleString('ko-KR')}건</td>
                        <td className="px-3 py-2.5 text-right font-extrabold tabular-nums">{totals.total.toLocaleString('ko-KR')}건</td>
                        <td className="px-3 py-2.5 text-right font-extrabold tabular-nums text-[#1b64da]">{formatSmsWon(totals.cost)}</td>
                        <td className="px-4 py-2.5 text-right text-[12px] text-[#94a3b8]">—</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {/* 390px — 같은 값을 회원별 카드로 (가로 넘침 없음) */}
              <div className="space-y-2 md:hidden" data-testid="sms-usage-cards">
                {rows.map((r) => (
                  <div key={r.staffId} className="rounded-[20px] border border-[#e2e8f0] bg-white p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[15px] font-extrabold text-[#0e1e3a]">{r.staffName}</span>
                      <span className="shrink-0 text-[14.5px] font-extrabold tabular-nums text-[#1b64da]">{formatSmsWon(r.cost)}</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
                      <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[#334155]">SMS {r.sms}건</span>
                      <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[#334155]">LMS {r.lms}건</span>
                      <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[#1b64da]">합계 {r.total}건</span>
                    </div>
                    <div className="mt-1.5 text-[11.5px] text-[#64748b]">마지막 발송 {formatSmsKstDateTime(r.lastSentAt)}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="rounded-[20px] border border-[#e2e8f0] bg-[#f8fafc] px-4 py-3 text-[12px] leading-relaxed text-[#64748b]">
            <p className="font-semibold text-[#475569]" data-testid="sms-usage-footnote">
              {smsUsageFootnote(costs)}
            </p>
            <p className="mt-1">
              솔라피 접수에 성공한 발송 1건마다 기록되며(가린 번호만 저장 — 번호 원문·고객 이름 없음), 월 경계는 한국 시간(Asia/Seoul) 기준입니다.
              단가는 서버 시크릿 SOLAPI_SMS_UNIT_COST · SOLAPI_LMS_UNIT_COST 로 조정할 수 있습니다.
            </p>
          </div>
        </>
      )}
    </div>
  )
}
