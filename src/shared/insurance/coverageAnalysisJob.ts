/**
 * KB 보장분석 자동 받기 — 앱과 PC 워커가 함께 쓰는 약속과 화면 문구(순수 계산).
 *
 * 앱: 보장분석표에서 단추를 누르면 작업표(coverage_analysis_jobs)에 1건을 만든다.
 * 워커: 그 작업을 집어 KB 에서 PDF 를 받고, 읽은 담보를 보장분석표의 '저장된 분석'에 넣는다.
 */

/** PC 워커가 이 기능을 할 수 있다는 표시 — 워커가 상태 표시(app_settings)의 feat 에 적고, 앱이 보고 단추를 보여 준다. */
export const COVERAGE_ANALYSIS_FEATURE = 'coverage-analysis'

/** 지금은 KB손해보험만 — 보험사 정규화 키 */
export const COVERAGE_ANALYSIS_INSURER_KEY = 'kb손해'

export interface CoverageJobSummary {
  id: string
  status: 'requested' | 'running' | 'done' | 'failed'
  note: string | null
  analysisId: string | null
  finishedAt: string | null
}

export interface CoverageJobView {
  tone: 'none' | 'wait' | 'done' | 'failed'
  title: string
  detail: string
  /** 새로 받기 단추 문구 — 없으면 단추를 숨긴다(이미 진행 중) */
  action: string | null
}

const WORKER_OFF = 'PC 워커가 꺼져 있습니다. 워커를 켜면 이어서 받습니다.'

/** 작업 상태 → 화면 문구. 워커가 할 줄 모르고 받은 적도 없으면 null(아무것도 보여 주지 않는다). */
export function coverageJobView(job: CoverageJobSummary | null, worker: { supported: boolean; online: boolean }): CoverageJobView | null {
  if (!job) {
    if (!worker.supported) return null
    return {
      tone: 'none',
      title: 'KB 보장분석 자동 받기',
      detail: worker.online ? 'PC 워커가 KB에서 보장분석표를 받아 기존 보험으로 넣어 줍니다.' : WORKER_OFF,
      action: 'KB에서 자동으로 받기'
    }
  }
  if (job.status === 'requested') {
    return { tone: 'wait', title: 'KB 보장분석 대기 중', detail: !worker.online ? WORKER_OFF : job.note || '곧 PC 워커가 받기 시작합니다.', action: null }
  }
  if (job.status === 'running') {
    return {
      tone: 'wait',
      title: 'KB 보장분석 받는 중',
      detail: worker.online ? '다른 일을 하셔도 됩니다. 끝나면 여기에 표시됩니다.' : WORKER_OFF,
      action: null
    }
  }
  const again = worker.supported ? '다시 받기' : null
  if (job.status === 'done') {
    return { tone: 'done', title: 'KB 보장분석을 받았습니다', detail: '고객과 증권이 맞는지 확인해 주세요.', action: again }
  }
  return { tone: 'failed', title: 'KB 보장분석을 받지 못했습니다', detail: job.note || '이유를 확인하지 못했습니다. 다시 받아 주세요.', action: again }
}
