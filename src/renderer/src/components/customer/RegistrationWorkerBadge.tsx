import { useEffect, useMemo, useState } from 'react'
import {
  classifyRegistrationWorkerStatus,
  registrationWorkerStatusLabel,
  type RegistrationWorkerStatusKind
} from '@renderer/services/commercial/registrationWorkerStatus'
import { fetchRegistrationWorkerSlot } from '@renderer/services/commercial/registrationWorkerStatusService'

const REFRESH_MS = 30_000

const TONE: Record<RegistrationWorkerStatusKind, string> = {
  'online-busy': 'border-emerald-200 bg-emerald-50 text-emerald-700',
  'online-idle': 'border-emerald-200 bg-emerald-50 text-emerald-700',
  offline: 'border-slate-200 bg-slate-100 text-slate-600',
  never: 'border-slate-200 bg-slate-100 text-slate-500'
}

/**
 * 고객등록 현황 맨 위의 `PC 워커 상태` 배지 한 줄.
 * 내 계정의 app_settings `registration_worker_slot:<staff_id>` 만 읽는다(고객 정보·비밀값 없음).
 * 화면이 보이는 동안만 30초마다 조용히 새로 읽고, 다시 화면에 돌아오면 바로 읽는다.
 */
export default function RegistrationWorkerBadge({ staffId }: { staffId?: string }): JSX.Element | null {
  // undefined = 아직 한 번도 못 읽음(배지 숨김) · null = 기록 없음
  const [raw, setRaw] = useState<string | null | undefined>(undefined)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  useEffect(() => {
    if (!staffId) return
    let active = true
    const refresh = async (): Promise<void> => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const res = await fetchRegistrationWorkerSlot(staffId)
      if (!active) return
      if (res.ok) setRaw(res.raw)
      setNowMs(Date.now())
    }
    const onVisible = (): void => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void refresh()
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), REFRESH_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [staffId])

  const status = useMemo(
    () => (raw === undefined ? null : classifyRegistrationWorkerStatus(raw, nowMs)),
    [raw, nowMs]
  )
  if (!status) return null

  return (
    <div className="mb-2 flex min-w-0 items-center">
      <span
        role="status"
        aria-live="polite"
        title="PC 워커(고객등록 자동화)가 1분마다 신호를 남깁니다. 3분 넘게 신호가 없으면 꺼진 것으로 표시합니다."
        className={[
          'inline-flex max-w-full items-center truncate whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold',
          TONE[status.kind]
        ].join(' ')}
      >
        {registrationWorkerStatusLabel(status)}
      </span>
    </div>
  )
}
