import { normalizeInsurerName } from './insurerName'

/**
 * 재고객등록 규칙 — 보험사 고객등록은 유효기간이 있어, 이미 등록된 고객도 동의서부터 다시 등록할 수 있다.
 * 화면·서비스가 같이 쓰는 순수 함수만 둔다(DB·화면 의존 없음).
 */

/** 판단에 쓰는 최소 값 — CustomerRegistration 이 그대로 들어간다. */
export interface RegistrationHistoryItem {
  id: string
  customerId: string
  insurers: string[]
  status: string
  requestedAt: string
  processedAt?: string
}

/** 같은 보험사인지 — 표기가 달라도(KB손보·KB손해보험) 같은 회사로 본다. */
export function isSameInsurerName(a: string, b: string): boolean {
  const ka = normalizeInsurerName(a) || a.trim()
  const kb = normalizeInsurerName(b) || b.trim()
  return ka !== '' && ka === kb
}

const includesInsurer = (list: readonly string[], name: string): boolean => list.some((x) => isSameInsurerName(x, name))

/** 이 보험사에 마지막으로 등록을 마친 시각(ISO). 기록이 없으면 undefined. */
export function lastRegisteredAt(history: readonly RegistrationHistoryItem[], insurer: string): string | undefined {
  let last: string | undefined
  for (const h of history) {
    if (h.status !== 'done' || !h.processedAt || !includesInsurer(h.insurers, insurer)) continue
    if (!last || Date.parse(h.processedAt) > Date.parse(last)) last = h.processedAt
  }
  return last
}

/** 같은 고객·같은 보험사로 아직 처리를 기다리는 요청 — 있으면 새 요청을 만들지 않는다(동의서 팩스 두 번 방지). */
export function findOpenRequest<T extends RegistrationHistoryItem>(
  history: readonly T[],
  insurers: readonly string[]
): { request: T; insurers: string[] } | undefined {
  for (const h of history) {
    if (h.status !== 'requested') continue
    const same = insurers.filter((i) => includesInsurer(h.insurers, i))
    if (same.length > 0) return { request: h, insurers: same }
  }
  return undefined
}

/** 이 요청에서 '재등록'인 보험사 — 같은 고객이 이 요청보다 먼저 등록을 마친 적이 있는 곳. */
export function reRegisteredInsurers(reg: RegistrationHistoryItem, all: readonly RegistrationHistoryItem[]): string[] {
  const at = Date.parse(reg.requestedAt)
  return reg.insurers.filter((ins) =>
    all.some(
      (o) =>
        o.id !== reg.id &&
        o.customerId === reg.customerId &&
        o.status === 'done' &&
        Date.parse(o.processedAt ?? '') <= at &&
        includesInsurer(o.insurers, ins)
    )
  )
}

/** 주민번호 13자리가 같은 고객 — 이미 있는 고객을 새로 또 만들지 않게 찾는다. */
export function findCustomerByRrn<T extends { id: string; rrn?: string }>(customers: readonly T[], rrn?: string): T | undefined {
  const digits = (rrn ?? '').replace(/\D/g, '')
  if (digits.length !== 13) return undefined
  return customers.find((c) => (c.rrn ?? '').replace(/\D/g, '') === digits)
}
