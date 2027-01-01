import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { sendRegistrationPush } from '@renderer/services/push/webPush'
import { findOpenRequest, type RegistrationHistoryItem } from '@shared/insurance/reRegistration'

/**
 * 고객등록(보험사) 요청 서비스.
 * 직원이 고객+보험사들을 골라 요청 → 관리자 전용 창에서 완료/반려 → 완료 시
 * customers.registered_insurers에 병합되고, 실시간 UPDATE 이벤트로 요청 직원에게
 * 알림이 간다. RLS: 조회=본인+관리자, 생성=본인, 처리=관리자.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 보험사 선택지 (주요 12개사 + 기타). */
export const INSURERS = [
  '삼성화재',
  '삼성생명',
  '한화생명',
  '교보생명',
  '메리츠화재',
  '현대해상',
  'DB손해보험',
  'KB손해보험',
  '흥국화재',
  '롯데손해보험',
  'NH농협손해보험',
  '라이나생명',
  '기타'
] as const

/**
 * 고객등록 체크박스 전용 — 국내 손해보험사 전체 (+기타).
 * 대표 지시(2026-11-21): 고객등록 시 손해보험사를 전부 노출한다(생명보험사 제외).
 * ⚠ 공유 목록 INSURERS(팩스·면제·인수심사·급여·연락처 정렬 등)는 건드리지 않는다.
 */
export const REGISTRATION_INSURERS = [
  '삼성화재',
  '현대해상',
  'DB손해보험',
  'KB손해보험',
  '메리츠화재',
  '한화손해보험',
  '롯데손해보험',
  '흥국화재',
  'NH농협손해보험',
  'MG손해보험',
  '하나손해보험',
  'AXA손해보험',
  '캐롯손해보험',
  '기타'
] as const

export type RegistrationStatus = 'requested' | 'done' | 'rejected'

export const REGISTRATION_STATUS_LABEL: Record<RegistrationStatus, string> = {
  requested: '대기',
  done: '완료',
  rejected: '반려'
}

export interface CustomerRegistration {
  id: string
  customerId: string
  customerName: string
  staffId: string
  staffName: string
  insurers: string[]
  status: RegistrationStatus
  note?: string
  requestedAt: string
  processedAt?: string
  /** 총무가 '확인함'을 누른 시각 — 있으면 요청자에게 '총무 확인 · 처리중'으로 보인다. */
  checkedAt?: string
  /** 동의서 팩스 접수 시각 — 있으면 'KB 승인 대기' */
  consentFaxedAt?: string
  /** KB 승인 뒤 [KB 승인됨 · 고객등록 진행]을 누른 시각 — 있으면 '고객등록 진행 대기 중'(동의서 PDF·팩스 생략) */
  registerRequestedAt?: string
  /** FC가 입력한 고객 정보 — 총무가 보험사 전산에 등록할 때 보는 값 (현재 고객 카드 기준). */
  customer?: RegistrationCustomerInfo
}

export interface RegistrationCustomerInfo {
  phone?: string
  rrn?: string
  birthDate?: string
  address?: string
  medicalHistory?: string
  job?: string
  jobGrade?: string
  heightCm?: number
  weightKg?: number
  relation?: string
  memo?: string
  source?: string
  /** 고객 정보 최종 수정 시각 — 요청 시각보다 뒤면 FC가 요청 후 정보를 고친 것. */
  updatedAt?: string
  attachmentCount: number
  attachments: { path: string; name: string; kind: 'image' | 'pdf' | 'audio' }[]
}

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}
async function uid(client: any): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession()
    return data?.session?.user?.id ?? null
  } catch {
    return null
  }
}

// staff 는 FK 이름을 명시한다 — profiles 를 가리키는 FK 가 둘(staff_id, checked_by)이라
// 'profiles(...)' 만 쓰면 PostgREST 가 모호하다며(PGRST201) 목록 전체가 실패한다.
const COLS =
  'id, customer_id, staff_id, insurers, status, note, requested_at, processed_at, checked_at, consent_faxed_at, register_requested_at, customer:customers(id, name, phone, rrn, birth_date, address, medical_history, job, job_grade, height_cm, weight_kg, relation, memo, source, attachments, updated_at), staff:profiles!customer_registrations_staff_id_fkey(id, name)'

