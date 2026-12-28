/**
 * 엑셀 칸에 넣을 값 정리.
 *
 * 숫자만 있는 문자열("30", "100", "5,000")을 글자 그대로 넣으면 엑셀은 '텍스트로 저장된 숫자'로 보고
 * 왼쪽 위 초록색 세모를 띄우며, =SUM(...)·=SUMIFS(...) 합산에서도 빠진다.
 * 순수 숫자 문자열은 진짜 number 로 바꿔 넣어 합산·수식 계산에 들어가게 한다.
 * - '뇌200 심200', '3억', '3세대 2019.03.28 가', 날짜 같은 혼합 문자열은 글자 그대로 둔다.
 * - 선행 0이 있는 코드·전화번호·주민번호('010…', '0012')도 글자 그대로 둔다.
 */

const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:,\d{3})*(?:\.\d+)?$/

export function toExcelCellValue(value: string | number | null | undefined): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : ''
  const s = value.trim()
  if (!s) return value
  if (PLAIN_NUMBER.test(s)) {
    const n = Number(s.replace(/,/g, ''))
    if (Number.isFinite(n)) return n
  }
  return value
}
