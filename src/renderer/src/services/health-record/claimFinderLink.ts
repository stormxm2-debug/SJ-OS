/**
 * 건강기록(심평원 조회 · 하이픈 간편인증 결과 · 올린 자료 AI 판독)을 ① 보험금 발굴로 이어 주는 순수 함수.
 *
 * HealthRecordPage 는 결과 화면의 [숨은 보험금 찾기] 버튼에서 이 함수로 그 기록의 고객을 찾아
 * 보험 도구 공용 컨텍스트(insuranceHubStore)에 넣고 ① 보험금 발굴로 이동한다.
 * 고객을 잘못 붙이면 다른 고객의 진료로 분석하게 되므로, 확실할 때만 고른다(모호하면 null).
 */

export interface HealthRecordCustomerRef {
  customerId?: string | null
  customerName?: string | null
}

export interface ClaimFinderCustomerLike {
  id: string
  name?: string | null
}

const normName = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim()

/**
 * 이 건강기록이 어느 고객의 것인지 '내 고객' 목록에서 찾는다.
 *  - 기록에 연결된 고객 id 가 목록에 있으면 그것.
 *  - 없으면(이름만으로 저장된 기록) 같은 이름의 고객이 **딱 1명**일 때만 그것.
 *  - 동명이인이거나 목록에 없으면 null — ① 보험금 발굴에서 FC가 직접 고르게 둔다.
 */
export function customerForHealthRecord<T extends ClaimFinderCustomerLike>(
  record: HealthRecordCustomerRef | null | undefined,
  customers: T[] | null | undefined
): T | null {
  if (!record) return null
  const list = Array.isArray(customers) ? customers : []
  const id = String(record.customerId ?? '').trim()
  if (id) {
    const byId = list.find((c) => c.id === id)
    if (byId) return byId
  }
  const name = normName(record.customerName)
  if (!name) return null
  const same = list.filter((c) => normName(c.name) === name)
  return same.length === 1 ? same[0] : null
}