function mapRow(r: Record<string, any>): CustomerRegistration {
  const cust = (r.customer as Record<string, any> | null) ?? null
  const staff = (r.staff as Record<string, any> | null) ?? null
  return {
    id: String(r.id),
    customerId: String(r.customer_id ?? ''),
    customerName: cust ? String(cust.name ?? '') : '',
    staffId: String(r.staff_id ?? ''),
    staffName: staff ? String(staff.name ?? '') : '',
    insurers: Array.isArray(r.insurers) ? (r.insurers as string[]) : [],
    status: (r.status as RegistrationStatus) ?? 'requested',
    note: (r.note as string | null) ?? undefined,
    requestedAt: String(r.requested_at ?? ''),
    processedAt: (r.processed_at as string | null) ?? undefined,
    checkedAt: (r.checked_at as string | null) ?? undefined,
    consentFaxedAt: (r.consent_faxed_at as string | null) ?? undefined,
    registerRequestedAt: (r.register_requested_at as string | null) ?? undefined,
    customer: cust
      ? {
          phone: (cust.phone as string | null) ?? undefined,
          rrn: (cust.rrn as string | null) ?? undefined,
          birthDate: (cust.birth_date as string | null) ?? undefined,
          address: (cust.address as string | null) ?? undefined,
          medicalHistory: (cust.medical_history as string | null) ?? undefined,
          job: (cust.job as string | null) ?? undefined,
          jobGrade: (cust.job_grade as string | null) ?? undefined,
          heightCm: cust.height_cm != null ? Number(cust.height_cm) : undefined,
          weightKg: cust.weight_kg != null ? Number(cust.weight_kg) : undefined,
          relation: (cust.relation as string | null) ?? undefined,
          memo: (cust.memo as string | null) ?? undefined,
          source: (cust.source as string | null) ?? undefined,
          updatedAt: (cust.updated_at as string | null) ?? undefined,
          attachmentCount: Array.isArray(cust.attachments) ? cust.attachments.length : 0,
          attachments: Array.isArray(cust.attachments) ? (cust.attachments as RegistrationCustomerInfo['attachments']) : []
        }
      : undefined
  }
}

/** 요청 목록 (RLS: 본인 것 / 관리자는 전체). */
export async function listRegistrations(): Promise<{ ok: boolean; items: CustomerRegistration[]; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, items: [], error: '서버 연결 후 사용할 수 있습니다.' }
  if (!(await uid(client))) return { ok: false, items: [], error: '로그인 후 사용할 수 있습니다.' }
  try {
    const { data, error } = await client
      .from('customer_registrations')
      .select(COLS)
      .order('requested_at', { ascending: false })
      .limit(200)
    if (error) return { ok: false, items: [], error: '등록 요청을 불러오지 못했습니다.' }
    return { ok: true, items: ((data as any[]) ?? []).map(mapRow) }
  } catch {
    return { ok: false, items: [], error: '등록 요청을 불러오지 못했습니다.' }
  }
}

/** 고객 1명의 등록 요청 기록(최근 것부터) — 등록일 표시와 중복 요청 확인에 쓴다. 조회 실패면 null. */
export async function listCustomerRegistrations(customerId: string): Promise<RegistrationHistoryItem[] | null> {
  const client = await getClient()
  if (!client) return null
  try {
    const { data, error } = await client
      .from('customer_registrations')
      .select('id, customer_id, insurers, status, requested_at, processed_at')
      .eq('customer_id', customerId)
      .order('requested_at', { ascending: false })
    if (error) return null
    return ((data as any[]) ?? []).map((r) => ({
      id: String(r.id),
      customerId: String(r.customer_id ?? ''),
      insurers: Array.isArray(r.insurers) ? (r.insurers as string[]) : [],
      status: String(r.status ?? ''),
      requestedAt: String(r.requested_at ?? ''),
      processedAt: (r.processed_at as string | null) ?? undefined
    }))
  } catch {
    return null
  }
}

export interface CreateRegistrationResult {
  ok: boolean
  error?: string
  id?: string
  /** 같은 보험사 요청이 이미 대기 중이라 만들지 않았을 때 — 그 요청과 겹친 보험사 */
  open?: { id: string; requestInsurers: string[]; insurers: string[] }
}

/** 지금 요청을 만드는 중인 고객 — 버튼을 빠르게 두 번 눌러도 1건만 만든다. */
const creatingFor = new Set<string>()

