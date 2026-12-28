/**
 * 회사 상황판 계산 — 어떤 시각에 어떤 일이 어느 칸에 있었는지.
 * 화면·서버와 무관한 순수 함수만 둔다(시험: test/companyBoardModel.test.mjs).
 */

export type JobStage = 'intake' | 'asking' | 'planning' | 'approval' | 'working' | 'done' | 'stopped' | 'failed'
export type AiColumn = 'intake' | 'asking' | 'planning' | 'approval' | 'working' | 'done'
export type StaffColumn = 'db' | 'call' | 'register' | 'meet' | 'closing' | 'contract'

export const AI_COLUMNS: { key: AiColumn; label: string; hint: string; mine?: boolean }[] = [
  { key: 'intake', label: '명령', hint: '명령을 읽는 중' },
  { key: 'asking', label: '역질문', hint: '대표님 답을 기다림', mine: true },
  { key: 'planning', label: '계획서', hint: '계획서를 쓰는 중' },
  { key: 'approval', label: '결재', hint: '대표님 결재를 기다림', mine: true },
  { key: 'working', label: '진행', hint: '팀이 일하는 중' },
  { key: 'done', label: '완료', hint: '끝난 일' }
]
export const STAFF_COLUMNS: { key: StaffColumn; label: string }[] = [
  { key: 'db', label: 'DB 배정' },
  { key: 'call', label: '통화' },
  { key: 'register', label: '고객등록' },
  { key: 'meet', label: '만남·상담' },
  { key: 'closing', label: '클로징' },
  { key: 'contract', label: '계약' }
]
export const STAGE_LABEL: Record<JobStage, string> = { intake: '명령', asking: '역질문', planning: '계획서', approval: '결재', working: '진행', done: '완료', stopped: '멈춤', failed: '실패' }

export interface JobSummary {
  id: string
  source: 'ceo' | 'morning' | 'evening'
  title: string
  command: string
  kind: 'make' | 'answer' | 'report'
  stage: JobStage
  track: 'team' | 'dev' | null
  currentAgent: string | null
  currentNote: string | null
  error: string | null
  createdAt: string
  finishedAt: string | null
}
export interface JobEvent {
  jobId: string
  at: string
  kind: 'stage' | 'work' | 'ai'
  stage: JobStage
  agent: string | null
  note: string | null
}
export interface StaffItem {
  at: string
  stage: StaffColumn
  kind: string
  staff: string
  label: string
  amount: number | null
  refId: string
}
export interface StuckItem {
  since: string
  stage: StaffColumn
  kind: string
  staff: string
  label: string
  refId: string
}

const ms = (iso: string): number => new Date(iso).getTime()
const DAY = 86_400_000
const KST = 9 * 3_600_000

/** 한국 시간 하루의 시작·끝(ms). offset: 오늘 0, 어제 -1 */
export function kstDay(nowMs: number, offset = 0): { from: number; to: number } {
  const from = (Math.floor((nowMs + KST) / DAY) + offset) * DAY - KST
  return { from, to: from + DAY }
}
/** 'YYYY-MM-DD' (한국 날짜) → 그날의 시작·끝 */
export function kstDate(date: string): { from: number; to: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const t = Date.parse(`${date}T00:00:00+09:00`)
  return Number.isNaN(t) ? null : { from: t, to: t + DAY }
}
export const kstDateText = (at: number): string => new Date(at + KST).toISOString().slice(0, 10)
export const kstTimeText = (at: number): string => new Date(at + KST).toISOString().slice(11, 16)

export interface PlacedJob {
  job: JobSummary
  column: AiColumn
  stage: JobStage
  since: number
}

/**
 * 그 시각에 일이 있던 칸. 실패·멈춤은 '멈추기 직전 칸'에 그대로 둔다(어디서 막혔는지 보이게).
 * 아직 없던 일이면 null.
 */
export function placeJob(job: JobSummary, events: JobEvent[], at: number): PlacedJob | null {
  if (ms(job.createdAt) > at) return null
  let column: AiColumn = 'intake'
  let stage: JobStage = 'intake'
  let since = ms(job.createdAt)
  for (const e of events) {
    if (e.kind !== 'stage') continue
    const t = ms(e.at)
    if (t > at) break
    stage = e.stage
    since = t
    if (e.stage !== 'failed' && e.stage !== 'stopped') column = e.stage
  }
  return { job, column, stage, since }
}

