/**
 * 명함 QR 점검 페이지(check.html)의 광고 심의 상태.
 *
 * 심의를 마치면 아래 세 칸을 채운다. 그러면 페이지 맨 아래에 심의 표시가 들어간다.
 * 그다음 src/renderer/public/_redirects 에서 명함 주소를 /card 에서 /check 로 돌린다
 * (방법: docs/dynamic-qr-links.md). 칸이 비어 있는데 /check 로 돌리면 시험이 실패한다.
 */
export interface AdReview {
  /** 심의를 한 곳 (예: 회사 이름 준법감시인) */
  reviewer: string
  /** 심의필 번호 */
  number: string
  /** 심의 유효기간 — 심의 결과에 적힌 그대로 */
  validity: string
}

export const AD_REVIEW: AdReview = {
  reviewer: '',
  number: '',
  validity: ''
}

export function isAdReviewed(review: AdReview = AD_REVIEW): boolean {
  return Boolean(review.reviewer.trim() && review.number.trim() && review.validity.trim())
}

export function adReviewLine(review: AdReview = AD_REVIEW): string {
  return isAdReviewed(review) ? `${review.reviewer.trim()} 심의필 ${review.number.trim()} (${review.validity.trim()})` : ''
}