/**
 * 고객등록 요청 생성 (직원). 이미 등록된 보험사도 다시 요청할 수 있다(재등록 — 새 요청·새 서명).
 * 같은 보험사 요청이 아직 대기 중이면 만들지 않는다 — 동의서 팩스가 두 번 나가지 않게.
 */
export async function createRegistration(customerId: string, insurers: string[]): Promise<CreateRegistrationResult> {
  if (creatingFor.has(customerId)) return { ok: false, error: '같은 고객의 요청을 보내는 중입니다.' }
  creatingFor.add(customerId)
  try {
    return await insertRegistration(customerId, insurers)
  } finally {
    creatingFor.delete(customerId)
  }
}

async function insertRegistration(customerId: string, insurers: string[]): Promise<CreateRegistrationResult> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  if (insurers.length === 0) return { ok: false, error: '등록할 보험사를 선택해주세요.' }
  const history = await listCustomerRegistrations(customerId)
  if (!history) return { ok: false, error: '이미 보낸 요청이 있는지 확인하지 못했습니다. 잠시 후 다시 눌러 주세요.' }
  const open = findOpenRequest(history, insurers)
  if (open) {
    return {
      ok: false,
      error: `${open.insurers.join(' · ')} 요청이 이미 처리를 기다리고 있어 한 번 더 보내지 않았습니다.`,
      open: { id: open.request.id, requestInsurers: open.request.insurers, insurers: open.insurers }
    }
  }
  try {
    const { data, error } = await client
      .from('customer_registrations')
      .insert({
        customer_id: customerId,
        staff_id: me,
        insurers
      })
      .select('id')
      .single()
    if (error) return { ok: false, error: '요청 저장에 실패했습니다.' }
    const id = data?.id ? String(data.id) : ''
    if (id) void sendRegistrationPush(id, 'new')
    return { ok: true, id }
  } catch {
    return { ok: false, error: '요청 저장에 실패했습니다.' }
  }
}

/**
 * 총무 확인 표시: 대기 중인 요청을 '확인함(처리중)'으로 표시한다. 상태(대기)는 그대로.
 * 요청한 FC·팀장 화면에 '총무 확인 · 처리중'으로 보이고 실시간 알림이 간다.
 */
export async function markRegistrationsChecked(ids: string[]): Promise<{ ok: boolean; error?: string }> {
  if (ids.length === 0) return { ok: true }
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  try {
    const { error } = await client
      .from('customer_registrations')
      .update({ checked_at: new Date().toISOString(), checked_by: me })
      .in('id', ids)
      .eq('status', 'requested')
      .is('checked_at', null)
    if (error) return { ok: false, error: '확인 표시에 실패했습니다.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '확인 표시 중 오류가 발생했습니다.' }
  }
}

/**
 * 처리 되돌리기: 완료·반려를 다시 '대기'로 되돌린다(다시 처리할 수 있게).
 * 이미 고객 카드에 반영된 보험사는 그대로 남는다(지우지 않음).
 * 고객등록 진행 요청(register_requested_at)도 지운다 — 되돌리기만으로 워커가 같은 고객을 다시
 * 등록하지 않게, 필요하면 [KB 승인됨 · 고객등록 진행]을 다시 누르게 한다.
 */
export async function reopenRegistration(reg: CustomerRegistration): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client
      .from('customer_registrations')
      .update({ status: 'requested', processed_at: null, processed_by: null, register_requested_at: null })
      .eq('id', reg.id)
    if (error) return { ok: false, error: '되돌리기에 실패했습니다.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '되돌리기 중 오류가 발생했습니다.' }
  }
}

/**
 * 총무 메모 저장 (상태는 그대로 — 대기·완료·반려 모두 가능). 저장되면 UPDATE 이벤트가 요청 FC 본인에게
 * "총무 메모 도착" 알림으로 전달되어, FC가 다시 연락을 받을 수 있다.
 */
export async function saveRegistrationNote(reg: CustomerRegistration, note: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const text = note.trim()
  if (!text) return { ok: false, error: '메모 내용을 입력해주세요.' }
  try {
    const { error } = await client.from('customer_registrations').update({ note: text }).eq('id', reg.id)
    if (error) return { ok: false, error: '메모 저장에 실패했습니다.' }
    void sendRegistrationPush(reg.id, 'memo')
    return { ok: true }
  } catch {
    return { ok: false, error: '메모 저장 중 오류가 발생했습니다.' }
  }
}

