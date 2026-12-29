import type { EnfaxConfig, FaxMode } from './config'
import { sendEnfaxFax, type EnfaxSendResult } from './enfaxSender'
import type { EnfaxOtpRelay } from './enfaxOtpRelay'
import type { ScreenHelper } from './screenAgent'
import type { Logger } from './logger'
import type { InsurerRuntimeConfig } from './insurerConfig'
import type { SendConsentFaxInput, SendConsentFaxResult, SjClient } from './sjClient'

/**
 * 동의서 팩스 발송 가드 — KB_FAX_MODE(faxMode) 로 길을 나눈다.
 *
 *  - 'none'   (기본) : 아무것도 보내지 않는다 → skipped: 'mode_none'
 *  - 'solapi'         : 기존 솔라피 경로 그대로 — insurers.config 의 `autoFax` 가 **정확히 true** 일 때만
 *                       send-claim-fax(솔라피) 를 호출한다. 아니면 skipped: 'auto_fax_off'
 *  - 'enfax'          : PC 워커가 엔팩스 웹으로 직접 보낸다 — `autoFax === true` 이고 DRY_RUN 이 아닐 때만
 *                       엔팩스로 보낸다. 공식 접수 FAX 번호를 확인한 보험사가 아니면 보내지 않는다.
 *
 * 기본값은 모든 보험사 `autoFax: false` · faxMode 'none' — 동의서 PDF 파일 저장까지.
 */
export type ConsentFaxSkipReason = 'mode_none' | 'auto_fax_off' | 'dry_run' | 'no_fax_target'

export interface ConsentFaxGateInput {
  sj: Pick<SjClient, 'sendConsentFaxSolapi'>
  insurer: Pick<InsurerRuntimeConfig, 'key' | 'name' | 'target' | 'autoFax'>
  /** 표시용 FAX (서버 목적지는 서버가 정한다). 모르면 생략 */
  fax?: string
  input: SendConsentFaxInput
  /** 팩스 발송 모드 — 생략 시 안전하게 'none' */
  faxMode?: FaxMode
  /** DRY_RUN — 생략 시 true(안전). true 이면 어떤 모드에서도 실제 발송하지 않는다 */
  dryRun?: boolean
  /** 엔팩스 설정 (faxMode='enfax' 일 때) */
  enfax?: EnfaxConfig
  /** 첨부할 동의서 PDF 로컬 경로 (faxMode='enfax' 일 때 필수) */
  pdfPath?: string
  /** 실패 스크린샷을 저장할 로그 폴더 */
  logDir?: string
  browserChannel?: string
  headless?: boolean
  logger?: Logger
  /** 엔팩스 보안로그인 인증번호 자동 입력(문자 릴레이) — 없으면 사람이 직접 입력한다 */
  otpRelay?: EnfaxOtpRelay | null
  /** 막힌 화면을 AI 에게 물어보는 입구(엔팩스) — 없으면 정해진 순서로만 진행한다 */
  screenHelper?: ScreenHelper | null
  /** [팩스보내기] 직전에 '보내는 중' 기록을 남긴다(엔팩스) — 중복 발송 방지 */
  onSending?: () => Promise<boolean>
  /** 사람이 앱에서 발송 결과를 이미 정했는지(엔팩스) — 그러면 창을 닫고 바로 이어간다 */
  isSettled?: () => Promise<boolean>
  /** 엔팩스 발송 함수 주입 (테스트용). 기본은 sendEnfaxFax */
  sendEnfax?: (args: Parameters<typeof sendEnfaxFax>[0]) => Promise<EnfaxSendResult>
}

export interface ConsentFaxGateResult {
  attempted: boolean
  /** 발송하지 않고 건너뛴 이유 */
  skipped?: ConsentFaxSkipReason
  result?: SendConsentFaxResult
}

export async function sendConsentFaxIfEnabled(args: ConsentFaxGateInput): Promise<ConsentFaxGateResult> {
  const faxMode: FaxMode = args.faxMode ?? 'none'
  if (faxMode === 'none') return { attempted: false, skipped: 'mode_none' }

  // 'solapi' · 'enfax' 모두 보험사 설정의 autoFax 가 정확히 true 일 때만 발송한다.
  if (args.insurer.autoFax !== true) return { attempted: false, skipped: 'auto_fax_off' }

  if (faxMode === 'solapi') {
    const result = await args.sj.sendConsentFaxSolapi({
      ...args.input,
      target: args.insurer.target,
      fax: args.fax,
      insurerName: args.insurer.name
    })
    return { attempted: true, result }
  }

  // faxMode === 'enfax'
  if (args.dryRun !== false) return { attempted: false, skipped: 'dry_run' }
  if (!args.enfax) return { attempted: false, skipped: 'mode_none' }
  const receiverNumber = String(args.fax ?? '').replace(/\D/g, '')
  if (receiverNumber.length < 8) return { attempted: false, skipped: 'no_fax_target' }
  if (!args.pdfPath) {
    return {
      attempted: true,
      result: {
        ok: false,
        error: '첨부할 동의서 PDF 경로가 없어 엔팩스로 보내지 못했습니다.',
        fax: args.fax,
        target: args.insurer.target
      }
    }
  }
  if (args.enfax.loginPassword) args.logger?.secret(args.enfax.loginPassword, '[엔팩스 비밀번호]')

  const subject = `${args.insurer.name} 고객등록동의서`
  const send = args.sendEnfax ?? sendEnfaxFax
  const enfaxResult = await send({
    pdfPath: args.pdfPath,
    receiverNumber: args.fax ?? '',
    receiverName: args.insurer.name,
    subject,
    title: subject,
    config: args.enfax,
    logDir: args.logDir ?? './logs',
    browserChannel: args.browserChannel,
    headless: args.headless,
    otpRelay: args.otpRelay ?? null,
    screenHelper: args.screenHelper ?? null,
    privateWords: [args.input.customerName ?? ''],
    ...(args.onSending ? { onSending: args.onSending } : {}),
    ...(args.isSettled ? { isSettled: args.isSettled } : {}),
    logger: args.logger
  })
  const result: SendConsentFaxResult = enfaxResult.ok
    ? { ok: true, fax: args.fax, target: args.insurer.target, submissionId: null }
    : {
        ok: false,
        error: enfaxResult.detail,
        fax: args.fax,
        target: args.insurer.target,
        ...(enfaxResult.unconfirmed ? { unconfirmed: true } : {})
      }
  return { attempted: true, result }
}
