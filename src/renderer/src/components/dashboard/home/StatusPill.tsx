import { getStatusLabel, getStatusTone, type SystemStatusState } from './homeDashboardData'

interface StatusPillProps {
  label: string
  state: SystemStatusState
  detail: string
}

export default function StatusPill({ label, state, detail }: StatusPillProps): JSX.Element {
  return (
    <div className="flex items-center justify-between rounded-lg border border-[#e2e8f0] bg-[#f8fafc]/60 px-3 py-2.5">
      <div>
        <div className="text-sm font-medium text-[#1e293b]">{label}</div>
        <div className="text-xs text-[#64748b]">{detail}</div>
      </div>
      <span className={["rounded-full px-2.5 py-1 text-[11px] font-semibold", getStatusTone(state)].join(' ')}>
        {getStatusLabel(state)}
      </span>
    </div>
  )
}
