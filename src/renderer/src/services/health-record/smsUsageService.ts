import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import {
  isSmsUsageTableMissing,
  SMS_USAGE_TABLE,
  smsMonthRangeKst,
  type SmsUsageLedgerRow
} from '@shared/insurance/smsUsage'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 회원별 SMS/LMS 사용량 원장(staff_sms_usage_logs) 조회.
 *
 * - 대표·관리자·총무: RLS 가 전 직원 행을 돌려준다(월 범위 = 한국 시간 그 달).
 * - 그 외 직원: RLS 가 자기 행만 돌려주며, 여기서도 staff_id = 본인 조건을 한 번 더 건다(mine).
 * - 표가 아직 없으면(미적용 SQL · 42P01 / PGRST205) configured:false 를 조용히 돌려준다 — HTTP 400 배너 없음.
 * - 다른 오류도 던지지 않고 친절한 error 문자열로 돌려준다.
 */

export interface SmsUsageQueryResult {
  configured: boolean
  rows: SmsUsageLedgerRow[]
  names: Record<string, string>
  error?: string
}

async function currentUid(client: any): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession()
    return data?.session?.user?.id ?? null
  } catch {
    return null
  }
}

async function fetchNames(client: any, rows: SmsUsageLedgerRow[]): Promise<Record<string, string>> {
  const ids = [...new Set(rows.map((r) => String(r?.staff_id ?? '').trim()).filter(Boolean))]
  if (ids.length === 0) return {}
  try {
    const { data, error } = await client.from('profiles').select('id, name').in('id', ids)
    if (error) return {}
    const out: Record<string, string> = {}
    for (const p of (data ?? []) as Record<string, unknown>[]) {
      const id = String(p.id ?? '').trim()
      if (id) out[id] = String(p.name ?? '').trim()
    }
    return out
  } catch {
    return {}
  }
}

export async function listStaffSmsUsage(month: string, opts: { mine?: boolean } = {}): Promise<SmsUsageQueryResult> {
  const range = smsMonthRangeKst(month)
  if (!range) return { configured: true, rows: [], names: {}, error: '조회할 달을 확인해 주세요.' }
  await initSupabaseClient()
  const client = getSupabaseClient() as any
  if (!client) return { configured: false, rows: [], names: {} }

  try {
    let q = client
      .from(SMS_USAGE_TABLE)
      .select('staff_id, msg_type, unit_cost, created_at')
      .gte('created_at', range.startIso)
      .lt('created_at', range.endIso)
    if (opts.mine) {
      const uid = await currentUid(client)
      if (!uid) return { configured: true, rows: [], names: {}, error: '로그인 정보를 확인하지 못했습니다.' }
      q = q.eq('staff_id', uid)
    }
    const { data, error } = await q.order('created_at', { ascending: false }).limit(50000)
    if (error) {
      if (isSmsUsageTableMissing(error)) return { configured: false, rows: [], names: {} }
      return { configured: true, rows: [], names: {}, error: '문자 사용량을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' }
    }
    const rows = (Array.isArray(data) ? data : []) as SmsUsageLedgerRow[]
    const names = await fetchNames(client, rows)
    return { configured: true, rows, names }
  } catch {
    return { configured: true, rows: [], names: {}, error: '문자 사용량을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  }
}
