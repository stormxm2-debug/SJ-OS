import type { CustomerRecord } from '@shared/commercial/models'
import type { Lead } from './leadService'
import { listCustomers } from './customerService'
import { listMyLeads, listAllLeads } from './leadService'

/**
 * 발신자 확인(Caller ID) — 전화가 오면 그 번호가 "내 고객"이거나 "내가 받은 DB(리드)"인지
 * 즉시 찾아준다. SJ 앱에 `?caller=<번호>`로 들어오면 CallerLookupOverlay가 이 조회를 돌려
 * 누구인지 카드로 띄운다 (저장 안 해둔 번호도 앱이 대신 식별).
 *
 * 경계는 RLS가 쥔다 — listCustomers/listMyLeads 모두 본인(+관리자) 범위만 돌려주므로,
 * 여기서는 그 결과를 번호로 매칭만 한다. 고객과 리드가 둘 다 맞으면 고객(이미 내 고객)이 우선.
 */

export type CallerMatchKind = 'customer' | 'lead' | 'none'

export interface CallerLookupResult {
  kind: CallerMatchKind
  /** 조회에 쓴 정규화 번호(숫자만). */
  normalized: string
  customer?: CustomerRecord
  lead?: Lead
}

/**
 * 한국 전화번호를 비교용 표준형(숫자만)으로 바꾼다.
 * - 비숫자 제거
 * - 국제표기 +82 / 0082 / 82… → 앞에 0 (예: +82 10-1234-5678 → 01012345678)
 */
export function normalizePhone(raw: string | null | undefined): string {
  if (!raw) return ''
  let d = String(raw).replace(/\D/g, '')
  if (d.startsWith('0082')) d = d.slice(4)
  else if (d.startsWith('82') && !d.startsWith('820')) d = d.slice(2)
  if (d && !d.startsWith('0')) d = '0' + d
  return d
}

/** 두 번호가 같은 번호인지 (표준형 완전 일치, 또는 유효한 뒷 10자리 일치). */
function samePhone(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  // 저장형에 따라 지역/부가 숫자가 붙는 경우를 위한 보수적 보완: 둘 다 10자리↑일 때 뒷 10자리 비교.
  if (a.length >= 10 && b.length >= 10) return a.slice(-10) === b.slice(-10)
  return false
}

/**
 * 번호로 발신자 식별. 내 고객 → DB(리드) 순으로 찾는다.
 * 매칭이 없으면 kind: 'none' (미등록 — 신규일 수 있음).
 *
 * allLeads=true면 전체 DB에서 찾는다 (대표·관리자·총무용). 그 외(FC·팀장)는 본인에게
 * 배정된 DB만. 어느 경우든 실제 경계는 RLS가 쥔다.
 */
export async function lookupByPhone(raw: string, opts?: { allLeads?: boolean }): Promise<CallerLookupResult> {
  const normalized = normalizePhone(raw)
  if (!normalized) return { kind: 'none', normalized: '' }

  // 고객 먼저 (이미 내 고객이면 리드보다 우선)
  try {
    const res = await listCustomers()
    if (res.ok) {
      const hit = res.customers.find((c) => samePhone(normalizePhone(c.phone), normalized))
      if (hit) return { kind: 'customer', normalized, customer: hit }
    }
  } catch {
    /* 조회 실패는 리드 조회로 넘어간다 */
  }

  // DB(리드) — 대표·관리자·총무는 전체, FC·팀장은 본인 배정분
  try {
    const res = opts?.allLeads ? await listAllLeads() : await listMyLeads()
    if (res.ok) {
      const hit = res.leads.find((l) => samePhone(normalizePhone(l.phone), normalized))
      if (hit) return { kind: 'lead', normalized, lead: hit }
    }
  } catch {
    /* 미등록으로 처리 */
  }

  return { kind: 'none', normalized }
}
