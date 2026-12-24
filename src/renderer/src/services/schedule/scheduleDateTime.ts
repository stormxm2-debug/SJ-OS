/**
 * 일정 등록/수정 폼(② 언제)의 날짜·시간 순수 도우미 — 기기 로컬 시간 기준.
 *
 * 날짜 이동은 ms 더하기(+ n * 86400000) 대신 연·월·일 필드로 직접 계산해
 * 자정 근처·서머타임 전환에서도 하루가 밀리지 않게 한다.
 * 시간 칩은 24시간 "HH:MM" 값을 그대로 쓰되, 화면에는 12시간제로 보여 준다.
 */

export const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'] as const

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}

export function mondayOf(d: Date): Date {
  const s = startOfDay(d)
  return addDays(s, -((s.getDay() + 6) % 7))
}

/** 로컬 기준 'YYYY-MM-DD'. */
export function ymd(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function sameDay(a: Date, b: Date): boolean {
  return ymd(a) === ymd(b)
}

/** 'YYYY-MM-DD' → 로컬 자정 Date. 형식이 아니면 null. */
export function fromDateStr(s: string): Date | null {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

export type DayPreset = 'today' | 'tomorrow' | 'other'

/** ② 언제 칩 판정: 오늘 / 내일 / 그 밖의 날짜. */
export function dayPreset(day: Date, today: Date): DayPreset {
  if (sameDay(day, today)) return 'today'
  if (sameDay(day, addDays(today, 1))) return 'tomorrow'
  return 'other'
}

/** ② 언제 [날짜] 칩에 날짜를 보여 줄 때의 표기 (예: 12/29(화)). */
export function formatDayChip(day: Date): string {
  return `${day.getMonth() + 1}/${day.getDate()}(${DAY_NAMES[day.getDay()]})`
}

/**
 * 24시간 "HH:MM" → 12시간제 라벨.
 * 09:00 → 오전 9:00, 12:00 → 오후 12:00, 13:00 → 오후 1:00, 21:00 → 오후 9:00.
 * 형식이 어긋나면 원문을 그대로 돌려준다.
 */
export function formatTime12h(t: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t)
  if (!m) return t
  const h = Number(m[1])
  if (h < 0 || h > 23) return t
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h < 12 ? '오전' : '오후'} ${h12}:${m[2]}`
}
