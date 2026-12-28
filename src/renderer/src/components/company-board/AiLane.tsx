import { Loader2 } from 'lucide-react'
import { agentOf } from '@renderer/services/ai-room/aiRoomService'
import { AI_COLUMNS, agoText, type AiColumn, type PlacedJob } from '@renderer/services/company-board/boardModel'
import LaneHead from './LaneHead'
import { FOCUS, useFlip } from './ui'

const SOURCE_LABEL = { ceo: '', morning: '아침 회의', evening: '저녁 보고' } as const
const SHOWN = 4

function JobCard({ p, now, live, selected, onSelect }: { p: PlacedJob; now: number; live: boolean; selected: boolean; onSelect: (id: string) => void }): JSX.Element {
  const { job } = p
  const failed = p.stage === 'failed'
  const busy = live && !failed && (p.stage === 'intake' || p.stage === 'planning' || (p.stage === 'working' && job.track !== 'dev'))
  const agent = live && job.currentAgent ? agentOf(job.currentAgent) : undefined
  const since = agoText(p.since, now)
  const line = failed
    ? '실패했습니다. 눌러서 확인'
    : live && job.currentNote
      ? job.currentNote
      : p.stage === 'asking' ? '답을 기다립니다' : p.stage === 'approval' ? '결재를 기다립니다' : p.stage === 'working' && job.track === 'dev' ? '개발 대기' : ''
  return (
    <button
      type="button"
      data-flip={job.id}
      onClick={() => onSelect(job.id)}
      aria-pressed={selected}
      className={[
        'block w-full rounded-xl px-3 py-2.5 text-left transition-colors', FOCUS,
        failed ? 'bg-[#ffe4e6] hover:bg-[#fecdd3]' : p.stage === 'asking' || p.stage === 'approval' ? 'bg-[#fef3c7] hover:bg-[#fde68a]' : 'bg-[#f1f5f9] hover:bg-[#e2e8f0]',
        selected ? 'ring-2 ring-[#2272eb]' : ''
      ].join(' ')}
    >
      <span className="line-clamp-2 text-[14px] font-bold leading-snug text-[#0e1e3a]">{job.title || job.command || '제목 없음'}</span>
      {line ? (
        <span className="mt-1 flex items-start gap-1 text-[12.5px] leading-snug text-[#334155]">
          {busy ? <Loader2 aria-hidden className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-[#2272eb] motion-reduce:animate-none" /> : null}
          <span className="line-clamp-2 min-w-0">{agent ? <b className="font-extrabold">{agent.name} </b> : null}{line}</span>
        </span>
      ) : null}
      <span className="mt-1 flex flex-wrap gap-x-2 text-[12.5px] text-[#475569]">
        {SOURCE_LABEL[job.source] ? <span className="font-bold">자동</span> : null}
        {job.track === 'dev' ? <span className="font-bold">앱 개발</span> : null}
        <span>{since === '방금' ? since : p.stage === 'done' || failed ? `${since} 전` : `${since}째`}</span>
      </span>
    </button>
  )
}

export default function AiLane({ board, now, live, vertical, selectedId, onSelect, showAll, onShowAll }: {
  board: Record<AiColumn, PlacedJob[]>
  now: number
  live: boolean
  vertical: boolean
  selectedId: string | null
  onSelect: (id: string) => void
  showAll: boolean
  onShowAll: () => void
}): JSX.Element {
  const box = useFlip(AI_COLUMNS.map((c) => `${c.key}:${board[c.key].map((p) => p.job.id).join(',')}`).join('|'))
  return (
    <div ref={box} className={vertical ? 'divide-y divide-[#e2e8f0]' : 'grid grid-cols-6 gap-3'}>
      {AI_COLUMNS.map((c, i) => {
        const list = board[c.key]
        const shown = showAll ? list : list.slice(0, SHOWN)
        return (
          <section key={c.key} aria-label={`${c.label} ${list.length}건`} className={vertical ? 'py-3 first:pt-0 last:pb-0' : 'min-w-0'}>
            <LaneHead
              label={c.label}
              count={list.length}
              tone={!list.length ? 'idle' : c.mine ? 'mine' : c.key === 'done' ? 'done' : 'busy'}
              last={i === AI_COLUMNS.length - 1}
              tag={c.mine && list.length ? '대표님 차례' : c.hint}
              vertical={vertical}
            />
            {shown.length ? (
              <div className="mt-2 space-y-2">
                {shown.map((p) => <JobCard key={p.job.id} p={p} now={now} live={live} selected={selectedId === p.job.id} onSelect={onSelect} />)}
                {list.length > shown.length ? (
                  <button type="button" onClick={onShowAll} className={`w-full rounded-lg py-1.5 text-[13px] font-bold text-[#1b64da] hover:bg-[#f1f5f9] ${FOCUS}`}>{list.length - shown.length}건 더 보기</button>
                ) : null}
              </div>
            ) : null}
          </section>
        )
      })}
    </div>
  )
}
