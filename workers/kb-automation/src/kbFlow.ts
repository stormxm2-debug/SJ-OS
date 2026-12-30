import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { KbFieldKey } from './customerValues'

/**
 * `<보험사>-flow.json` — 보험사 포털 화면 단계 정의 (기존 kb-flow.json 스키마 그대로).
 *
 * ⚠ 추측 셀렉터 금지 원칙
 *   리눅스 개발 환경에서는 보험사 포털 로그인 이후 DOM 을 볼 수 없다.
 *   그래서 모든 화면 셀렉터는 이 설정 파일에만 둔다. 세종님 PC에서 `npm run record`
 *   (playwright codegen)로 실제 화면을 1회 기록해 만든다.
 *
 * 멀티 보험사 확장 메모:
 *  - `portalUrl` 은 보험사별 포털 주소(예: KB스마트비서). 새 보험사 flow 에서는 필수다.
 *    (기존 kb-flow.json 에 없으면 KB 포털 기본 주소로 폴백)
 *  - `insurerKey`(선택) — 예: "삼성손해". 없으면 insurers.config.json 의 key 로 간주한다.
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
  /** 생년월일 칸(선택). 값은 보험사 자격증명 env. */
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
  /** true 면 KB손해보험 고객등록 창의 주소·직업을 목록에서 찾아 넣는다(코드가 정한다). */
  kbAddressJob?: boolean
}

/**
 * 화면 동작 한 줄(보장분석처럼 화면마다 순서가 다른 흐름용). click · fill+into · waitFor · verifyCustomer · pickCustomer · check · uncheck 중 하나만 적는다.
 * verifyCustomer 는 그 자리에 보이는 이름이 이 고객인지 확인한다 — 다르면 거기서 멈춘다.
 */
export interface KbScreenStep extends KbStepBase {
  click?: Selector
  /** 넣을 고객 칸 종류. 넣을 자리는 into 에 적는다. */
  fill?: KbFieldKey
  into?: Selector
  waitFor?: Selector
  verifyCustomer?: Selector
  /**
   * 조회 결과의 줄(tr). 이름과 생년월일이 모두 이 고객과 같은 줄이 딱 하나일 때만 고른다 — 동명이인을 고르지 않는다.
   */
  pickCustomer?: Selector
  /** pickCustomer 로 찾은 줄 안에서 누를 자리(없으면 줄을 누른다) */
  choose?: string
  /** 체크칸을 켠다(이미 켜져 있으면 그대로 둔다) */
  check?: Selector
  /** 체크칸을 끈다(이미 꺼져 있으면 그대로 둔다) */
  uncheck?: Selector
  /** fill 뒤에 Enter 를 누른다(조회) */
  pressEnter?: boolean
  /** true 면 안 보일 때 건너뛴다(예: 가끔 뜨는 안내 닫기) */
  optional?: boolean
}

export interface KbDownloadConsentPdfStep extends KbStepBase {
  /** 출력 화면까지 가는 동작을 순서대로 적는다(선택 — beforeClicks·fields 보다 먼저 한다). */
  steps?: KbScreenStep[]
  /** 동의서가 아닌 문서를 받을 때의 이름표(선택 — 안내 문구·파일 이름에만 쓴다). */
  document?: { name: string; fileTag: string; flowLabel: string }
  /** true 면 동의서 출력·채움·팩스까지만 하고 끝낸다(고객등록은 보험사가 팩스를 승인한 뒤). */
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
  /** manualSave 에서 뷰어 없이 [저장] 창이 바로 뜨면 true. */
  saveDialogOnly?: boolean
  /** manualSave 대기 시간(기본 5분). */
  manualSaveTimeoutMs?: number
  /** 동의서를 받은 뒤 보이면 차례로 눌러 닫을 요소(선택). */
  closeClicks?: Selector[]
  click: Selector
  /** click 뒤에 뜬 확인창(confirm) 중 [확인]을 눌러도 되는 문구(정규식). 없으면 모두 [취소]한다. */
  acceptConfirm?: string
  /** 내려받는 파일 이름에 포함돼야 하는 문자열(기본 '.pdf'). */
  fileNameContains?: string
}

