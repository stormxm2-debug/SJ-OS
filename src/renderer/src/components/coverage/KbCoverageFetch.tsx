import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, FolderOpen, Loader2 } from 'lucide-react'
import { COVERAGE_ANALYSIS_FEATURE, coverageJobView, type CoverageJobSummary } from '@shared/insurance/coverageAnalysisJob'
import { fetchLatestCoverageJob, requestCoverageJob } from '@renderer/services/commercial/coverageAnalysisJobService'
import { classifyRegistrationWorkerStatus, registrationWorkerSupports } from '@renderer/services/commercial/registrationWorkerStatus'
import { fetchRegistrationWorkerSlot } from '@renderer/services/commercial/registrationWorkerStatusService'

const REFRESH_MS = 10_000

const BOX: Record<'none' | 'wait' | 'done' | 'failed', string> = {
  none: 'border-[#e2e8f0] bg-[#f8fafc] text-[#334155]',
  wait: 'border-[#bae6fd] bg-[#e0f2fe] text-[#075985]',
  done: 'border-[#a7f3d0] bg-[#d1fae5] text-[#065f46]',
  failed: 'border-[#fecdd3] bg-[#ffe4e6] text-[#be123c]'
}

/**
 * 고객을 고르면 나오는 'KB 보장분석 자동 받기' 한 줄.
 * PC 워커가 이 기능을 할 수 있을 때만 단추가 보이고, 화면을 보는 동안 10초마다 상태를 새로 읽는다.
 */
export default function KbCoverageFetch({
  staffId,
  customerId,
  onOpen,
  onArrived
}: {
  staffId: string
  customerId: string
  /** 받은 보장분석을 연다. 찾지 못하면 false */
  onOpen: (analysisId: string) => Promise<boolean>
  /** 보고 있는 동안 새로 도착했을 때 */
  onArrived: (analysisId: string) => void
}): JSX.Element | null {
  const [state, setState] = useState<{ customerId: string; job: CoverageJobSummary | null; supported: boolean; online: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const waitingId = useRef<string | null>(null)
  /** 보여 줄 것이 없으면 10초마다 묻지 않는다(화면에 돌아올 때만 다시 확인) */
  const nothingToShow = useRef(false)
  const arrived = useRef(onArrived)
  arrived.current = onArrived
  const shownCustomer = useRef(customerId)
  shownCustomer.current = customerId

  const refresh = useCallback(async (): Promise<void> => {
    const [jobRes, slot] = await Promise.all([fetchLatestCoverageJob(customerId), fetchRegistrationWorkerSlot(staffId)])
    // 읽지 못했거나 그 사이 고객을 바꿨으면 지금 화면을 그대로 둔다
    if (!jobRes.ok || !slot.ok || shownCustomer.current !== customerId) return
    const job = jobRes.job
    const kind = classifyRegistrationWorkerStatus(slot.raw, Date.now()).kind
    const supported = registrationWorkerSupports(slot.raw, COVERAGE_ANALYSIS_FEATURE)
    nothingToShow.current = !job && !supported
    setState({
      customerId,
      job,
      supported,
      online: kind === 'online-busy' || kind === 'online-idle'
    })
    if (job?.status === 'requested' || job?.status === 'running') waitingId.current = job.id
    else if (job && waitingId.current === job.id) {
      waitingId.current = null
      if (job.status === 'done' && job.analysisId) arrived.current(job.analysisId)
    }
  }, [customerId, staffId])

  useEffect(() => {
    waitingId.current = null
    nothingToShow.current = false
    setError('')
    const tick = (): void => {
      if (document.visibilityState !== 'hidden') void refresh()
    }
    tick()
    const timer = window.setInterval(() => {
      if (!nothingToShow.current) tick()
    }, REFRESH_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [refresh])

  // 고객을 바꾼 직후에는 앞 고객의 상태를 보여 주지 않는다.
  if (!state || state.customerId !== customerId) return null
  const view = coverageJobView(state.job, state)
  if (!view) return null

  const start = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    const r = await requestCoverageJob(customerId)
    if (!r.ok) setError(r.error ?? '')
    await refresh()
    setBusy(false)
  }
  const open = async (analysisId: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError((await onOpen(analysisId)) ? '' : '저장된 분석을 찾지 못했습니다. 다시 받아 주세요.')
    setBusy(false)
  }
  const analysisId = state.job?.status === 'done' ? state.job.analysisId : null
  const Icon = { none: Download, wait: Loader2, done: CheckCircle2, failed: AlertTriangle }[view.tone]

  return (
    <div role="status" aria-live="polite" className={['flex flex-col gap-2 rounded-xl border px-3 py-2.5 sm:flex-row sm:items-center', BOX[view.tone]].join(' ')}>
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <Icon className={['mt-0.5 h-4 w-4 shrink-0', view.tone === 'wait' ? 'animate-spin motion-reduce:animate-none' : ''].join(' ')} aria-hidden="true" />
        <div className="min-w-0">
          <div className="text-[13.5px] font-extrabold">{view.title}</div>
          <div className="break-words text-[12.5px] font-medium leading-relaxed">{error || view.detail}</div>
        </div>
      </div>
      {analysisId || view.action ? (
        <div className="flex shrink-0 flex-wrap gap-2 max-sm:pl-6">
          {analysisId ? (
            <button
              type="button"
              onClick={() => void open(analysisId)}
              disabled={busy}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#2272eb] px-3.5 py-2 text-[13px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" /> 보장분석표 열기
            </button>
          ) : null}
          {view.action ? (
            <button
              type="button"
              onClick={() => void start()}
              disabled={busy}
              className={[
                'inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-extrabold disabled:opacity-50',
                state.job ? 'border border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f1f5f9]' : 'bg-[#2272eb] text-white hover:brightness-110'
              ].join(' ')}
            >
              {view.action}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
