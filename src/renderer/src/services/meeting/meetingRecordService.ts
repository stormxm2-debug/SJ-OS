import type { ScheduleAiBrief } from '@shared/commercial/models'
import { createScheduleEvent, requestMeetingBrief, updateScheduleEvent } from '@renderer/services/commercial/scheduleService'
import type { ScheduleWithCustomer } from '@renderer/services/commercial/supabaseScheduleAdapter'
import { updateLeadStatus, type LeadStatus } from '@renderer/services/commercial/leadService'
import { SCHEDULE_TYPE_LABEL } from '@renderer/services/commercial/scheduleValidation'
import type { MeetingType, Reaction } from './meetingRecord'

/**
 * 만남 기록 저장 — 일정에 기록을 붙이고(없으면 완료된 일정을 새로 만들고),
 * DB(리드) 상태를 바꾸고, 원하면 다음 약속까지 한 번에 잡는다.
 * 약속 메모(memo)는 건드리지 않는다. 내용·이름은 기록(로그)에 남기지 않는다.
 */
export interface SaveMeetingRecordArgs {
  /** 기록을 붙일 일정 (없으면 새로 만든다 — 약속 없이 만난 경우) */
  event?: ScheduleWithCustomer
  /** 새로 만들 때 필요한 정보 */
  leadId?: string
  customerId?: string
  customerName?: string
  /** 만난 시각 (새로 만들 때) */
  metAt?: string
  type: MeetingType
  note: string
  reaction?: Reaction | null
  nextAction?: string
  /** DB(리드) 상태를 이걸로 바꾼다 (없으면 그대로) */
  leadStatus?: LeadStatus | null
  /** 다음 약속을 같이 잡는다 */
  next?: { type: MeetingType; startsAt: string; location?: string }
  /** AI 요약 받기 */
  withAi?: boolean
}

export interface SaveMeetingRecordResult {
  ok: boolean
  error?: string
  event?: ScheduleWithCustomer
  nextEvent?: ScheduleWithCustomer
  /** 일부만 된 경우의 안내 (예: 기록은 저장됐지만 다음 약속 등록 실패) */
  warning?: string
}

const titleOf = (type: MeetingType, name?: string): string => `${SCHEDULE_TYPE_LABEL[type]}${name?.trim() ? ` · ${name.trim()}` : ''}`

export async function saveMeetingRecord(a: SaveMeetingRecordArgs): Promise<SaveMeetingRecordResult> {
  const note = a.note.trim()
  if (!note) return { ok: false, error: '어떤 상담을 했는지 적어 주세요.' }
  const name = a.event?.customerName ?? a.customerName
  const leadId = a.event?.leadId ?? a.leadId
  const customerId = a.event?.customerId ?? a.customerId

  let aiBrief: ScheduleAiBrief | undefined
  if (a.withAi) aiBrief = await requestMeetingBrief({ memo: note, typeLabel: SCHEDULE_TYPE_LABEL[a.type], customerName: name })

  const record = { resultNote: note, nextAction: a.nextAction ?? '', reaction: a.reaction ?? null, ...(aiBrief ? { aiBrief } : {}) }
  let saved
  if (a.event) {
    const starts = Date.parse(a.event.startsAt)
    saved = await updateScheduleEvent(a.event.id, {
      ...record,
      status: 'done',
      type: a.type,
      ...(a.type !== a.event.type ? { title: titleOf(a.type, name) } : {}),
      // 끝난 시각이 없던 일정은 시작 1시간 뒤로 (며칠 뒤에 기록해도 달력이 늘어지지 않게)
      ...(a.event.endsAt ? {} : { endsAt: new Date((Number.isFinite(starts) ? starts : Date.now()) + 3600000).toISOString() })
    })
  } else {
    const starts = a.metAt ? new Date(a.metAt) : new Date()
    saved = await createScheduleEvent({
      ...record,
      title: titleOf(a.type, name),
      type: a.type,
      status: 'done',
      customerId,
      manualCustomerName: customerId ? undefined : name,
      leadId,
      startsAt: starts.toISOString(),
      endsAt: new Date(starts.getTime() + 3600000).toISOString()
    })
  }
  if (!saved.ok) return { ok: false, error: saved.error ?? '만남 기록을 저장하지 못했습니다.' }

  const warnings: string[] = []
  if (leadId && a.leadStatus) {
    const r = await updateLeadStatus(leadId, a.leadStatus).catch(() => ({ ok: false }))
    if (!r.ok) warnings.push('DB 상태는 바꾸지 못했어요.')
  }
  let nextEvent: ScheduleWithCustomer | undefined
  if (a.next) {
    const s = new Date(a.next.startsAt)
    const res = await createScheduleEvent({
      title: titleOf(a.next.type, name),
      type: a.next.type,
      status: 'planned',
      customerId,
      manualCustomerName: customerId ? undefined : name,
      leadId,
      startsAt: s.toISOString(),
      endsAt: new Date(s.getTime() + 3600000).toISOString(),
      location: a.next.location ?? a.event?.location,
      memo: [`${SCHEDULE_TYPE_LABEL[a.type]} 때 잡은 약속`, a.nextAction?.trim() ? `할 일: ${a.nextAction.trim()}` : ''].filter(Boolean).join('\n')
    })
    if (res.ok) nextEvent = res.event
    else warnings.push('다음 약속은 등록하지 못했어요. 일정에서 다시 잡아 주세요.')
  }
  return { ok: true, event: saved.event, nextEvent, warning: warnings.join(' ') || undefined }
}
