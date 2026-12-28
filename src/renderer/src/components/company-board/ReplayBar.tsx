import { Pause, Play } from 'lucide-react'
import { kstDateText, kstTimeText } from '@renderer/services/company-board/boardModel'
import { BTN_MAIN, BTN_SUB, FIELD, FOCUS } from './ui'

export type DayPick = 'today' | 'yesterday' | string

/** 지금 보기 / 지난 흐름 되돌려 보기 */
export default function ReplayBar({ day, onDay, now, from, end, at, live, playing, canPlay, bins, onSeek, onPlay, onLive }: {
  day: DayPick
  onDay: (d: DayPick) => void
  now: number
  from: number
  end: number
  at: number
  live: boolean
  playing: boolean
  canPlay: boolean
  bins: number[]
  onSeek: (t: number) => void
  onPlay: () => void
  onLive: () => void
}): JSX.Element {
  const max = Math.max(1, ...bins)
  const date = new Date(at + 9 * 3_600_000)
  const dayText = `${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일`
  const tab = (key: DayPick, label: string): JSX.Element => (
    <button type="button" aria-pressed={day === key} onClick={() => onDay(key)} className={`min-h-[36px] rounded-lg px-3 text-[14px] font-bold ${FOCUS} ${day === key ? 'bg-[#0e1e3a] text-white' : 'text-[#475569] hover:bg-[#f1f5f9]'}`}>{label}</button>
  )
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {tab('today', '오늘')}
        {tab('yesterday', '어제')}
        <label className="flex items-center gap-1.5 text-[14px] font-bold text-[#475569]">
          <span className="sr-only">날짜 고르기</span>
          <input type="date" value={kstDateText(from)} max={kstDateText(now)} onChange={(e) => e.target.value && onDay(e.target.value)} className={`${FIELD} min-h-[36px] py-1`} />
        </label>
        <div className="ml-auto flex items-center gap-2">
          <p aria-live="off" className="text-[14.5px] font-extrabold tabular-nums text-[#0e1e3a]">{live ? `지금 ${kstTimeText(now)}` : `${dayText} ${kstTimeText(Math.min(at, end - 1))}`}</p>
          {day === 'today' && !live ? <button type="button" onClick={onLive} className={BTN_MAIN}>지금으로</button> : null}
          <button type="button" onClick={onPlay} disabled={!canPlay} className={BTN_SUB}>
            {playing ? <Pause aria-hidden className="h-4 w-4" /> : <Play aria-hidden className="h-4 w-4" />}{playing ? '멈춤' : '되돌려 보기'}
          </button>
        </div>
      </div>
      <div className="mt-3">
        <div aria-hidden className="flex h-7 items-end gap-px px-2">
          {bins.map((n, i) => {
            const t = from + ((i + 0.5) / bins.length) * 86_400_000
            return <span key={i} className={`flex-1 rounded-sm ${n ? (t <= at ? 'bg-[#2272eb]' : 'bg-[#cbd5e1]') : 'bg-[#e2e8f0]'}`} style={{ height: n ? `${20 + (n / max) * 80}%` : '2px' }} />
          })}
        </div>
        <input
          type="range" min={from} max={from + 86_400_000} step={60_000} value={Math.min(at, end)}
          onChange={(e) => onSeek(Math.min(Number(e.target.value), end))}
          aria-label="보고 싶은 시각" aria-valuetext={kstTimeText(Math.min(at, end - 1))}
          className={`block h-6 w-full cursor-pointer accent-[#2272eb] ${FOCUS}`}
        />
        <div aria-hidden className="flex justify-between px-1 text-[12.5px] tabular-nums text-[#64748b]"><span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>24시</span></div>
      </div>
    </div>
  )
}
