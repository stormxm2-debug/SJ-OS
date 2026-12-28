import { useCallback, useEffect, useState } from 'react'
import CardCheckLeadsBoard from '@renderer/components/card-check/CardCheckLeadsBoard'
import {
  CARD_CHECK_LEADS_LOAD_ERROR,
  listCardCheckLeads,
  updateCardCheckLeadMemo,
  updateCardCheckLeadStatus
} from '@renderer/services/card-check/cardCheckLeadsService'
import type { CardCheckLeadRow, CardCheckLeadStatus } from '@shared/insurance/cardCheckLeads'

/**
 * 영업·관리 → 명함 리드 (route 'card-check-leads').
 *
 * - 지점장 명함 QR '1분 무료체크' 신청(card_check_leads)을 최신순으로 보여 준다.
 * - 상태 1탭 변경은 화면에 먼저 반영(낙관적)하고 저장에 실패하면 되돌린다.
 * - 메모 저장 실패 시에도 이전 메모를 유지하고 오류 알림을 띄운다.
 * - 표 미적용(SQL 전)이면 configured:false → Board 가 안내 배너를 보여 준다.
 */
export default function CardCheckLeadsPage(): JSX.Element {
  const [state, setState] = useState<{
    loading: boolean
    configured: boolean
    error?: string
    rows: CardCheckLeadRow[]
  }>({ loading: true, configured: true, rows: [] })
  const [notice, setNotice] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let alive = true
    setState((s) => ({ ...s, loading: true, error: undefined }))
    void listCardCheckLeads().then((r) => {
      if (!alive) return
      setState({ loading: false, configured: r.configured, error: r.error, rows: r.rows })
    })
    return () => {
      alive = false
    }
  }, [reloadKey])

  const refresh = useCallback(() => {
    setNotice(null)
    setReloadKey((k) => k + 1)
  }, [])

  const changeStatus = useCallback(async (id: string, status: CardCheckLeadStatus): Promise<void> => {
    let previous: CardCheckLeadStatus | null = null
    setState((s) => ({
      ...s,
      rows: s.rows.map((r) => {
        if (r.id !== id) return r
        previous = r.status
        return { ...r, status }
      })
    }))
    setNotice(null)
    const res = await updateCardCheckLeadStatus(id, status)
    if (!res.ok) {
      if (previous) {
        const revertTo = previous
        setState((s) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? { ...r, status: revertTo } : r)) }))
      }
      setNotice(res.error ?? CARD_CHECK_LEADS_LOAD_ERROR)
    }
  }, [])

  const saveMemo = useCallback(async (id: string, memo: string): Promise<void> => {
    setNotice(null)
    const res = await updateCardCheckLeadMemo(id, memo)
    if (res.ok) {
      const trimmed = memo.trim().slice(0, 2000)
      setState((s) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? { ...r, memo: trimmed || null } : r)) }))
    } else {
      setNotice(res.error ?? CARD_CHECK_LEADS_LOAD_ERROR)
    }
  }, [])

  return (
    <CardCheckLeadsBoard
      rows={state.rows}
      loading={state.loading}
      configured={state.configured}
      error={state.error}
      notice={notice}
      onRefresh={refresh}
      onChangeStatus={changeStatus}
      onSaveMemo={saveMemo}
    />
  )
}
