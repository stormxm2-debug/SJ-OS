import { useState } from 'react'
import { CalendarPlus, CheckCircle2, Loader2, NotebookPen, X } from 'lucide-react'
import type { ScheduleWithCustomer } from '@renderer/services/commercial/supabaseScheduleAdapter'
import type { LeadStatus } from '@renderer/services/commercial/leadService'
import { MEETING_TYPES, MEETING_TYPE_LABEL, QUICK_PHRASES, REACTIONS, appendPhrase, nextMeetingType, recordNoteOf, toMeetingType, type MeetingType, type Reaction } from '@renderer/services/meeting/meetingRecord'
import { saveMeetingRecord } from '@renderer/services/meeting/meetingRecordService'

/**
 * 만남 기록 창 — 고객을 만난 뒤 '어떤 상담을 했는지' 적는 한 가지 창.
 * 달력(집중 모드) · DB 카드 · 일정 화면 어디서 열어도 같은 창이고, 같은 곳에 저장된다.
 * 저장하면: 일정이 '완료'가 되고, DB 상태가 바뀌고, 원하면 다음 약속까지 잡힌다.
 * 흰 창 + 진한 글자(대비 규칙) 준수.
 */
interface Props {
  /** 기록을 붙일 일정 — 없으면 '약속 없이 만난 기록'을 새로 만든다 */
  event?: ScheduleWithCustomer
  /** 새 기록일 때: DB(리드)·고객 정보 */
  leadId?: string
  customerId?: string
  customerName?: string
  /** 새 기록일 때 처음 골라 둘 종류 */
  defaultType?: MeetingType
  /** DB(리드)와 연결된 만남이면 상태를 같이 바꿀 수 있다 */
  onClose: () => void
  onSaved: (info: { warning?: string }) => void
}

const WD = ['일', '월', '화', '수', '목', '금', '토']
const pad = (n: number): string => String(n).padStart(2, '0')
const localInput = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
const whenLabel = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 만남 뒤 DB 상태 — 기본은 '상담중' */
const LEAD_STATUS_CHOICES: { key: LeadStatus | ''; label: string }[] = [
  { key: 'consulting', label: '상담중' },
  { key: 'contracted', label: '계약' },
  { key: 'rejected', label: '거절' },
  { key: '', label: '그대로 두기' }
]

