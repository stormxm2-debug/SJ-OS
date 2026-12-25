import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { getBackendConfig } from '@renderer/services/commercial/backendConfig'
import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import {
  HIRA_ALERT_COLUMNS,
  hiraAlertBody,
  hiraAlertFromRow,
  hiraAlertTitle,
  mergeHiraAlert,
  type HiraAlert,
  type HiraRequestRow
} from '@renderer/services/health-record/hiraUploadAlert'

/**
 * 심평원 동의·업로드 도착 카드 — 설계사가 어느 화면에 있든, 보낸 링크로 고객이
 * STEP 1 동의를 체크하면 우상단에 바로 뜬다: "🔔 {고객명}님 심평원 동의 완료!"
 * [건강기록 열기] → health-record 화면으로 이동. 고객이 PDF까지 올리면
 * "📤 {고객명}님 업로드 완료 — 바로 AI 분석 가능" 카드가 한 번 더 뜬다.
 *
 * - health_record_requests 실시간 구독(UPDATE: 링크 행 consented / INSERT: 업로드 행)
 *   + 8초 폴링 폴백 (소켓이 막힌 환경·복귀 직후에도 놓치지 않는다)
 * - 본인(staff_id === 내 계정)의 링크 알림만 — 대표·관리자도 남의 링크 알림은 받지 않는다.
 * - OtpLiveToast 와 같은 톤/닫기(X)/중복 방지(Set) — 같은 알림은 한 번만.
 */

const POLL_MS = 8000
const LOOKBACK_MS = 2 * 60 * 1000
let hiraToastChannelSeq = 0

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function HiraConsentLiveToast(): JSX.Element | null {
  const { session } = useSession()
  const { navigate } = useNavigation()
  const enabled = session.isLoggedIn && getBackendConfig().mode === 'supabase'
  const [alerts, setAlerts] = useState<HiraAlert[]>([])
  const seen = useRef<Set<string>>(new Set())
  const meRef = useRef<string>('')

  useEffect(() => {
    if (!enabled) return
    let alive = true
    let channel: any = null
    let pollId: number | undefined
    let onResume: (() => void) | null = null

    const accept = (row: HiraRequestRow | null | undefined): void => {
      const a = hiraAlertFromRow(row, meRef.current)
      if (!a) return
      setAlerts((prev) => mergeHiraAlert(prev, a, seen.current))
    }

    const scan = async (client: any, sinceMs: number): Promise<void> => {
      if (!meRef.current) return
      try {
        const res = await client
          .from('health_record_requests')
          .select(HIRA_ALERT_COLUMNS)
          .eq('staff_id', meRef.current)
          .in('provider', ['upload-link', 'upload', 'hyphen-link', 'hyphen'])
          .gte('updated_at', new Date(sinceMs).toISOString())
          .order('updated_at', { ascending: false })
          .limit(20)
        if (!alive) return
        const rows = (res?.data ?? []) as HiraRequestRow[]
        // 오래된 것부터 — 최신 알림이 위에 오게
        for (const row of [...rows].reverse()) accept(row)
      } catch {
        /* 폴링 실패는 다음 주기에 다시 시도 */
      }
    }

    const start = async (): Promise<void> => {
      const client: any = (await initSupabaseClient()) ?? getSupabaseClient()
      if (!client || !alive || typeof client.channel !== 'function') return
      try {
        const { data } = await client.auth.getSession()
        meRef.current = data?.session?.user?.id ?? session.id ?? ''
      } catch {
        meRef.current = session.id ?? ''
      }
      if (!alive || !meRef.current) return

      // 앱을 연 시점에 최근 2분 안에 들어온 동의·업로드도 한 번 보여 준다
      await scan(client, Date.now() - LOOKBACK_MS)
      if (!alive) return

      // 채널 이름은 (재)구독마다 고유하게 — 닫힌 채널 topic 재사용 방지
      channel = client.channel(`hira-consent-live-${++hiraToastChannelSeq}`)
      const handler = (payload: { new?: HiraRequestRow }): void => accept(payload?.new)
      const filter = `staff_id=eq.${meRef.current}`
      channel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'health_record_requests', filter }, handler)
      channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'health_record_requests', filter }, handler)
      channel.subscribe()

      // 폴링 폴백 — 실시간 소켓이 막혀 있어도 8초 안에 도착
      pollId = window.setInterval(() => {
        if (document.visibilityState === 'visible') void scan(client, Date.now() - POLL_MS - 4000)
      }, POLL_MS)
      onResume = (): void => {
        if (document.visibilityState === 'visible') void scan(client, Date.now() - LOOKBACK_MS)
      }
      document.addEventListener('visibilitychange', onResume)
      window.addEventListener('online', onResume)
    }
    void start()

    return () => {
      alive = false
      if (pollId !== undefined) window.clearInterval(pollId)
      if (onResume) {
        document.removeEventListener('visibilitychange', onResume)
        window.removeEventListener('online', onResume)
      }
      if (channel) {
        try {
          channel.unsubscribe()
        } catch {
          /* ignore */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, session.id])

  if (!enabled || alerts.length === 0) return null

  const dismiss = (key: string): void => setAlerts((prev) => prev.filter((a) => a.key !== key))

  return (
    <div data-testid="hira-consent-toast" className="fixed right-3 top-3 z-[61] flex w-[320px] max-w-[calc(100vw-24px)] flex-col gap-2">
      {alerts.map((a) => (
        <div key={a.key} data-alert-kind={a.kind} className="rounded-2xl border-2 border-[#c6982f] bg-[#0e1e3a] p-3 text-white shadow-2xl">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#e6c877]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#e6c877]" /> {a.kind === 'consent' ? '심평원 동의 도착' : '고객 업로드 도착'}
            <button type="button" aria-label="닫기" onClick={() => dismiss(a.key)} className="ml-auto rounded p-0.5 text-white/60 hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-1 text-[15px] font-extrabold leading-snug">{hiraAlertTitle(a)}</div>
          <div className="mt-1 text-[11.5px] leading-relaxed text-white/75">{hiraAlertBody(a)}</div>
          <button
            type="button"
            onClick={() => {
              navigate({ name: 'health-record' })
              dismiss(a.key)
            }}
            className="mt-2 inline-flex min-h-[36px] w-full items-center justify-center rounded-lg bg-[#c6982f] px-2.5 py-1.5 text-[12.5px] font-extrabold text-[#201603] hover:brightness-110"
          >
            건강기록 열기
          </button>
        </div>
      ))}
    </div>
  )
}