/**
 * KB 팩스 승인 후 고객등록(registerOnly) 진행 요청 — register_requested_at 기록.
 * 승인 대기(consent_faxed_at)가 있는 '대기' 요청에만, 요청자 본인 또는 대표·관리자·총무가 남긴다.
 * 이미 요청된 요청이면 시각을 바꾸지 않는다(DB 함수가 coalesce — 다시 요청·취소로 덮어쓰지 못함).
 */
export async function requestRegistrationAfterFax(registrationId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
    const { data, error } = await client.rpc('registration_worker_mark_register_requested', {
      p_registration_id: registrationId
    })
    if (error) {
      const code = String(error.code ?? '')
      const msg = String(error.message ?? '')
      if (code === 'PGRST202' || code === '42883' || /could not find the function|does not exist/i.test(msg)) {
        return {
          ok: false,
          error:
            '고객등록 진행 요청을 저장하지 못했습니다 — 운영 DB에 supabase/migrations/20261225_kb_register_requested_at.sql 마이그레이션을 먼저 적용해 주세요.'
        }
      }
      if (code === '42501') {
        return { ok: false, error: '이 계정으로는 고객등록 진행을 요청할 수 없습니다(요청자 본인 또는 대표·관리자·총무만).' }
      }
      return { ok: false, error: '고객등록 진행 요청을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
    }
    if (data === true) return { ok: true }
    return {
      ok: false,
      error: '이 요청은 지금 고객등록을 진행할 수 없습니다 — 팩스 접수(승인 대기) 상태이고 아직 대기 중인지 새로고침 후 확인해 주세요.'
    }
  } catch {
    return { ok: false, error: '고객등록 진행 요청 중 오류가 발생했습니다.' }
  }
}

/**
 * 이미 진행 요청한 건을 PC 워커가 멈췄을 때(멈춤 메모) 다시 진행 요청 — register_requested_at 을 새 시각으로 바꾼다.
 * 워커는 시각이 달라진 요청을 새 요청으로 보고 바로 한 번 시도한다. 팩스는 다시 보내지 않는다.
 * 화면에서 본 시각(previousRequestedAt) 그대로일 때만 바꾼다 — 다른 사람이 먼저 다시 요청했거나 완료된 건은 0행.
 * 대표·관리자·총무만 가능하다(RLS cust_reg_update_admin · cust_reg_backoffice_update).
 */
export async function requestRegistrationRetry(
  registrationId: string,
  previousRequestedAt: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
    const { data, error } = await client
      .from('customer_registrations')
      .update({ register_requested_at: new Date().toISOString() })
      .eq('id', registrationId)
      .eq('status', 'requested')
      .eq('register_requested_at', previousRequestedAt)
      .is('kb_registered_at', null)
      .select('id')
    if (error) return { ok: false, error: '고객등록 진행 요청을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
    if (Array.isArray(data) && data.length > 0) return { ok: true }
    return { ok: false, error: '그사이 요청 상태가 바뀌었습니다. 새로고침 후 다시 확인해 주세요.' }
  } catch {
    return { ok: false, error: '고객등록 진행 요청 중 오류가 발생했습니다.' }
  }
}

/**
 * 동의서 팩스를 **직접(수동) 이미 보낸** KB 요청을 'KB 승인 대기'로 표시하고 고객등록(registerOnly)만 진행 요청한다.
 *  · consent_faxed_at 이 비어 있는 '대기(requested)' 요청 전용 — 팩스는 다시 보내지 않는다.
 *  · 1순위: 표 UPDATE 한 번으로 consent_faxed_at + register_requested_at 기록
 *    (대표·관리자·총무는 기존 RLS cust_reg_update_admin · cust_reg_backoffice_update 로 허용).
 *  · 2순위 폴백: 표 UPDATE 가 0행이면(요청자 본인 계정 등) 기존 SECURITY DEFINER RPC 두 개로 이어 간다
 *    (registration_worker_mark_faxed → registration_worker_mark_register_requested).
 *    두 값이 모두 있어야 PC 워커가 registerOnly(동의서 PDF·팩스 생략)로 집는다.
 */
