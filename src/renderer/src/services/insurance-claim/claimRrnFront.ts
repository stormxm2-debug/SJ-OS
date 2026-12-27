/**
 * 주민등록번호 앞 6자리(YYMMDD) 수기 입력 헬퍼 — ③ 보험금 청구 Step 1.
 *
 * 2026-12-27: 생년월일 달력(`<input type="date">`)을 `앞 6자리 숫자 입력(예: 990419)` 으로 바꾸면서
 * 화면 입력(6자리 텍스트·붙여넣기)과 저장소의 생년월일(YYYY-MM-DD) 사이를 잇는다.
 * - 저장소(basicInfo.insuredBirth) · 고객 birth_date · 청구서 PDF 채움은 예전 그대로 YYYY-MM-DD 를 쓴다.
 *   (그래서 달력 입력 시절의 초안·고객 자동 채움과 100% 호환된다)
 * - 화면에는 YYMMDD 6자리만 보여 주고, 6자리가 차면 뒷자리 첫 글자(성별·세기 코드)로 세기를 정해
 *   YYYY-MM-DD 로 바꾼다: 1·2·5·6 → 19xx, 3·4·7·8 → 20xx, 9·0 → 18xx.
 *   뒷자리가 아직 없으면 연도 두 자리로 추정한다(00~26 → 20xx, 그 밖 → 19xx).
 * 순수 모듈(DOM·React 의존 없음) — 테스트 가능.
 */

/** 주민등록번호 앞 6자리 칸에 붙여넣은 값에서 뽑은 앞·뒷자리. */
export interface RrnFrontParsed {
  /** 앞 6자리(YYMMDD) — 숫자만, 최대 6자리 */
  front6: string
  /** 같은 입력에 함께 들어온 뒷자리 7자리 — 없으면 '' */
  back7: string
}

/** 문자열에서 숫자만 남긴다. */
export function rrnDigitsOnly(raw: string): string {
  return String(raw ?? '').replace(/\D/g, '')
}

/**
 * 주민등록번호 앞 6자리 칸 입력을 해석한다.
 * - 숫자가 아닌 글자(하이픈·공백·문자)는 즉시 버린다.
 * - `990419-1234567` 처럼 뒷자리까지 붙여넣으면 앞 6자리 + 뒷자리 7자리로 나눈다.
 * - 하이픈 없이 13자리(`9904191234567`)를 붙여넣어도 7~13번째 숫자를 뒷자리로 본다.
 * - 6자리를 넘는 숫자는 앞 6자리만 앞자리로 쓰고 나머지는 뒷자리(최대 7자리)로 돌려준다.
 */
export function parseRrnFrontInput(raw: string): RrnFrontParsed {
  const digits = rrnDigitsOnly(raw)
  const front6 = digits.slice(0, 6)
  const back7 = digits.length > 6 ? digits.slice(6, 13) : ''
  return { front6, back7 }
}

/**
 * 뒷자리 첫 글자(성별·세기 코드)로 생년의 세기를 정한다.
 * 1·2·5·6 → 1900년대, 3·4·7·8 → 2000년대, 9·0 → 1800년대.
 * 뒷자리가 없으면 연도 두 자리로 추정한다(00~26 → 2000년대, 그 밖 → 1900년대).
 */
export function centuryForRrn(yy: number, rrnBack?: string | null): 1800 | 1900 | 2000 {
  const g = rrnDigitsOnly(rrnBack ?? '')[0] ?? ''
  if (g === '9' || g === '0') return 1800
  if (g === '3' || g === '4' || g === '7' || g === '8') return 2000
  if (g !== '') return 1900
  return yy <= 26 ? 2000 : 1900
}

/**
 * 주민번호 앞 6자리(YYMMDD) + 뒷자리(첫 글자) → 생년월일 YYYY-MM-DD.
 * 6자리가 아니거나 달력에 없는 날짜면 빈 문자열.
 */
export function birthDateFromRrnFront(front6: string, rrnBack?: string | null): string {
  const six = rrnDigitsOnly(front6).slice(0, 6)
  if (six.length !== 6) return ''
  const yy = Number(six.slice(0, 2))
  const mm = Number(six.slice(2, 4))
  const dd = Number(six.slice(4, 6))
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return ''
  const year = centuryForRrn(yy, rrnBack) + yy
  const d = new Date(year, mm - 1, dd)
  if (d.getFullYear() !== year || d.getMonth() !== mm - 1 || d.getDate() !== dd) return ''
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${year}-${p(mm)}-${p(dd)}`
}