export default function MeetingRecordSheet({ event, leadId, customerId, customerName, defaultType, onClose, onSaved }: Props): JSX.Element {
  const name = event?.customerName ?? customerName ?? ''
  const linkedLead = event?.leadId ?? leadId
  const editing = !!event && recordNoteOf(event) !== ''
  const [type, setType] = useState<MeetingType>(event ? toMeetingType(event.type) : (defaultType ?? 'meeting-1'))
  const [metAt, setMetAt] = useState(localInput(new Date()))
  const [note, setNote] = useState(event ? recordNoteOf(event) : '')
  const [reaction, setReaction] = useState<Reaction | null>(event?.reaction ?? null)
  const [nextAction, setNextAction] = useState(event?.nextAction ?? '')
  // 이미 쓴 기록을 고칠 때는 DB 상태·AI 요약을 다시 건드리지 않는 게 기본
  const [leadStatus, setLeadStatus] = useState<LeadStatus | ''>(linkedLead && !editing ? 'consulting' : '')
  const [bookNext, setBookNext] = useState(false)
  const tomorrow = new Date(Date.now() + 86400000)
  tomorrow.setHours(14, 0, 0, 0)
  const [nextAt, setNextAt] = useState(localInput(tomorrow))
  const [nextType, setNextType] = useState<MeetingType>(nextMeetingType(event?.type ?? defaultType ?? 'ap'))
  const [withAi, setWithAi] = useState(!editing)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const pickType = (t: MeetingType): void => {
    setType(t)
    setNextType(nextMeetingType(t))
  }

  const save = async (): Promise<void> => {
    if (!note.trim()) {
      setErr('어떤 상담을 했는지 적어 주세요.')
      return
    }
    if (bookNext && !nextAt) {
      setErr('다음 약속 날짜·시간을 골라 주세요.')
      return
    }
    setBusy(true)
    setErr('')
    const res = await saveMeetingRecord({
      event,
      leadId,
      customerId,
      customerName,
      metAt: event ? undefined : new Date(metAt).toISOString(),
      type,
      note,
      reaction,
      nextAction,
      leadStatus: linkedLead && leadStatus ? leadStatus : null,
      next: bookNext ? { type: nextType, startsAt: new Date(nextAt).toISOString() } : undefined,
      withAi
    })
    setBusy(false)
    if (!res.ok) {
      setErr(res.error ?? '저장하지 못했습니다.')
      return
    }
    onSaved({ warning: res.warning })
  }

  const chip = (on: boolean): string =>
    ['rounded-xl border px-3 py-2 text-[13.5px] font-bold transition', on ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#cbd5e1] bg-white text-[#0e1e3a]'].join(' ')
  const label = 'mt-3.5 mb-1.5 text-[13px] font-extrabold text-[#0e1e3a]'
  const input = 'w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[14px] text-[#0e1e3a] outline-none focus:border-[#c6982f]'

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div className="max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 text-[#0e1e3a] shadow-xl sm:rounded-2xl sm:p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-[17px] font-extrabold text-[#0e1e3a]">
              <NotebookPen className="h-5 w-5 text-[#b0821f]" /> {name || '고객'}님 만남 기록
            </h3>
            <p className="mt-0.5 text-[12px] text-[#64748b]">
              {event ? `${whenLabel(event.startsAt)} 일정${event.location ? ` · ${event.location}` : ''}` : '약속 없이 만난 경우 — 일정에 완료로 남습니다'}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="닫기" className="rounded-lg p-1 text-[#64748b]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className={label}>어떤 만남이었나요?</div>
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
          {MEETING_TYPES.map((t) => (
            <button key={t} type="button" className={chip(type === t)} onClick={() => pickType(t)}>
              {MEETING_TYPE_LABEL[t]}
            </button>
          ))}
        </div>

        {!event ? (
          <>
            <div className={label}>만난 날짜·시간</div>
            <input type="datetime-local" value={metAt} onChange={(e) => setMetAt(e.target.value)} className={input} />
          </>
        ) : null}

        <div className={label}>어떤 상담을 했나요?</div>
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {QUICK_PHRASES.map((p) => (
            <button key={p} type="button" onClick={() => setNote((n) => appendPhrase(n, p))} className="rounded-full border border-[#cbd5e1] bg-[#f1f5f9] px-2.5 py-1 text-[12.5px] font-semibold text-[#334155] hover:bg-[#e2e8f0]">
              + {p}
            </button>
          ))}
        </div>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          autoFocus
          placeholder="예) 기존 보험 증권 받아서 보장분석 설명. 암·뇌 진단비가 부족해서 보완 제안. 배우자와 상의 후 연락 주기로 함."
          className={`${input} h-28 leading-6`}
        />

        <div className={label}>고객 반응</div>
        <div className="grid grid-cols-3 gap-1.5">
          {REACTIONS.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setReaction(reaction === r.key ? null : r.key)}
              className="rounded-xl border px-3 py-2 text-[13.5px] font-bold"
              style={reaction === r.key ? { background: r.bg, color: r.fg, borderColor: r.fg } : { background: '#ffffff', color: '#0e1e3a', borderColor: '#cbd5e1' }}
            >
              {r.label}
            </button>
          ))}
        </div>

        <div className={label}>다음 할 일</div>
        <input value={nextAction} onChange={(e) => setNextAction(e.target.value)} placeholder="예) 설계안 3개 준비해서 금요일에 전화" className={input} />

        {linkedLead ? (
          <>
            <div className={label}>DB 상태</div>
            <div className="grid grid-cols-4 gap-1.5">
              {LEAD_STATUS_CHOICES.map((s) => (
                <button key={s.label} type="button" className={chip(leadStatus === s.key)} onClick={() => setLeadStatus(s.key)}>
                  {s.label}
                </button>
              ))}
            </div>
          </>
        ) : null}

        <div className="mt-3.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
          <label className="flex cursor-pointer items-center gap-2 text-[13.5px] font-extrabold text-[#0e1e3a]">
            <input type="checkbox" checked={bookNext} onChange={(e) => setBookNext(e.target.checked)} className="h-4 w-4 accent-[#0e1e3a]" />
            <CalendarPlus className="h-4 w-4 text-[#b0821f]" /> 다음 약속도 같이 잡기
          </label>
          {bookNext ? (
            <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
              <input type="datetime-local" value={nextAt} onChange={(e) => setNextAt(e.target.value)} className={input} />
              <select value={nextType} onChange={(e) => setNextType(e.target.value as MeetingType)} className={`${input} sm:w-[120px]`} aria-label="다음 만남 종류">
                {MEETING_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {MEETING_TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[#475569]">
          <input type="checkbox" checked={withAi} onChange={(e) => setWithAi(e.target.checked)} className="h-3.5 w-3.5 accent-[#0e1e3a]" />
          AI 비서 요약도 받기 (요약·할 일·다음 일정 제안)
        </label>

        {err ? <p className="mt-2 text-[12.5px] font-bold text-[#be123c]">{err}</p> : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="mt-3.5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0e1e3a] py-3 text-[15px] font-extrabold text-[#e6c877] disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
          {busy ? '저장하는 중…' : editing ? '만남 기록 고쳐서 저장' : '만남 기록 저장'}
        </button>
        <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">저장하면 이 일정이 '완료'로 바뀌고, 처음 약속 메모는 그대로 남습니다.</p>
      </div>
    </div>
  )
}
