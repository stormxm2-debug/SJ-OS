import { existsSync, readFileSync } from 'node:fs'
import type { KbFieldKey } from './customerValues'

/**
 * kb-flow.json — KB스마트비서 화면 단계 정의.
 *
 * ⚠ 추측 셀렉터 금지 원칙
 *   리눅스 개발 환경에서는 MiAgent·등록PC 확인 뒤의 KB 로그인 이후 DOM 을 볼 수 없다.
 *   그래서 모든 KB 화면 셀렉터는 이 설정 파일에만 둔다. 세종님 PC에서 `npm run record`
 *   (playwright codegen)로 실제 화면을 1회 기록해 만든다.
 */

export const KB_PORTAL_URL = 'https://nsales.kbinsure.co.kr/eus/ch/ch_index.jsp'

export type Selector = string | string[]

export interface KbStepBase {
  /** 이 값이 있으면 URL 에 해당 문자열이 포함되거나 이름이 같은 iframe 안에서만 셀렉터를 찾는다. */
  frameUrlIncludes?: string
  timeoutMs?: number
  waitAfterMs?: number
}

export interface KbLoginStep extends KbStepBase {
  id: Selector
  password: Selector
  /** 생년월일 칸(선택). 값은 .env 의 KB_LOGIN_BIRTH. */
  birth?: Selector
  submit: Selector
  /** 로그인 성공 후 보여야 하는 요소(선택). */
  successWait?: Selector
}

export interface KbOtpStep extends KbStepBase {
  /** 인증번호 요청 전에 차례로 누를 버튼(선택 — 예: 팝업의 '휴대폰인증'). */
  beforeClicks?: Selector[]
  /** 인증번호 요청 버튼(선택 — 로그인 제출 시 자동 발송이면 비워 둠). */
  requestButton?: Selector
  /** 인증번호 입력칸. 6칸으로 나뉜 화면이면 셀렉터 배열(한 칸당 한 자리)로 적는다. */
  input: Selector
  submit: Selector
  successWait?: Selector
}

export interface KbOpenCustomerRegisterStep extends KbStepBase {
  click: Selector
  waitFor?: Selector
  urlIncludes?: string
}

export interface KbFillCustomerStep extends KbStepBase {
  /** 칸을 채우기 전에 차례로 누를 요소(선택 — 예: 취득경로 목록 열기 → '소개'). */
  beforeClicks?: Selector[]
  fields: Partial<Record<KbFieldKey, Selector>>
}

export interface KbDownloadConsentPdfStep extends KbStepBase {
  /** true 면 동의서 출력·채움·팩스까지만 하고 끝낸다(고객등록은 KB 가 팩스를 승인한 뒤). */
  beforeRegister?: boolean
  /** 출력 화면까지 가려고 차례로 누를 요소(선택). */
  beforeClicks?: Selector[]
  /** 출력 전에 채울 고객 칸(선택 — 예: 주민등록번호). */
  fields?: Partial<Record<KbFieldKey, Selector>>
  /**
   * true 면 동의서가 Chrome 밖의 별도 프로그램에서 열린다.
   * 사람이 그 프로그램에서 PDF 로 다운로드 폴더에 저장할 때까지 기다린다.
   */
  manualSave?: boolean
  /** manualSave 대기 시간(기본 5분). */
  manualSaveTimeoutMs?: number
  /** 동의서를 받은 뒤 보이면 차례로 눌러 닫을 요소(선택). */
  closeClicks?: Selector[]
  click: Selector
  /** 내려받는 파일 이름에 포함돼야 하는 문자열(기본 '.pdf'). */
  fileNameContains?: string
}

export interface KbSubmitStep extends KbStepBase {
  click: Selector
  /** 제출 후 확인 팝업 버튼(선택). */
  confirm?: Selector
  successWait?: Selector
}

export interface KbFlow {
  version: 1
  /**
   * true 면 DRY_RUN=false 실행을 거부한다.
   * 고객 서명이 들어간 시험 PDF 를 사람이 확인하기 전에 실제 팩스가 나가지 않게 하는 잠금장치.
   */
  dryRunOnly?: boolean
  portalUrl?: string
  login: KbLoginStep
  otp: KbOtpStep
  openCustomerRegister: KbOpenCustomerRegisterStep
  fillCustomer: KbFillCustomerStep
  downloadConsentPdf: KbDownloadConsentPdfStep
  submit: KbSubmitStep
}

export const KB_FLOW_STEPS = [
  'login',
  'otp',
  'openCustomerRegister',
  'fillCustomer',
  'downloadConsentPdf',
  'submit'
] as const

export const KB_FLOW_MISSING_GUIDANCE =
  'kb-flow.json 이 아직 없습니다. 이 PC에서 먼저 `npm run record`(playwright codegen)로 KB스마트비서 화면을 1회 기록해 kb-flow.json 을 만들어 주세요. 방법은 workers/kb-automation/README.md 를 보세요.'

