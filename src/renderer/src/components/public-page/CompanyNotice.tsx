import { BRAND } from '@renderer/brand/brand'
import { PRIVACY_POLICY_PATH, companyLines, isPrivacyPolicyReady } from '@shared/legal/companyInfo'

/**
 * 고객 화면 맨 아래 사업자 정보와 처리방침 링크.
 * 회사 정보가 다 채워지고 법무 검토가 끝나기 전에는 아무것도 보이지 않는다(companyInfo.ts).
 */
export default function CompanyNotice(): JSX.Element | null {
  if (!BRAND.isDefault || !isPrivacyPolicyReady()) return null
  return (
    <div className="mt-4 border-t border-[#e2e8f0] pt-4 text-center text-[13px] leading-5 text-[#475569]" data-testid="company-notice">
      {companyLines().map((line) => (
        <p key={line}>{line}</p>
      ))}
      <a
        href={PRIVACY_POLICY_PATH}
        target="_blank"
        rel="noopener"
        className="mt-1 inline-flex min-h-[44px] items-center px-2 font-bold text-[#1b64da] underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b64da]"
      >
        개인정보 처리방침
      </a>
    </div>
  )
}
