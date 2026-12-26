import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSession } from '@renderer/navigation/SessionContext'
import { canSeeAdminMenu } from '@renderer/navigation/roleAccess'
import SmsUsagePanel from '@renderer/components/admin/SmsUsagePanel'
import { listStaffSmsUsage } from '@renderer/services/health-record/smsUsageService'
import {
  aggregateStaffSmsUsage,
  inferSmsUnitCostsFromLedger,
  smsMonthKeyKst,
  type SmsUsageLedgerRow
} from '@shared/insurance/smsUsage'

/**
 * 관리 → 문자 사용량 (route 'sms-usage').
 *
 * - 대표·관리자·총무: 전 직원의 이번 달 SMS/LMS 건수·예상 금액·마지막 발송일.
 * - 그 외 직원: 자기 행만(RLS + mine 조건) — 관리자 표가 아닌 '내 문자 사용량'으로 보인다.
 * - 기본 달 = 현재 한국 시간 월(YYYY-MM). 표 미적용(SQL 전)이면 SmsUsagePanel 이 안내 배너를 보여 준다.
 */
export default function SmsUsagePage(): JSX.Element {
  const { session } = useSession()
  const manager = canSeeAdminMenu(session.role)
  const [month, setMonth] = useState<string>(() => smsMonthKeyKst())
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<{
    loading: boolean
    configured: boolean
    error?: string
    rows: SmsUsageLedgerRow[]
    names: Record<string, string>
  }>({ loading: true, configured: true, rows: [], names: {} })

  useEffect(() => {
    let alive = true
    setState((s) => ({ ...s, loading: true, error: undefined }))
    void listStaffSmsUsage(month, { mine: !manager }).then((r) => {
      if (!alive) return
      setState({ loading: false, configured: r.configured, error: r.error, rows: r.rows, names: r.names })
    })
    return () => {
      alive = false
    }
  }, [month, manager, reloadKey])

  const agg = useMemo(() => aggregateStaffSmsUsage(state.rows, { names: state.names }), [state.rows, state.names])
  const costs = useMemo(() => inferSmsUnitCostsFromLedger(state.rows), [state.rows])

  const refresh = useCallback(() => setReloadKey((k) => k + 1), [])

  return (
    <SmsUsagePanel
      month={month}
      manager={manager}
      loading={state.loading}
      configured={state.configured}
      error={state.error}
      rows={agg.rows}
      totals={agg.totals}
      costs={costs}
      maxMonth={smsMonthKeyKst()}
      onMonthChange={setMonth}
      onRefresh={refresh}
    />
  )
}