export interface KbSubmitStep extends KbStepBase {
  click: Selector
  /** 제출 후 확인 팝업 버튼(선택). */
  confirm?: Selector
  successWait?: Selector
}

/**
 * 팩스 접수 후 자동 고객등록(원패스) — KB 동의 승인 전 상태 감지 (선택).
 * 승인이 아직 안 됐을 때 KB 화면에 뜨는 안내 요소나 문구를 적어 두면,
 * 워커가 제출하지 않고 '동의 승인 대기'로 돌려 백오프로 다시 확인한다.
 */
export interface KbAutoRegisterFlow {
  /** 이 요소가 보이면 KB 동의 승인이 아직 안 된 것으로 보고 제출하지 않는다(예: 화면의 '승인 대기' 문구). */
  pendingSelector?: Selector
  /** 승인 대기로 볼 안내 문구 정규식(문자열) — 기본 패턴(승인 대기·승인 후 등록 등)에 더한다. */
  pendingTextPattern?: string
  /** pendingSelector 를 찾을 프레임(선택) */
  frameUrlIncludes?: string
}

export interface RegistrationFlow {
  version: 1
  /**
   * true 면 DRY_RUN=false 실행을 거부한다.
   * 고객 서명이 들어간 시험 PDF 를 사람이 확인하기 전에 실제 팩스가 나가지 않게 하는 잠금장치.
   */
  dryRunOnly?: boolean
  /**
   * true 면 이 흐름은 **팩스 승인 후 고객등록(registerOnly)** 전용이다.
   * 동의서 PDF 출력·팩스 발송(downloadConsentPdf)을 건너뛰고 login → otp → openCustomerRegister →
   * fillCustomer → submit 만 실행한다. 이 흐름에서는 downloadConsentPdf 가 없어도 된다.
   * CLI `--register-only` 로도 같은 실행을 할 수 있다.
   */
  registerOnly?: boolean
  /** 보험사 포털 주소 (새 보험사 flow 에서는 필수, 기존 KB flow 는 없으면 KB 기본값) */
  portalUrl?: string
  /** 보험사 키(선택) — 없으면 insurers.config.json 의 key 로 간주 */
  insurerKey?: string
  /** 팩스 후 자동 고객등록(원패스) 승인 대기 감지 (선택 — 없으면 알림창 문구로만 판별) */
  autoRegister?: KbAutoRegisterFlow
  login: KbLoginStep
  otp: KbOtpStep
  openCustomerRegister: KbOpenCustomerRegisterStep
  fillCustomer: KbFillCustomerStep
  downloadConsentPdf: KbDownloadConsentPdfStep
  submit: KbSubmitStep
}

/** 기존 import 호환용 별칭. */
export type KbFlow = RegistrationFlow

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

/** 보험사별 flow 파일 안내 — 기본 kb-flow.json 이면 기존 문구 그대로. */
export function flowMissingGuidance(fileName = 'kb-flow.json'): string {
  if (fileName === 'kb-flow.json') return KB_FLOW_MISSING_GUIDANCE
  return (
    `${fileName} 이 아직 없습니다. 이 PC에서 먼저 \`npm run record -- --insurer <보험사키>\`(playwright codegen)로 ` +
    `화면을 1회 기록해 ${fileName} 을 만들어 주세요. 방법은 workers/kb-automation/README.md 를 보세요.`
  )
}

export class KbFlowMissingError extends Error {
  constructor(public readonly flowPath: string, fileName = 'kb-flow.json') {
    super(`${flowMissingGuidance(fileName)} (경로: ${flowPath})`)
    this.name = 'KbFlowMissingError'
  }
}

export class KbFlowInvalidError extends Error {
  constructor(
    public readonly flowPath: string,
    public readonly errors: string[],
    fileName = 'kb-flow.json'
  ) {
    super(`${fileName} 형식이 올바르지 않습니다: ${errors.join(' / ')} (경로: ${flowPath})`)
    this.name = 'KbFlowInvalidError'
  }
}

