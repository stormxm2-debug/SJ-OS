import { COVERAGE_ANALYSIS_INSURER_KEY, type CoverageJobSummary } from '@shared/insurance/coverageAnalysisJob'
import { getSupabaseClient, initSupabaseClient } from './supabaseClient'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * KB 보장분석 자동 받기 작업표(coverage_analysis_jobs) — 내 고객의 최근 작업 읽기와 새 작업 만들기.
 * 실제로 KB 에서 받는 일은 이 계정의 PC 워커(workers/kb-automation)가 한다.
 */

const TABLE = 'coverage_analysis_jobs'

async function sbClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

/** 이 고객의 가장 최근 작업. 없으면 job:null, 읽지 못하면 ok:false. */
export async function fetchLatestCoverageJob(customerId: string): Promise<{ ok: boolean; job: CoverageJobSummary | null }> {
  try {
    const client = await sbClient()
    if (!client) return { ok: false, job: null }
    const { data, error } = await client
      .from(TABLE)
      .select('id, status, note, analysis_id, finished_at')
      .eq('customer_id', customerId)
      .eq('insurer_key', COVERAGE_ANALYSIS_INSURER_KEY)
      .order('requested_at', { ascending: false })
      .limit(1)
    if (error) return { ok: false, job: null }
    const r = Array.isArray(data) ? data[0] : null
    return {
      ok: true,
      job: r
        ? { id: String(r.id), status: r.status, note: r.note ?? null, analysisId: r.analysis_id ?? null, finishedAt: r.finished_at ?? null }
        : null
    }
  } catch {
    return { ok: false, job: null }
  }
}

/** 새로 받기를 맡긴다. 이미 대기·진행 중이면 그 작업이 이어지므로 성공으로 본다. */
export async function requestCoverageJob(customerId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = await sbClient()
    if (!client) return { ok: false, error: '로그인한 뒤 사용할 수 있습니다.' }
    const { error } = await client.from(TABLE).insert({ customer_id: customerId, insurer_key: COVERAGE_ANALYSIS_INSURER_KEY })
    if (!error || error.code === '23505') return { ok: true }
    if (error.code === '42501') return { ok: false, error: '내 담당 고객만 받을 수 있습니다.' }
    return { ok: false, error: '요청을 저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요.' }
  } catch {
    return { ok: false, error: '서버에 연결하지 못했습니다. 인터넷을 확인해 주세요.' }
  }
}
