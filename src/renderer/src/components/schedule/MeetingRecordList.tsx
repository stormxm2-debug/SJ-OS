import { NotebookPen, Plus } from 'lucide-react'
import type { ScheduleWithCustomer } from '@renderer/services/commercial/supabaseScheduleAdapter'
import { SCHEDULE_TYPE_LABEL } from '@renderer/services/commercial/scheduleValidation'
import { REACTIONS, needsRecord, recordNoteOf } from '@renderer/services/meeting/meetingRecord'

/**
 * 만남 기록 목록 — 한 고객(DB)과의 만남을 최근 것부터 보여 준다.
 * 줄을 누르면 그 만남의 기록 창이 열리고, [만남 기록 추가]로 약속 없이 만난 것도 남긴다.
 */
const WD = ['일', '월', '화', '수', '목', '금', '토']
const dayLabel = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`
}

export function ReactionChip({ reaction }: { reaction?: 'high' | 'mid' | 'low' }): JSX.Element | null {
  const r = REACTIONS.find((x) => x.key === reaction)
  if (!r) return null
  return (
    <span className="shrink-0 rounded-full px-2 py-0.5 text-[13px] font-bold" style={{ background: r.bg, color: r.fg }}>
      {r.label}
    </span>
  )
}

/** 기록 한 건의 내용(기록·다음 할 일) — 달력 상세·일정 카드에서도 같이 쓴다 */
export function MeetingRecordBody({ event }: { event: Pick<ScheduleWithCustomer, 'status' | 'memo' | 'resultNote' | 'nextAction' | 'reaction'> }): JSX.Element | null {
  const note = recordNoteOf(event)
  if (!note && !event.nextAction) return null
  return (
    <div className="rounded-xl bg-[#ecfdf5] px-3 py-2.5 text-[#0e1e3a]">
      <div className="mb-0.5 flex items-center gap-1.5 text-[13px] font-bold text-[#065f46]">
        <NotebookPen className="h-3.5 w-3.5" /> 만남 기록 <ReactionChip reaction={event.reaction} />
      </div>
      {note ? <p className="whitespace-pre-wrap text-[15px] leading-6 text-[#0e1e3a]">{note}</p> : null}
      {event.nextAction ? (
        <p className="mt-1 text-[13px] font-bold leading-5 text-[#92400e]">
          다음 할 일: <span className="font-semibold">{event.nextAction}</span>
        </p>
      ) : null}
    </div>
  )
}

export default function MeetingRecordList({
  events,
  onOpen,
  onAdd,
  plain = false
}: {
  events: ScheduleWithCustomer[]
  onOpen: (ev: ScheduleWithCustomer) => void
  onAdd?: () => void
  /** 이미 카드 안에 있을 때 — 바깥 상자(테두리·안쪽 여백)를 그리지 않는다 */
  plain?: boolean
}): JSX.Element {
  const now = Date.now()
  return (
    <div className={['bg-white text-[#0e1e3a]', plain ? '' : 'rounded-xl border border-[#e2e8f0] p-3'].join(' ')}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#475569]">
          <NotebookPen className="h-4 w-4 text-[#64748b]" /> 만남 기록 <span className="text-[13px] font-medium text-[#64748b]">{events.length}건</span>
        </div>
        {onAdd ? (
          <button type="button" onClick={onAdd} className="inline-flex items-center h-9 gap-1 whitespace-nowrap rounded-lg bg-[#e8f3ff] px-3 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]">
            <Plus className="h-3.5 w-3.5" /> 만남 기록 추가
          </button>
        ) : null}
      </div>
      {events.length === 0 ? (
        <p className="break-keep text-[13px] leading-5 text-[#475569]">아직 만남 기록이 없습니다. 고객을 만난 뒤 여기에 어떤 상담을 했는지 남겨 주세요.</p>
      ) : (
        <ul className="space-y-1.5">
          {events.map((e) => {
            const note = recordNoteOf(e)
            const missing = needsRecord(e, now)
            const future = Date.parse(e.startsAt) > now
            return (
              <li key={e.id}>
                <button type="button" onClick={() => onOpen(e)} className="w-full rounded-xl bg-[#f5f8fd] px-3 py-2.5 text-left transition hover:bg-[#e8f3ff]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-md bg-[#e8f3ff] px-2 py-0.5 text-[13px] font-bold text-[#1b64da]">{SCHEDULE_TYPE_LABEL[e.type] ?? e.type}</span>
                    <span className="text-[15px] font-bold text-[#0e1e3a]">{dayLabel(e.startsAt)}</span>
                    <ReactionChip reaction={e.reaction} />
                    {missing ? <span className="rounded-full bg-[#ffe4e6] px-2 py-0.5 text-[13px] font-bold text-[#be123c]">기록 안 씀 · 눌러서 쓰기</span> : null}
                    {future ? <span className="rounded-full bg-white px-2 py-0.5 text-[13px] font-bold text-[#475569]">예정</span> : null}
                  </div>
                  {note ? <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[15px] leading-6 text-[#334155]">{note}</p> : null}
                  {e.nextAction ? <p className="mt-1 text-[13px] font-bold text-[#92400e]">다음 할 일: {e.nextAction}</p> : null}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
