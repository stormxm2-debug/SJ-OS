import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { REGISTRATION_WORKER_SLOT_PREFIX } from './registrationWorkerStatus'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 로그인한 직원 본인의 PC 워커 표시 한 줄을 읽는다 — app_settings `registration_worker_slot:<staff_id>`.
 * RLS: 재직 직원은 본인 키를 SELECT 할 수 있다(20261224_kb_worker_per_staff.sql).
 * 읽기 실패(미연결·네트워크·권한)는 ok:false 로 알리고, 값이 없으면 ok:true · raw:null.
 */
export async function fetchRegistrationWorkerSlot(staffId: string): Promise<{ ok: boolean; raw: string | null }> {
  const id = String(staffId ?? '').trim()
  if (!id) return { ok: false, raw: null }
  await initSupabaseClient()
  const client = (getSupabaseClient() as any) ?? null
  if (!client) return { ok: false, raw: null }
  try {
    const { data, error } = await client
      .from('app_settings')
      .select('value')
      .eq('key', `${REGISTRATION_WORKER_SLOT_PREFIX}:${id}`)
      .maybeSingle()
    if (error) return { ok: false, raw: null }
    return { ok: true, raw: (data?.value as string | null) ?? null }
  } catch {
    return { ok: false, raw: null }
  }
}