export function hasSelector(v: unknown): boolean {
  if (typeof v === 'string') return v.trim().length > 0
  if (Array.isArray(v)) return v.length > 0 && v.every((s) => typeof s === 'string' && s.trim().length > 0)
  return false
}

/** flow JSON 검증. errors 가 비어 있으면 통과. */
export function validateRegistrationFlow(raw: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['최상위가 JSON 객체가 아닙니다.'] }
  const flow = raw as Record<string, any>
  if (flow.version !== 1) errors.push('version 은 1 이어야 합니다.')
  if (flow.portalUrl !== undefined && (typeof flow.portalUrl !== 'string' || !flow.portalUrl.trim())) {
    errors.push('portalUrl 은 비어 있지 않은 문자열이어야 합니다.')
  }
  if (flow.insurerKey !== undefined && (typeof flow.insurerKey !== 'string' || !flow.insurerKey.trim())) {
    errors.push('insurerKey 는 비어 있지 않은 문자열이어야 합니다.')
  }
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
  // registerOnly 흐름은 동의서 PDF 출력·팩스 발송을 하지 않으므로 downloadConsentPdf 셀렉터가 없어도 된다.
  if (flow.registerOnly !== true) {
    if (!hasSelector(dl.click)) errors.push('downloadConsentPdf.click 셀렉터가 필요합니다.')
  } else if (dl.click !== undefined && !hasSelector(dl.click)) {
    errors.push('downloadConsentPdf.click 셀렉터가 비어 있습니다.')
  }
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
  if (flow.registerOnly !== undefined && typeof flow.registerOnly !== 'boolean') {
    errors.push('registerOnly 는 true 또는 false 여야 합니다.')
  }
  if (flow.autoRegister !== undefined) {
    const ar = flow.autoRegister
    if (!ar || typeof ar !== 'object' || Array.isArray(ar)) {
      errors.push('autoRegister 는 객체여야 합니다.')
    } else {
      if (ar.pendingSelector !== undefined && !hasSelector(ar.pendingSelector)) {
        errors.push('autoRegister.pendingSelector 가 비어 있습니다.')
      }
      if (ar.pendingTextPattern !== undefined) {
        if (typeof ar.pendingTextPattern !== 'string' || !ar.pendingTextPattern.trim()) {
          errors.push('autoRegister.pendingTextPattern 은 비어 있지 않은 문자열이어야 합니다.')
        } else {
          try {
            new RegExp(ar.pendingTextPattern)
          } catch {
            errors.push('autoRegister.pendingTextPattern 이 올바른 정규식이 아닙니다.')
          }
        }
      }
      if (ar.frameUrlIncludes !== undefined && typeof ar.frameUrlIncludes !== 'string') {
        errors.push('autoRegister.frameUrlIncludes 는 문자열이어야 합니다.')
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

/** 기존 이름 호환. */
export const validateKbFlow = validateRegistrationFlow

/** KB손해보험 고객등록 창 — 2026-12-30 화면 기록에서 확인한 칸. */
const KB_REGISTER_POPUP = 'POPUP_CU01_0005P'
const kbRegisterField = (id: string): string => `[id*="${KB_REGISTER_POPUP}"][id$="_${id}"]`

/**
 * kb-flow.json 은 PC마다 따로 있어 저장소에서 고칠 수 없다. 주민번호만 넣도록 만든 예전 파일이면
 * 이름·휴대폰 칸을 여기서 채운다. 파일에 이미 적은 칸은 그대로 쓴다.
 */
function withKbRegisterFields(flow: RegistrationFlow): RegistrationFlow {
  const fields = flow.fillCustomer.fields
  if (!JSON.stringify(fields.rrnFull ?? '').includes(KB_REGISTER_POPUP)) return flow
  const added: typeof fields = {}
  if (!fields.name) added.name = kbRegisterField('iptCustNm')
  if (!fields.phone && !fields.phone1 && !fields.phone2 && !fields.phone3) {
    added.phone2 = kbRegisterField('iptHndphExchNo')
    added.phone3 = kbRegisterField('iptHndphSeq')
  }
  // 주민번호를 먼저 넣어야 고객 조회가 나머지 칸을 비우지 않는다.
  const { rrnFull, ...rest } = fields
  return { ...flow, fillCustomer: { ...flow.fillCustomer, fields: { rrnFull, ...rest, ...added }, kbAddressJob: flow.fillCustomer.kbAddressJob ?? true } }
}

export function parseRegistrationFlow(raw: unknown, flowPath = 'kb-flow.json'): RegistrationFlow {
  const check = validateRegistrationFlow(raw)
  const fileName = basename(flowPath) || 'kb-flow.json'
  if (!check.ok) throw new KbFlowInvalidError(flowPath, check.errors, fileName)
  return withKbRegisterFields(raw as RegistrationFlow)
}

export const parseKbFlow = parseRegistrationFlow

export function loadRegistrationFlow(flowPath: string, fileName?: string): RegistrationFlow {
  const label = fileName || basename(flowPath) || 'kb-flow.json'
  if (!existsSync(flowPath)) throw new KbFlowMissingError(flowPath, label)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(flowPath, 'utf8'))
  } catch {
    throw new KbFlowInvalidError(flowPath, ['JSON 파싱 실패 — 파일이 깨졌습니다.'], label)
  }
  return parseRegistrationFlow(raw, flowPath)
}

/** 기존 이름 호환 — kb-flow.json 안내 문구를 그대로 유지한다. */
export function loadKbFlow(flowPath: string): RegistrationFlow {
  return loadRegistrationFlow(flowPath, 'kb-flow.json')
}

export function dryRunOnlyMessage(fileName = 'kb-flow.json'): string {
  return (
    `이 ${fileName} 은 시험 실행 전용입니다(dryRunOnly). 고객 서명이 들어간 시험 PDF(out 폴더)를 먼저 확인해 주세요. ` +
    '지금은 .env 의 DRY_RUN=true 로 실행해 주세요.'
  )
}

export const KB_DRY_RUN_ONLY_MESSAGE = dryRunOnlyMessage('kb-flow.json')

/** 시험 실행 전용 흐름을 DRY_RUN=false 로 돌리려는 경우 true. */
export function isLiveRunBlocked(flow: Pick<RegistrationFlow, 'dryRunOnly'>, dryRun: boolean): boolean {
  return flow.dryRunOnly === true && dryRun !== true
}

/** DRY_RUN=true 이면 최종 등록/제출 클릭은 절대 하지 않는다. */
export function shouldClickSubmit(dryRun: boolean): boolean {
  return dryRun !== true
}

/**
 * 이번 실행이 '팩스 승인 후 고객등록(registerOnly)' 경로인지 — flow.registerOnly: true 또는 CLI --register-only.
 * registerOnly 실행은 동의서 PDF 출력·팩스 발송을 생략한다.
 */
export function isRegisterOnlyRun(
  flow: Pick<RegistrationFlow, 'registerOnly'> | null | undefined,
  cliFlag = false
): boolean {
  return cliFlag === true || flow?.registerOnly === true
}

/**
 * 이 실행에서 거칠 화면 단계. registerOnly 면 downloadConsentPdf(동의서 PDF·팩스)를 건너뛴다.
 *   registerOnly          → login · otp · openCustomerRegister · fillCustomer · submit
 *   beforeRegister: true  → login · otp · downloadConsentPdf  (팩스 접수까지만)
 *   그 외                 → login · otp · openCustomerRegister · fillCustomer · downloadConsentPdf · submit
 */
export function registrationStepsFor(
  flow: Pick<RegistrationFlow, 'registerOnly'> & { downloadConsentPdf?: { beforeRegister?: boolean } | null },
  opts: { registerOnly?: boolean } = {}
): string[] {
  if (isRegisterOnlyRun(flow, opts.registerOnly === true)) {
    return ['login', 'otp', 'openCustomerRegister', 'fillCustomer', 'submit']
  }
  if (flow.downloadConsentPdf?.beforeRegister === true) return ['login', 'otp', 'downloadConsentPdf']
  return ['login', 'otp', 'openCustomerRegister', 'fillCustomer', 'downloadConsentPdf', 'submit']
}
