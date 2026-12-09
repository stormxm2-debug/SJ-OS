import { getSupabaseClient, initSupabaseClient } from './supabaseClient'

/**
 * 화면 표시용 임시 override (데모·발표용). 실데이터는 그대로 두고 '보이는 값'만 잠깐 바꾼다.
 * until 이 지나면 null 을 돌려줘 자동으로 원래 값으로 복구된다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

/** 만료 전이면 override 숫자값, 아니면 null. */
export async function getNumberOverride(key: string): Promise<number | null> {
  const c = await getClient()
  if (!c) return null
  try {
    const { data, error } = await c.from('display_overrides').select('num_value, until').eq('key', key).maybeSingle()
    if (error || !data) return null
    const until = Date.parse(String(data.until ?? ''))
    if (!Number.isFinite(until) || until <= Date.now()) return null
    const n = Number(data.num_value)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

/** 이번 달 회사 매출 표시 override (원). */
export function getCompanyRevenueOverride(): Promise<number | null> {
  return getNumberOverride('company_revenue_month')
}
