import { AD_REVIEW, adReviewLine, type AdReview } from './adReview'
import { COMPANY_INFO, PRIVACY_POLICY_PATH, companyLines, isPrivacyPolicyReady, type CompanyInfo } from './companyInfo'

/** 정적 페이지(check.html, card.html) 안의 자리표. 빌드할 때 채워지고, 채울 것이 없으면 지워진다. */
export const COMPANY_NOTICE_SLOT = '<!-- company-notice -->'
export const AD_REVIEW_SLOT = '<!-- ad-review -->'

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 빌드 결과의 정적 페이지에 사업자 정보·처리방침 링크·심의 표시를 넣는다. null 이면 자리표만 지운다(다른 회사용 빌드). */
export function fillStaticNotices(html: string, info: CompanyInfo | null = COMPANY_INFO, review: AdReview | null = AD_REVIEW): string {
  const company = info && isPrivacyPolicyReady(info)
    ? [
        ...companyLines(info).map((line) => `<p class="footer-legal">${escapeHtml(line)}</p>`),
        `<p class="footer-legal"><a href="${PRIVACY_POLICY_PATH}">개인정보 처리방침</a></p>`
      ].join('\n        ')
    : ''
  const line = review ? adReviewLine(review) : ''
  return html
    .split(COMPANY_NOTICE_SLOT)
    .join(company)
    .split(AD_REVIEW_SLOT)
    .join(line ? `<p class="footer-legal">${escapeHtml(line)}</p>` : '')
}
