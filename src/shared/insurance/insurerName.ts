/**
 * 보험사명 정규화 — 클라이언트(팩스번호 매칭)와 엣지 함수(send-claim-fax 조회)가
 * 같은 규칙을 쓰기 위해 src/shared 에 둔다(엣지 함수는 상대경로로 import).
 *
 * AI가 증권에서 읽은 회사명은 등록명과 표기가 다르다:
 *   "삼성화재해상보험(주)" ↔ "삼성화재"
 *   "NH농협손해보험" ↔ "농협손해보험" / "NH농협손보"
 *   "(주)DB손해보험" ↔ "DB손해보험" / "동부화재"
 *   "KB손보" ↔ "KB손해보험"
 * 공백·법인표기·보험/화재/해상/손해/생명 접미를 정리하고 브랜드 별칭을 통일하되,
 * 손해보험과 생명보험은 구분한다(삼성화재 ≠ 삼성생명).
 */

const CORP_RE = /\(주\)|㈜|주식회사|유한회사|유한책임회사/g
// 보험 종류/상품 표기 — 브랜드만 남길 때 제거한다.
const KIND_WORD_RE = /다이렉트|손해보험|손해|손보|화재해상보험|화재해상|화재보험|화재|해상보험|해상|생명보험|생명|보험/g

/** 브랜드 별칭 — 제거 후 남은 브랜드 토큰을 하나로 통일. */
const BRAND_ALIASES: Record<string, string> = {
  nh: '농협',
  nh농협: '농협',
  농협: '농협',
  케이비: 'kb',
  디비: 'db',
  동부: 'db',
  동부화재: 'db',
  엘지: '롯데',
  lg: '롯데'
}

/** 종류 표기가 없는 짧은 이름의 기본 종류(중의적인 삼성·한화는 넣지 않는다). */
const BRAND_DEFAULT_KIND: Record<string, '손해' | '생명'> = {
  농협: '손해',
  kb: '손해',
  db: '손해',
  현대: '손해',
  메리츠: '손해',
  흥국: '손해',
  롯데: '손해',
  하나: '손해',
  mg: '손해',
  axa: '손해',
  캐롯: '손해',
  교보: '생명',
  라이나: '생명'
}

/**
 * 보험사명 → 비교용 정규화 키.
 * 예: "삼성화재해상보험(주)" → "삼성손해", "삼성생명" → "삼성생명",
 *     "NH농협손해보험" → "농협손해", "KB손보" → "kb손해".
 */
export function normalizeInsurerName(name: string | null | undefined): string {
  if (!name) return ''
  let s = String(name).toLowerCase()
  s = s.replace(CORP_RE, '')
  // 공백·문장부호 제거(한글·영문·숫자만 남김)
  s = s.replace(/[^a-z0-9가-힣]/g, '')
  if (!s) return ''

  let kind: '손해' | '생명' | '' = ''
  if (s.includes('생명')) kind = '생명'
  else if (/손해|손보|화재|해상/.test(s)) kind = '손해'

  let brand = s.replace(KIND_WORD_RE, '')
  // "nh농협" 처럼 브랜드 앞에 붙은 NH 제거
  if (brand.startsWith('nh') && brand.length > 2) brand = brand.slice(2)
  brand = BRAND_ALIASES[brand] ?? brand

  if (!brand) return s // 알 수 없는 표기 — 정리된 원문 유지
  if (!kind) kind = BRAND_DEFAULT_KIND[brand] ?? ''
  return `${brand}${kind}`
}

/** 두 보험사명이 같은 회사를 가리키는지(정규화 키 동일). */
export function insurerNamesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = normalizeInsurerName(a)
  return ka !== '' && ka === normalizeInsurerName(b)
}
