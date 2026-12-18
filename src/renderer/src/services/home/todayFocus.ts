/**
 * 홈 화면 맨 위 '오늘 한눈에' 계산 — 화면과 분리해 테스트할 수 있게 순수 함수로 둔다.
 * 입력은 "내 일정"(취소 포함 가능)과 지금 시각.
 */

export interface FocusEvent {
  id: string
  startsAt: string
  status: string
}

const DAY = 86400000

function dayStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 오늘 일정 수와 그중 끝낸 수 (취소 제외). */
export function todayProgress(events: FocusEvent[], now: number = Date.now()): { total: number; done: number } {
  const s = dayStart(now)
  const today = events.filter((e) => {
    const t = Date.parse(e.startsAt)
    return Number.isFinite(t) && t >= s && t < s + DAY && e.status !== 'cancelled'
  })
  return { total: today.length, done: today.filter((e) => e.status === 'done').length }
}

/** 다음 일정 — 아직 안 끝난(예정·진행) 일정 중 지금 이후 가장 가까운 것. 30분 전에 시작한 것까지는 '지금 일정'으로 본다. */
export function nextEvent<T extends FocusEvent>(events: T[], now: number = Date.now()): T | null {
  const open = events
    .filter((e) => e.status !== 'cancelled' && e.status !== 'done')
    .map((e) => ({ e, t: Date.parse(e.startsAt) }))
    .filter((x) => Number.isFinite(x.t) && x.t >= now - 30 * 60000)
    .sort((a, b) => a.t - b.t)
  return open[0]?.e ?? null
}

/** "1시간 20분 뒤" / "곧" / "내일" / "12월 20일" */
export function untilLabel(startsAt: string, now: number = Date.now()): string {
  const t = Date.parse(startsAt)
  if (!Number.isFinite(t)) return ''
  const min = Math.round((t - now) / 60000)
  if (min <= 0) return '지금'
  if (min < 10) return '곧'
  const days = Math.round((dayStart(t) - dayStart(now)) / DAY)
  if (days === 0) {
    const h = Math.floor(min / 60)
    const m = min % 60
    return h === 0 ? `${m}분 뒤` : m === 0 ? `${h}시간 뒤` : `${h}시간 ${m}분 뒤`
  }
  if (days === 1) return '내일'
  if (days === 2) return '모레'
  const d = new Date(t)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** 맨 위 문장 — 강조할 숫자는 화면이 색을 입히도록 조각으로 돌려준다. */
export function headline(name: string, p: { total: number; done: number }): { text: string; strong?: boolean }[] {
  const who = name ? `${name}님, ` : ''
  if (p.total === 0) return [{ text: `${who}오늘 잡힌 일정이 없어요` }]
  if (p.done >= p.total) return [{ text: `${who}오늘 일정 ` }, { text: `${p.total}건`, strong: true }, { text: '을 모두 끝냈어요' }]
  if (p.done === 0) return [{ text: `${who}오늘 일정은 ` }, { text: `${p.total}건`, strong: true }, { text: '이에요' }]
  return [{ text: `${who}오늘 일정은 ` }, { text: `${p.total}건`, strong: true }, { text: '이고 지금까지 ' }, { text: `${p.done}건`, strong: true }, { text: ' 끝냈어요' }]
}
