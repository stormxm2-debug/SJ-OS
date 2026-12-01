/**
 * 건강기록 조회 전 식별번호 검사 — CODEF 'CF-13000 주민등록번호가 잘못되었습니다' 실패를
 * 전송 전에 막는다. 순수 함수(테스트 대상).
 *
 * 주민번호 끝자리 검증(체크섬)은 2020년 10월 이후 발급 번호에는 맞지 않아 쓰지 않는다.
 * 대신 앞 6자리 생년월일·성별 자리(1~8)·미래 날짜 여부로 명백한 오타만 거른다.
 */

function validYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false
  const last = new Date(y, m, 0).getDate()
  if (d > last) return false
  const dt = new Date(y, m - 1, d)
  return dt.getTime() <= Date.now()
}

/** 주민번호(13자리, 하이픈 무관) 검사. 문제 없으면 null, 있으면 고객에게 보여줄 문구. */
export function rrnProblem(raw: string): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  if (d.length !== 13) return '주민등록번호 13자리를 입력해 주세요.'
  const g = Number(d[6])
  if (g < 1 || g > 8) return '주민등록번호 뒷자리 첫 숫자(성별)가 올바르지 않습니다. 다시 확인해 주세요.'
  const century = g === 1 || g === 2 || g === 5 || g === 6 ? 1900 : 2000
  const y = century + Number(d.slice(0, 2))
  if (!validYmd(y, Number(d.slice(2, 4)), Number(d.slice(4, 6)))) {
    return '주민등록번호 앞자리(생년월일)가 올바르지 않습니다. 다시 확인해 주세요.'
  }
  return null
}

/** 생년월일(8자리 YYYYMMDD) 검사. */
export function birthProblem(raw: string): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  if (d.length !== 8) return '생년월일 8자리(예: 19800101)를 입력해 주세요.'
  const y = Number(d.slice(0, 4))
  if (y < 1900 || !validYmd(y, Number(d.slice(4, 6)), Number(d.slice(6, 8)))) return '생년월일이 올바르지 않습니다. 다시 확인해 주세요.'
  return null
}

export function identityProblem(raw: string, idField: 'birth' | 'rrn'): string | null {
  return idField === 'birth' ? birthProblem(raw) : rrnProblem(raw)
}

/** 조회기간을 허용 범위 [minStart, maxEnd](YYYYMMDD) 안으로 맞춘다. 시작 ≥ 종료면 범위 전체로. */
export function clampPeriod(start: string, end: string, minStart: string, maxEnd: string): { start: string; end: string; changed: boolean } {
  let s = start.replace(/\D/g, '')
  let e = end.replace(/\D/g, '')
  if (s.length !== 8 || s < minStart || s > maxEnd) s = minStart
  if (e.length !== 8 || e > maxEnd || e < minStart) e = maxEnd
  if (s >= e) {
    s = minStart
    e = maxEnd
  }
  return { start: s, end: e, changed: s !== start.replace(/\D/g, '') || e !== end.replace(/\D/g, '') }
}
