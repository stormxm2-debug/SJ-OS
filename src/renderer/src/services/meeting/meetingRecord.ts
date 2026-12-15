import type { ScheduleEvent } from '@shared/commercial/models'

/**
 * 만남 기록 — 고객을 만난 뒤 '어떤 상담을 했는지'를 일정(schedule_events)에 남긴다.
 * 여기는 순수 계산만: 기록 여부 판단 · 이번 달 요약 · DB(리드)별 만남 목록 · 다음 단계.
 * 기록은 일정 하나에 붙으므로 영업활동 집계(AP·1차·2차 건수)에 그대로 잡힌다.
 */

export type MeetingType = 'ap' | 'meeting-1' | 'meeting-2' | 'meeting-3' | 'closing' | 'delivery'
export const MEETING_TYPES: MeetingType[] = ['ap', 'meeting-1', 'meeting-2', 'meeting-3', 'closing', 'delivery']
export const MEETING_TYPE_LABEL: Record<MeetingType, string> = {
  ap: 'AP',
  'meeting-1': '1차',
  'meeting-2': '2차',
  'meeting-3': '3차',
  closing: '클로징',
  delivery: '증전'
}

export type Reaction = 'high' | 'mid' | 'low'
export const REACTIONS: { key: Reaction; label: string; fg: string; bg: string }[] = [
  { key: 'high', label: '관심 높음', fg: '#065f46', bg: '#d1fae5' },
  { key: 'mid', label: '보통', fg: '#92400e', bg: '#fef3c7' },
  { key: 'low', label: '낮음', fg: '#be123c', bg: '#ffe4e6' }
]

/** 자주 쓰는 상담 내용 — 누르면 기록에 한 줄씩 붙는다. */
export const QUICK_PHRASES = ['보장분석 설명', '증권 수령', '가입 제안', '설계안 전달', '청약 진행', '가족과 상의', '보류', '거절']

/** 만남으로 세지 않는 일정 */
const NOT_MEETING = new Set<string>(['personal', 'internal'])

type Ev = Pick<ScheduleEvent, 'id' | 'type' | 'status' | 'startsAt' | 'memo' | 'resultNote' | 'leadId'>

/** 약속 잡을 때 자동으로 넣는 메모인지 (예전 일정은 이 메모가 기록 칸을 겸했다) */
const isBookingMemo = (memo?: string): boolean => (memo ?? '').trimStart().startsWith('DB 상담 약속')

/**
 * 이 일정에 남긴 만남 기록. 새 기록(resultNote)이 우선이고,
 * 예전 방식(완료하면서 memo 에 적은 것)도 기록으로 본다 — 약속 메모는 제외.
 */
export function recordNoteOf(ev: Pick<ScheduleEvent, 'status' | 'memo' | 'resultNote'>): string {
  const note = (ev.resultNote ?? '').trim()
  if (note) return note
  if (ev.status === 'done' && !isBookingMemo(ev.memo)) return (ev.memo ?? '').trim()
  return ''
}

export const isMeeting = (ev: Pick<ScheduleEvent, 'type'>): boolean => !NOT_MEETING.has(ev.type)

/** 만났는데(시간이 지났는데) 기록을 안 쓴 만남 — 취소·개인일정 제외 */
export function needsRecord(ev: Ev, now: number = Date.now()): boolean {
  if (!isMeeting(ev) || ev.status === 'cancelled') return false
  if (recordNoteOf(ev)) return false
  const t = Date.parse(ev.startsAt)
  return Number.isFinite(t) && t <= now
}

/** 기록 안 쓴 만남 — 최근 것부터, 기본 최근 60일 */
export function unrecorded<T extends Ev>(events: T[], now: number = Date.now(), days = 60): T[] {
  const from = now - days * 86400000
  return events.filter((e) => needsRecord(e, now) && Date.parse(e.startsAt) >= from).sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))
}

export interface MonthSummary {
  /** 종류별 건수 (취소 제외, 그 달에 잡힌 만남) */
  byType: { type: MeetingType; label: string; count: number }[]
  total: number
  /** 그 달 만남 중 기록을 쓴 건수 */
  recorded: number
}

/** 이번 달 요약 — month 는 'YYYY-MM' (현지 시간 기준) */
export function monthSummary(events: Ev[], month: string): MonthSummary {
  const inMonth = events.filter((e) => {
    if (!isMeeting(e) || e.status === 'cancelled') return false
    const d = new Date(e.startsAt)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === month
  })
  const byType = MEETING_TYPES.map((type) => ({ type, label: MEETING_TYPE_LABEL[type], count: inMonth.filter((e) => e.type === type).length }))
  return { byType, total: inMonth.length, recorded: inMonth.filter((e) => recordNoteOf(e) !== '').length }
}

/** DB(리드) 한 명의 만남 목록 — 최근 것부터 */
export function leadTimeline<T extends Ev>(events: T[], leadId: string): T[] {
  return events.filter((e) => e.leadId === leadId && e.status !== 'cancelled' && isMeeting(e)).sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))
}

/** 고객 한 명의 만남 목록(DB에서 고객으로 넘어온 뒤에도 이어서 본다) — 최근 것부터 */
export function customerTimeline<T extends Ev & { customerId?: string }>(events: T[], customerId: string): T[] {
  return events.filter((e) => e.customerId === customerId && e.status !== 'cancelled' && isMeeting(e)).sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))
}

/** DB(리드)별 가장 최근에 쓴 만남 기록 — 관리자 DB 시트의 '최근 만남 기록' 칸 */
export function latestRecordByLead<T extends Ev>(events: T[]): Map<string, T> {
  const out = new Map<string, T>()
  for (const e of events) {
    if (!e.leadId || e.status === 'cancelled' || !isMeeting(e) || !recordNoteOf(e)) continue
    const cur = out.get(e.leadId)
    if (!cur || Date.parse(e.startsAt) > Date.parse(cur.startsAt)) out.set(e.leadId, e)
  }
  return out
}

/** 다음 단계 — AP → 1차 → 2차 → 3차 → 클로징 → 증전 */
export function nextMeetingType(type: string): MeetingType {
  const i = MEETING_TYPES.indexOf(type as MeetingType)
  if (i < 0) return 'meeting-1'
  return MEETING_TYPES[Math.min(i + 1, MEETING_TYPES.length - 1)]
}

/** 기록 창에서 고를 종류 — 예전 유형(만남·소개만남 등)은 1차로 본다 */
export function toMeetingType(type: string): MeetingType {
  return (MEETING_TYPES as string[]).includes(type) ? (type as MeetingType) : 'meeting-1'
}

/** 빠른 문구를 기록 끝에 한 줄로 붙인다 (이미 있으면 그대로) */
export function appendPhrase(note: string, phrase: string): string {
  const lines = note.split('\n').map((l) => l.trim())
  if (lines.includes(phrase)) return note
  return note.trim() ? `${note.replace(/\s+$/, '')}\n${phrase}` : phrase
}
