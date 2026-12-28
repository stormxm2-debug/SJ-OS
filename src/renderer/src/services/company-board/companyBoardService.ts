/**
 * 회사 상황판 — 읽기는 표에서 바로(RLS: 대표·관리자), 바꾸는 일은 모두 ai-room 엣지 함수가 한다.
 * AI 일은 서버가 뒤에서 이어서 하므로 화면을 닫아도 계속된다.
 */
import { postAiRoom } from '@renderer/services/ai-room/aiRoomService'
import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import type { JobEvent, JobSummary, StaffItem, StuckItem } from './boardModel'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 바뀌면 화면을 다시 읽을 표 (모듈 상수 — useRealtimeSync 가 고정 배열을 요구한다) */
export const BOARD_RT_TABLES = ['company_jobs', 'company_settings', 'leads', 'customer_registrations', 'schedule_events', 'performance_entries']

export interface Question { q: string; why?: string; options: string[]; recommend: number }
export interface JobStep { agent: string; instruction: string; output?: string; provider?: string; at?: string }
export interface JobDetail {
  id: string
  command: string
  questions: Question[]
  qa: { kind: 'ask' | 'revise'; q: string; a: string; recommended?: boolean }[]
  askRound: number
  plan: string | null
  planVersion: number
  steps: JobStep[]
  result: string | null
  devRequestId: string | null
  costUsd: number
  costEstimated: boolean
}
export interface BoardSettings { autoEnabled: boolean; morningAt: string; eveningAt: string; dailyLimitUsd: number }
export interface BoardData {
  jobs: JobSummary[]
  events: JobEvent[]
  staff: StaffItem[]
  stuck: StuckItem[]
  settings: BoardSettings
  spentTodayUsd: number
}
export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

async function client(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}
const OFFLINE = '서버 연결 후 사용할 수 있습니다. 로그인 상태를 확인해 주세요.'
const FAILED = '상황판을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.'

const JOB_COLUMNS = 'id, source, title, command, kind, stage, track, current_agent, current_note, error, created_at, finished_at'

export async function loadBoard(from: number, to: number): Promise<Result<BoardData>> {
  const c = await client()
  if (!c) return { ok: false, error: OFFLINE }
  const f = new Date(from).toISOString()
  const t = new Date(to).toISOString()
  try {
    const [jobs, staff, stuck, conf, spent] = await Promise.all([
      c.from('company_jobs').select(JOB_COLUMNS).lt('created_at', t).or(`finished_at.is.null,finished_at.gte.${f}`).order('created_at', { ascending: false }).limit(120),
      c.rpc('company_staff_flow', { p_from: f, p_to: t }),
      c.rpc('company_staff_stuck'),
      c.from('company_settings').select('auto_enabled, morning_at, evening_at, daily_limit_usd').eq('id', 1).maybeSingle(),
      c.rpc('company_ai_spend_today')
    ])
    if (jobs.error || staff.error || stuck.error || conf.error || spent.error) return { ok: false, error: FAILED }
    const ids = (jobs.data as any[]).map((r) => r.id)
    const events = ids.length
      ? await c.from('company_job_events').select('job_id, at, kind, stage, agent, note').in('job_id', ids).neq('kind', 'ai').order('at', { ascending: false }).limit(1000)
      : { data: [], error: null }
    if (events.error) return { ok: false, error: FAILED }
    return {
      ok: true,
      data: {
        jobs: (jobs.data as any[]).map((r) => ({
          id: r.id, source: r.source, title: r.title || '', command: r.command, kind: r.kind, stage: r.stage, track: r.track,
          currentAgent: r.current_agent, currentNote: r.current_note, error: r.error, createdAt: r.created_at, finishedAt: r.finished_at
        })),
        events: (events.data as any[]).map((r) => ({ jobId: r.job_id, at: r.at, kind: r.kind, stage: r.stage, agent: r.agent, note: r.note })),
        staff: ((staff.data as any[]) ?? []).map((r) => ({ at: r.at, stage: r.stage, kind: r.kind, staff: r.staff || '', label: r.label || '', amount: r.amount == null ? null : Number(r.amount), refId: r.ref_id })),
        stuck: ((stuck.data as any[]) ?? []).map((r) => ({ since: r.since, stage: r.stage, kind: r.kind, staff: r.staff || '', label: r.label || '', refId: r.ref_id })),
        settings: {
          autoEnabled: conf.data?.auto_enabled !== false,
          morningAt: String(conf.data?.morning_at ?? '08:30').slice(0, 5),
          eveningAt: String(conf.data?.evening_at ?? '19:00').slice(0, 5),
          dailyLimitUsd: Number(conf.data?.daily_limit_usd ?? 3)
        },
        spentTodayUsd: Number(spent.data ?? 0)
      }
    }
  } catch {
    return { ok: false, error: FAILED }
  }
}

export async function loadJob(id: string): Promise<Result<JobDetail>> {
  const c = await client()
  if (!c) return { ok: false, error: OFFLINE }
  const [job, costs] = await Promise.all([
    c.from('company_jobs').select('id, command, questions, qa, ask_round, plan, plan_version, steps, result, dev_request_id').eq('id', id).maybeSingle(),
    c.from('company_job_events').select('cost_usd, estimated').eq('job_id', id).gt('cost_usd', 0)
  ])
  if (job.error || !job.data) return { ok: false, error: '이 일의 자세한 내용을 불러오지 못했습니다.' }
  const r = job.data
  const paid = (costs.data as any[]) ?? []
  return {
    ok: true,
    data: {
      id: r.id, command: r.command, questions: r.questions ?? [], qa: r.qa ?? [], askRound: r.ask_round, plan: r.plan, planVersion: r.plan_version,
      steps: r.steps ?? [], result: r.result, devRequestId: r.dev_request_id,
      costUsd: paid.reduce((a, x) => a + Number(x.cost_usd ?? 0), 0), costEstimated: paid.some((x) => x.estimated)
    }
  }
}

async function act(body: Record<string, unknown>): Promise<Result<{ id?: string }>> {
  const r = await postAiRoom(body)
  return r.ok ? { ok: true, data: { id: typeof r.data.id === 'string' ? r.data.id : undefined } } : r
}
export const createJob = (command: string): ReturnType<typeof act> => act({ mode: 'job-create', command })
export const answerJob = (id: string, answers: string[], note: string): ReturnType<typeof act> => act({ mode: 'job-answer', id, answers, note })
export const answerAsRecommended = (id: string): ReturnType<typeof act> => act({ mode: 'job-answer', id, useRecommended: true })
export const decideJob = (id: string, planVersion: number, decision: 'approve' | 'revise' | 'reject', note = ''): ReturnType<typeof act> => act({ mode: 'job-decide', id, planVersion, decision, note })
export const stopJob = (id: string): ReturnType<typeof act> => act({ mode: 'job-stop', id })
export const retryJob = (id: string): ReturnType<typeof act> => act({ mode: 'job-retry', id })
export const saveSettings = (patch: Partial<BoardSettings>): ReturnType<typeof act> => act({ mode: 'job-settings', ...patch })
