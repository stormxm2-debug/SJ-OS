import type { InsurerRuntimeConfig } from './insurerConfig'
import type { SendConsentFaxInput, SendConsentFaxResult, SjClient } from './sjClient'

/**
 * 솔라피 팩스 발송 가드 — 보험사 설정의 `autoFax` 가 **정확히 true** 일 때만 발송한다.
 *
 * 이번 PR의 기본값은 모든 보험사 `autoFax: false` — 동의서 PDF 파일 저장까지.
 * (새 보험사는 `autoFax: false` 로 파일 저장·요약만 하고 솔라피 호출을 아예 하지 않는다.)
 */
export interface ConsentFaxGateInput {
  sj: Pick<SjClient, 'sendConsentFaxSolapi'>
  insurer: Pick<InsurerRuntimeConfig, 'key' | 'name' | 'target' | 'autoFax'>
  /** 표시용 FAX (서버 목적지는 서버가 정한다). 모르면 생략 */
  fax?: string
  input: SendConsentFaxInput
}

export async function sendConsentFaxIfEnabled(
  args: ConsentFaxGateInput
): Promise<{ attempted: boolean; result?: SendConsentFaxResult }> {
  if (args.insurer.autoFax !== true) return { attempted: false }
  const result = await args.sj.sendConsentFaxSolapi({
    ...args.input,
    target: args.insurer.target,
    fax: args.fax,
    insurerName: args.insurer.name
  })
  return { attempted: true, result }
}
