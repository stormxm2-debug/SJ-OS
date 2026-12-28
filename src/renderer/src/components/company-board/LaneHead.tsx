/** 흐름판 한 칸의 머리 — 숫자가 든 마디와 다음 칸으로 이어지는 선. 휴대폰에서는 왼쪽 세로 마디가 된다. */
export default function LaneHead({ label, count, tone, last, tag, vertical }: {
  label: string
  count: number
  tone: 'idle' | 'busy' | 'mine' | 'done'
  last: boolean
  tag?: string
  vertical: boolean
}): JSX.Element {
  const node = { idle: 'bg-[#f1f5f9] text-[#64748b]', busy: 'bg-[#2272eb] text-white', mine: 'bg-[#92400e] text-white', done: 'bg-[#065f46] text-white' }[tone]
  const circle = (
    <span className={`relative z-[1] inline-flex h-8 min-w-[32px] shrink-0 items-center justify-center rounded-full px-2 text-[14.5px] font-extrabold tabular-nums ${node}`}>{count}</span>
  )
  const text = (
    <span className="min-w-0">
      <span className="block text-[14.5px] font-extrabold text-[#0e1e3a]">{label}</span>
      {tag ? <span className={`block text-[12.5px] font-bold ${tone === 'mine' ? 'text-[#92400e]' : 'text-[#64748b]'}`}>{tag}</span> : null}
    </span>
  )
  if (vertical) return <div className="flex items-center gap-2.5">{circle}{text}</div>
  return (
    <div className="relative">
      {last ? null : <span aria-hidden className="absolute left-4 right-[-12px] top-4 h-0.5 -translate-y-1/2 bg-[#cbd5e1]" />}
      {circle}
      <div className="mt-1.5 min-h-[38px]">{text}</div>
    </div>
  )
}
