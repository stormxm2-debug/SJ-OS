import type { ReactNode } from 'react'

interface StatCardProps {
  label: string
  value: ReactNode
  sub?: string
  icon: ReactNode
  accent?: string
}

/** Top-row KPI tile for the CEO Dashboard. */
export default function StatCard({
  label,
  value,
  sub,
  icon,
  accent = 'bg-slate-800 text-slate-300'
}: StatCardProps): JSX.Element {
  return (
    <div className="flex items-center gap-4 rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
      <div
        className={[
          'flex h-11 w-11 items-center justify-center rounded-lg',
          accent
        ].join(' ')}
      >
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-2xl font-extrabold leading-none text-[#0e1e3a]">
          {value}
        </div>
        <div className="mt-1 text-xs font-bold text-[#64748b]">{label}</div>
        {sub && <div className="text-xs text-[#64748b]">{sub}</div>}
      </div>
    </div>
  )
}
