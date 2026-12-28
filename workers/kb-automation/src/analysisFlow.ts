import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { normalizeInsurerName } from '../../../src/shared/insurance/insurerName'
import { KB_FIELD_KEYS } from './customerValues'
import { hasSelector, type KbDownloadConsentPdfStep, type KbScreenStep, type RegistrationFlow } from './kbFlow'

/**
 * `flows/kb-analysis.flow.json` — KB 보장분석 화면 순서.
 *
 * 로그인·인증번호는 고객등록 흐름(kb-flow.json)을 그대로 쓰고, 여기에는 로그인 뒤의 순서만 적는다.
 * 추측 셀렉터 금지 — `record-screen.bat` 으로 실제 화면을 한 번 기록한 것만 적는다.
 * 고객 이름·주민번호·로그인 값은 적지 않는다(이 파일은 저장소에 올라간다).
 */

type AnalysisPdfStep = Pick<
  KbDownloadConsentPdfStep,
  'click' | 'acceptConfirm' | 'manualSave' | 'saveDialogOnly' | 'manualSaveTimeoutMs' | 'closeClicks' | 'fileNameContains' | 'frameUrlIncludes' | 'timeoutMs'
>

export interface AnalysisFlow {
  version: 1
  insurerKey: string
  frameUrlIncludes?: string
  steps: KbScreenStep[]
  pdf: AnalysisPdfStep
}

const ACTIONS = ['click', 'fill', 'waitFor', 'verifyCustomer', 'pickCustomer', 'check', 'uncheck'] as const

/** 형식 확인. errors 가 비어 있으면 통과. */
export function validateAnalysisFlow(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['최상위가 JSON 객체가 아닙니다.']
  const flow = raw as Record<string, any>
  const errors: string[] = []
  if (flow.version !== 1) errors.push('version 은 1 이어야 합니다.')
  if (typeof flow.insurerKey !== 'string' || !normalizeInsurerName(flow.insurerKey)) errors.push('insurerKey 가 필요합니다. (예: kb손해)')
  const steps: any[] = Array.isArray(flow.steps) ? flow.steps : []
  if (steps.length === 0) errors.push('steps 에 화면 순서가 1개 이상 필요합니다.')
  steps.forEach((step, i) => {
    const at = `steps ${i + 1}번째`
    const actions = ACTIONS.filter((k) => step?.[k] !== undefined)
    if (actions.length !== 1) {
      errors.push(`${at}: click · fill · waitFor · verifyCustomer · pickCustomer · check · uncheck 중 하나만 적어 주세요.`)
      return
    }
    if (actions[0] === 'fill') {
      if (!(KB_FIELD_KEYS as string[]).includes(step.fill)) errors.push(`${at}: fill 은 고객 칸 이름이어야 합니다. (예: rrnFront)`)
      if (!hasSelector(step.into)) errors.push(`${at}: into 셀렉터가 필요합니다.`)
    } else if (!hasSelector(step[actions[0]])) {
      errors.push(`${at}: ${actions[0]} 셀렉터가 비어 있습니다.`)
    }
    if ((actions[0] === 'verifyCustomer' || actions[0] === 'pickCustomer') && step.optional) errors.push(`${at}: 고객 확인은 건너뛸 수 없습니다(optional 을 지워 주세요).`)
  })
  // 다른 고객의 보장분석을 붙이는 사고를 막는 유일한 확인이라 반드시 있어야 한다.
  if (!steps.some((s) => s?.verifyCustomer !== undefined || s?.pickCustomer !== undefined)) errors.push('steps 에 고객을 확인하는 verifyCustomer 또는 pickCustomer 가 1개 이상 필요합니다.')
  if (!hasSelector(flow.pdf?.click)) errors.push('pdf.click 셀렉터가 필요합니다.')
  if (flow.pdf?.acceptConfirm !== undefined) {
    try {
      if (typeof flow.pdf.acceptConfirm !== 'string' || !flow.pdf.acceptConfirm.trim()) throw new Error()
      new RegExp(flow.pdf.acceptConfirm)
    } catch {
      errors.push('pdf.acceptConfirm 이 올바른 정규식이 아닙니다.')
    }
  }
  if (flow.pdf?.closeClicks !== undefined && !(Array.isArray(flow.pdf.closeClicks) && flow.pdf.closeClicks.every(hasSelector))) {
    errors.push('pdf.closeClicks 는 셀렉터 목록이어야 합니다.')
  }
  return errors
}

export type AnalysisFlowLoad = { status: 'ok'; flow: AnalysisFlow } | { status: 'missing' } | { status: 'invalid'; errors: string[] }

/** 파일이 없거나 잘못돼도 던지지 않는다 — 고객등록은 그대로 돌아야 한다. */
export function loadAnalysisFlow(flowPath: string): AnalysisFlowLoad {
  if (!existsSync(flowPath)) return { status: 'missing' }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(flowPath, 'utf8'))
  } catch {
    return { status: 'invalid', errors: ['JSON 을 읽지 못했습니다 — 파일이 깨졌습니다.'] }
  }
  const errors = validateAnalysisFlow(raw)
  return errors.length > 0 ? { status: 'invalid', errors } : { status: 'ok', flow: raw as AnalysisFlow }
}

/** 고객등록 흐름의 로그인·인증번호 뒤에 보장분석 순서를 붙인다 — PDF 를 받으면 끝나고, 등록·저장 단계로 가지 않는다. */
export function analysisSessionFlow(base: RegistrationFlow, analysis: AnalysisFlow): RegistrationFlow {
  return {
    ...base,
    registerOnly: false,
    autoRegister: undefined,
    downloadConsentPdf: {
      ...analysis.pdf,
      frameUrlIncludes: analysis.pdf.frameUrlIncludes ?? analysis.frameUrlIncludes,
      steps: analysis.steps.map((s) => ({ ...s, frameUrlIncludes: s.frameUrlIncludes ?? analysis.frameUrlIncludes })),
      beforeRegister: true,
      document: { name: '보장분석표', fileTag: 'analysis', flowLabel: 'pdf' }
    }
  }
}

export function analysisFlowFileName(flowPath: string): string {
  return basename(flowPath) || 'kb-analysis.flow.json'
}
