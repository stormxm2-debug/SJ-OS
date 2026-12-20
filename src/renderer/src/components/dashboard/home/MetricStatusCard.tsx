import { RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'

interface MetricStatusCardProps {
  label: string
  value: string
  hint: string
  status: 'loading' | 'success' | 'error'
  error?: string | null
  isFallback?: boolean
  icon?: ReactNode
  onRefresh?: () => void
}

export default function MetricStatusCard({
  label,
  value,
  hint,
  status,
  error,
  isFallback = false,
  icon,
  onRefresh
}: MetricStatusCardProps): JSX.Element {
  const tone = status === 'error'
    ? 'bg-rose-500/10 text-rose-300'
    : status === 'loading'
      ? 'bg-amber-500/10 text-amber-300'
      : isFallback
        ? 'bg-[#f1f5f9] text-[#334155]'
        : 'bg-emerald-500/10 text-emerald-300'

  const statusLabel = status === 'error'
    ? '오류'
    : status === 'loading'
      ? '불러오는 중'
      : isFallback
        ? '폴백'
        : '실시간'

  return (
    <div className="rounded-xl border border-[#e2e8f0] bg-white/40 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#2272eb]/10 text-[#b3d4ff]">
            {icon}
          </div>
          <div>
            <div className="text-sm font-medium text-[#1e293b]">{label}</div>
            <div className="mt-1 text-2xl font-semibold text-[#0e1e3a]">{value}</div>
          </div>
        </div>
        {onRefresh && (
          <button type="button" onClick={onRefresh} className="rounded-lg border border-[#e2e8f0] p-2 text-[#475569] transition hover:border-[#2272eb]/40 hover:text-[#0e1e3a]">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="text-sm text-[#64748b]">{error ? error : hint}</div>
        <span className={["rounded-full px-2.5 py-1 text-[11px] font-semibold", tone].join(' ')}>{statusLabel}</span>
      </div>
    </div>
  )
}