export async function requestKbRegisterAfterManualFax(registrationId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
    const nowIso = new Date().toISOString()
    // 1) 한 번의 표 UPDATE — consent_faxed_at 이 비어 있는 대기 요청에만(이미 팩스 접수된 건 건드리지 않는다).
    const { data, error } = await client
      .from('customer_registrations')
      .update({ consent_faxed_at: nowIso, register_requested_at: nowIso })
      .eq('id', registrationId)
      .eq('status', 'requested')
      .is('consent_faxed_at', null)
      .is('register_requested_at', null)
      .select('id')
    if (!error && Array.isArray(data) && data.length > 0) return { ok: true }
    const code = String(error?.code ?? '')
    if (code === '42703') {
      return {
        ok: false,
        error:
          '고객등록 진행 요청을 저장하지 못했습니다 — 운영 DB에 supabase/migrations/20261225_kb_register_requested_at.sql 마이그레이션을 먼저 적용해 주세요.'
      }
    }
    // 2) 폴백 — RLS 로 0행이거나 상태가 막 바뀐 경우, 기존 RPC 로 이어 간다.
    let faxedViaRpc: boolean | null = null
    let faxedRpcMissing = false
    try {
      const r = await client.rpc('registration_worker_mark_faxed', { p_registration_id: registrationId })
      const rErr = r?.error
      if (!rErr) {
        faxedViaRpc = r?.data === true
      } else if (String(rErr.code ?? '') === '42501') {
        return { ok: false, error: '이 계정으로는 고객등록 진행을 요청할 수 없습니다(요청자 본인 또는 대표·관리자·총무만).' }
      } else if (
        String(rErr.code ?? '') === 'PGRST202' ||
        String(rErr.code ?? '') === '42883' ||
        /could not find the function|does not exist/i.test(String(rErr.message ?? ''))
      ) {
        faxedRpcMissing = true
      }
    } catch {
      faxedRpcMissing = true
    }
    const res = await requestRegistrationAfterFax(registrationId)
    if (res.ok) return { ok: true }
    // 진행 요청 RPC 자체가 없으면(마이그레이션 미적용) 그 안내를 그대로 보여 준다.
    if (/20261225_kb_register_requested_at\.sql/.test(String(res.error ?? ''))) return res
    if (faxedViaRpc === false || faxedRpcMissing) {
      return {
        ok: false,
        error: '이 요청은 지금 고객등록을 진행할 수 없습니다 — 대기 중인 KB 요청인지 새로고침 후 확인해 주세요.'
      }
    }
    return { ok: false, error: res.error ?? '고객등록 진행 요청을 저장하지 못했습니다.' }
  } catch {
    return { ok: false, error: '고객등록 진행 요청 중 오류가 발생했습니다.' }
  }
}

/**
 * 관리자 처리: 완료 시 고객의 registered_insurers에 병합(중복 제거) 후 상태 갱신.
 * 반려 시 상태만. UPDATE 이벤트가 요청 직원에게 실시간 알림으로 전달된다.
 */
export async function processRegistration(
  reg: CustomerRegistration,
  action: 'done' | 'rejected',
  note?: string
): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  try {
    if (action === 'done') {
      const { data: cust } = await client.from('customers').select('registered_insurers').eq('id', reg.customerId).maybeSingle()
      const existing: string[] = Array.isArray(cust?.registered_insurers) ? cust.registered_insurers : []
      const merged = [...new Set([...existing, ...reg.insurers])]
      const { error: cErr } = await client.from('customers').update({ registered_insurers: merged, updated_at: new Date().toISOString() }).eq('id', reg.customerId)
      if (cErr) return { ok: false, error: '고객 보험사 반영에 실패했습니다.' }
    }
    const { error } = await client
      .from('customer_registrations')
      // 처리 메모를 따로 넘긴 경우에만 덮어쓴다 — 기존 총무 메모가 완료/반려 시 지워지지 않게.
      .update({
        status: action,
        ...(note?.trim() ? { note: note.trim() } : {}),
        processed_at: new Date().toISOString(),
        processed_by: me
      })
      .eq('id', reg.id)
    if (error) return { ok: false, error: '처리 상태 저장에 실패했습니다.' }
    void sendRegistrationPush(reg.id, action)
    return { ok: true }
  } catch {
    return { ok: false, error: '처리 중 오류가 발생했습니다.' }
  }
}
