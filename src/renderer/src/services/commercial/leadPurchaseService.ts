import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import type { Lead } from './leadService'

/**
 * FC별 DB 구매 기록 — 매달 몇 건 샀는지(구매) · 그달 받은(배정) 건수 · 남은 건수.
 * 입력·삭제: 대표·관리자·총무 / 보기: FC는 본인 것만 (RLS).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface LeadPurchase {
  id: string
  fcId: string
  month: string // YYYY-MM
  qty: number
  vendor: string | null
  memo: string | null
  createdAt: string
}

async function client(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

export function thisMonth(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export async function listPurchases(month: string, fcId?: string): Promise<LeadPurchase[]> {
  const c = await client()
  if (!c) return []
  let q = c.from('lead_purchases').select('id, fc_id, month, qty, vendor, memo, created_at').eq('month', `${month}-01`).order('created_at', { ascending: false })
  if (fcId) q = q.eq('fc_id', fcId)
  const { data, error } = await q
  if (error) return []
  return ((data as any[]) ?? []).map((r) => ({
    id: String(r.id),
    fcId: String(r.fc_id),
    month: String(r.month).slice(0, 7),
    qty: Number(r.qty ?? 0),
    vendor: r.vendor ?? null,
    memo: r.memo ?? null,
    createdAt: String(r.created_at ?? '')
  }))
}

export async function addPurchase(input: { fcId: string; month: string; qty: number; vendor?: string | null; memo?: string | null }): Promise<{ ok: boolean; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const qty = Math.round(input.qty)
  if (!input.fcId || !(qty > 0)) return { ok: false, error: 'FC와 구매 건수를 입력해 주세요.' }
  const { error } = await c.from('lead_purchases').insert({
    fc_id: input.fcId,
    month: `${input.month}-01`,
    qty,
    vendor: input.vendor?.trim() || null,
    memo: input.memo?.trim() || null
  })
  if (error) return { ok: false, error: '구매 기록 저장에 실패했습니다(권한 확인).' }
  return { ok: true }
}

export async function deletePurchase(id: string): Promise<{ ok: boolean; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { error } = await c.from('lead_purchases').delete().eq('id', id)
  if (error) return { ok: false, error: '삭제에 실패했습니다.' }
  return { ok: true }
}

export interface PurchaseBalance {
  bought: number
  received: number
  remaining: number
}

/**
 * FC별 이번 달 잔량 — 구매 합계 − 그달 배정받은 DB 수.
 * vendor 를 주면 그 업체 구매·DB만 센다(업체 미기재 구매는 '전체'에서만 셈).
 */
export function purchaseBalances(purchases: LeadPurchase[], leads: Lead[], month: string, vendor?: string, vendorOf?: (l: Lead) => string): Map<string, PurchaseBalance> {
  const m = new Map<string, PurchaseBalance>()
  const get = (id: string): PurchaseBalance => m.get(id) ?? { bought: 0, received: 0, remaining: 0 }
  for (const p of purchases) {
    if (p.month !== month) continue
    if (vendor && (p.vendor ?? '') !== vendor) continue
    const b = get(p.fcId)
    b.bought += p.qty
    m.set(p.fcId, b)
  }
  for (const l of leads) {
    if (!l.assignedFcId || !l.assignedAt) continue
    if (thisMonth(new Date(l.assignedAt)) !== month) continue // 한국 시간 기준 달
    if (vendor && vendorOf && vendorOf(l) !== vendor) continue
    const b = get(l.assignedFcId)
    b.received += 1
    m.set(l.assignedFcId, b)
  }
  for (const b of m.values()) b.remaining = b.bought - b.received
  return m
}