export function eventsByJob(events: JobEvent[]): Map<string, JobEvent[]> {
  const map = new Map<string, JobEvent[]>()
  for (const e of [...events].sort((a, b) => ms(a.at) - ms(b.at))) {
    const list = map.get(e.jobId)
    if (list) list.push(e)
    else map.set(e.jobId, [e])
  }
  return map
}

/** 그 시각의 AI 줄. 칸마다 최근에 움직인 일이 위로 온다. 대표가 멈춘 일은 보이지 않는다. */
export function aiBoardAt(jobs: JobSummary[], byJob: Map<string, JobEvent[]>, at: number): Record<AiColumn, PlacedJob[]> {
  const out: Record<AiColumn, PlacedJob[]> = { intake: [], asking: [], planning: [], approval: [], working: [], done: [] }
  for (const job of jobs) {
    const p = placeJob(job, byJob.get(job.id) ?? [], at)
    if (p && p.stage !== 'stopped') out[p.column].push(p)
  }
  for (const k of Object.keys(out) as AiColumn[]) out[k].sort((a, b) => b.since - a.since)
  return out
}

export interface StaffCell {
  passed: StaffItem[]
  /** 아직 시각이 안 된 약속(만남·클로징·증권 전달) */
  upcoming: StaffItem[]
  amount: number
}

/** 그 시각까지의 직원 줄. 지난 일은 최근 것이 위, 남은 약속은 가까운 것이 위. */
export function staffBoardAt(items: StaffItem[], at: number): Record<StaffColumn, StaffCell> {
  const out = Object.fromEntries(STAFF_COLUMNS.map((c) => [c.key, { passed: [], upcoming: [], amount: 0 }])) as unknown as Record<StaffColumn, StaffCell>
  for (const it of items) {
    const cell = out[it.stage]
    if (!cell) continue
    if (ms(it.at) <= at) {
      cell.passed.push(it)
      cell.amount += it.amount ?? 0
    } else cell.upcoming.push(it)
  }
  for (const c of STAFF_COLUMNS) {
    out[c.key].passed.sort((a, b) => ms(b.at) - ms(a.at))
    out[c.key].upcoming.sort((a, b) => ms(a.at) - ms(b.at))
  }
  return out
}

/** 되돌려 보기 막대의 눈금 — 30분마다 움직임이 몇 번 있었는지. */
export function activityBins(events: JobEvent[], staff: StaffItem[], from: number, to: number, bins = 48): number[] {
  const out = new Array<number>(bins).fill(0)
  const add = (iso: string): void => {
    const i = Math.floor(((ms(iso) - from) / (to - from)) * bins)
    if (i >= 0 && i < bins) out[i]++
  }
  for (const e of events) if (e.kind === 'stage') add(e.at)
  for (const s of staff) add(s.at)
  return out
}

/** 재생할 구간 — 움직임이 있던 시각만(앞뒤 5분 여유). 없으면 null. */
export function playWindow(events: JobEvent[], staff: StaffItem[], from: number, end: number): { start: number; stop: number } | null {
  const times = [...events.filter((e) => e.kind === 'stage').map((e) => ms(e.at)), ...staff.map((s) => ms(s.at))].filter((t) => t >= from && t <= end)
  if (!times.length) return null
  return { start: Math.max(from, Math.min(...times) - 300_000), stop: Math.min(end, Math.max(...times) + 300_000) }
}

/** 얼마나 지났는지 — '방금', '12분', '3시간', '2일' */
export function agoText(from: number, now: number): string {
  const m = Math.floor((now - from) / 60_000)
  if (m < 1) return '방금'
  if (m < 60) return `${m}분`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}시간` : `${Math.floor(h / 24)}일`
}

const KIND_LABEL: Record<string, string> = {
  assigned: '배정', recall: '재전화', absent: '부재', no_interest: '노관심', consult: '1차상담', call: '통화함',
  requested: '등록 요청', done: '등록 완료', rejected: '등록 반려',
  ap: 'AP', 'meeting-1': '1차만남', 'meeting-2': '2차만남', 'meeting-3': '3차만남', 'intro-meeting': '소개만남', meeting: '만남', consultation: '상담', 'follow-up': '후속 상담',
  closing: '클로징', contract: '계약 일정', delivery: '증권 전달', sale: '매출 입력',
  unassigned: '배정 안 됨', 'no-call': '전화 안 함', pending: '처리 안 됨'
}
export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind

export const won = (n: number): string => `${Math.round(n).toLocaleString('ko-KR')}원`