export class KbFlowMissingError extends Error {
  constructor(public readonly flowPath: string) {
    super(`${KB_FLOW_MISSING_GUIDANCE} (경로: ${flowPath})`)
    this.name = 'KbFlowMissingError'
  }
}

export class KbFlowInvalidError extends Error {
  constructor(
    public readonly flowPath: string,
    public readonly errors: string[]
  ) {
    super(`kb-flow.json 형식이 올바르지 않습니다: ${errors.join(' / ')} (경로: ${flowPath})`)
    this.name = 'KbFlowInvalidError'
  }
}

function hasSelector(v: unknown): boolean {
  if (typeof v === 'string') return v.trim().length > 0
  if (Array.isArray(v)) return v.length > 0 && v.every((s) => typeof s === 'string' && s.trim().length > 0)
  return false
}

/** kb-flow.json 검증. errors 가 비어 있으면 통과. */
export function validateKbFlow(raw: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['최상위가 JSON 객체가 아닙니다.'] }
  const flow = raw as Record<string, any>
  if (flow.version !== 1) errors.push('version 은 1 이어야 합니다.')
  const login = flow.login ?? {}
  for (const k of ['id', 'password', 'submit']) {
    if (!hasSelector(login[k])) errors.push(`login.${k} 셀렉터가 필요합니다.`)
  }
  const otp = flow.otp ?? {}
  for (const k of ['input', 'submit']) {
    if (!hasSelector(otp[k])) errors.push(`otp.${k} 셀렉터가 필요합니다.`)
  }
  const open = flow.openCustomerRegister ?? {}
  if (!hasSelector(open.click)) errors.push('openCustomerRegister.click 셀렉터가 필요합니다.')
  const fill = flow.fillCustomer ?? {}
  const fields = (fill.fields ?? {}) as Record<string, unknown>
  const fieldKeys = Object.keys(fields).filter((k) => hasSelector(fields[k]))
  if (fieldKeys.length === 0) errors.push('fillCustomer.fields 에 셀렉터가 1개 이상 필요합니다.')
  // 주민번호 13자리로 고객을 불러오는 화면은 성명 칸을 따로 채우지 않는다.
  if (!fieldKeys.includes('name') && !fieldKeys.includes('rrnFull')) {
    errors.push('fillCustomer.fields.name 셀렉터가 필요합니다. (주민번호로 조회하는 화면이면 rrnFull)')
  }
  const dl = flow.downloadConsentPdf ?? {}
  if (!hasSelector(dl.click)) errors.push('downloadConsentPdf.click 셀렉터가 필요합니다.')
  const submit = flow.submit ?? {}
  if (!hasSelector(submit.click)) errors.push('submit.click 셀렉터가 필요합니다.')
  if (login.birth !== undefined && !hasSelector(login.birth)) errors.push('login.birth 셀렉터가 비어 있습니다.')
  const sequences: Array<[string, unknown]> = [
    ['otp.beforeClicks', otp.beforeClicks],
    ['fillCustomer.beforeClicks', fill.beforeClicks],
    ['downloadConsentPdf.beforeClicks', dl.beforeClicks],
    ['downloadConsentPdf.closeClicks', dl.closeClicks]
  ]
  for (const [label, seq] of sequences) {
    if (seq !== undefined && !(Array.isArray(seq) && seq.every(hasSelector))) {
      errors.push(`${label} 는 셀렉터 목록이어야 합니다.`)
    }
  }
  if (flow.dryRunOnly !== undefined && typeof flow.dryRunOnly !== 'boolean') {
    errors.push('dryRunOnly 는 true 또는 false 여야 합니다.')
  }
  return { ok: errors.length === 0, errors }
}

export function parseKbFlow(raw: unknown, flowPath = 'kb-flow.json'): KbFlow {
  const check = validateKbFlow(raw)
  if (!check.ok) throw new KbFlowInvalidError(flowPath, check.errors)
  return raw as KbFlow
}

export function loadKbFlow(flowPath: string): KbFlow {
  if (!existsSync(flowPath)) throw new KbFlowMissingError(flowPath)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(flowPath, 'utf8'))
  } catch {
    throw new KbFlowInvalidError(flowPath, ['JSON 파싱 실패 — 파일이 깨졌습니다.'])
  }
  return parseKbFlow(raw, flowPath)
}

export const KB_DRY_RUN_ONLY_MESSAGE =
  '이 kb-flow.json 은 시험 실행 전용입니다(dryRunOnly). 고객 서명이 들어간 시험 PDF(out 폴더)를 먼저 확인해 주세요. 지금은 .env 의 DRY_RUN=true 로 실행해 주세요.'

/** 시험 실행 전용 흐름을 DRY_RUN=false 로 돌리려는 경우 true. */
export function isLiveRunBlocked(flow: Pick<KbFlow, 'dryRunOnly'>, dryRun: boolean): boolean {
  return flow.dryRunOnly === true && dryRun !== true
}

/** DRY_RUN=true 이면 KB 최종 등록/제출 클릭은 절대 하지 않는다. */
export function shouldClickSubmit(dryRun: boolean): boolean {
  return dryRun !== true
}
