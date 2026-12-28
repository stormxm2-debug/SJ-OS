import { getSupabaseClient, initSupabaseClient } from '../commercial/supabaseClient'
import {
  effectiveHandoffStatus,
  hubDateKey,
  hubPayloadFromServerResponse,
  hubServerReasonMessage,
  isValidHubToken,
  kstDateKeyToIsoEnd,
  linkProblem,
  maskDisplayName,
  normalizeHubItems,
  sanitizeCompletedEvidence,
  type HubItemKey,
  type HubItemState,
  type HubPayload,
  type HubTrackerEntry,
  type ServerHubRow
} from './customerRequestHub'

/**
 * 고객 '내 요청 한 장' 서버 동기화 (customer_request_hubs · customer_request_hub_items).
 *
 * 원칙 — "SQL 이 아직 없어도 운영이 깨지면 안 된다":
 *  - 표/RPC 가 없다는 응답(42P01 · PGRST205 · PGRST202 · 404 · schema cache)은 'local' 로 분류해
 *    호출부가 기존 localStorage 저장(기기 저장(임시))으로 조용히 폴백한다. 오류 배너·HTTP 400 안내를 띄우지 않는다.
 *  - 이 파일의 함수는 모두 던지지 않는다(결과 객체로 돌려준다).
 *  - 공개 조회(get_customer_request_hub)·항목 접수(ack_customer_request_hub_item)는 로그인 없이(anon)
 *    SECURITY DEFINER RPC 로만 호출한다 — 표에는 anon 이 직접 접근하지 못한다.
 *  - 저장하는 개인정보는 가린 표시 이름(김○수) · 담당 표시명 · 기존 공개링크(불투명 r·t)뿐이다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type HubServerState = 'server' | 'local'
export type HubSyncFailReason = 'local' | 'no-session' | 'not-configured' | 'error'
export type HubSyncResult<T> = { ok: true; data: T } | { ok: false; reason: HubSyncFailReason; message?: string }

export interface AssignableStaff {
  id: string
  name: string
  role?: string
}

/** 표/함수가 아직 없다는 오류인지 — 그렇다면 조용히 localStorage 폴백. */
export function isHubSchemaMissing(error: unknown): boolean {
  if (!error) return false
  const e = error as { code?: unknown; message?: unknown; details?: unknown; status?: unknown }
  const code = String(e.code ?? '')
  const msg = `${String(e.message ?? '')} ${String(e.details ?? '')}`
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST202' || code === '404' || e.status === 404) return true
  return /could not find the table|could not find the function|could not find the schema|relation .+ does not exist|function .+ does not exist|schema cache/i.test(msg)
}

function fail<T>(reason: HubSyncFailReason, message?: string): HubSyncResult<T> {
  return { ok: false, reason, ...(message ? { message } : {}) }
}

function failFromError<T>(error: unknown, message = '서버 동기화에 실패했습니다.'): HubSyncResult<T> {
  if (isHubSchemaMissing(error)) return fail<T>('local', '기기 저장(임시)으로 동작합니다.')
  return fail<T>('error', message)
}

async function staffClient(): Promise<any | null> {
  try {
    await initSupabaseClient()
    return (getSupabaseClient() as any) ?? null
  } catch {
    return null
  }
}

/** 공개 링크 전용 클라이언트(데모 기기에서도 실제 서버를 찾는다 — HiraUploadPage 와 같은 경로). */
async function publicClient(): Promise<any | null> {
  try {
    const c = (await initSupabaseClient({ ignoreDemo: true })) as any | null
    return c ?? (getSupabaseClient() as any) ?? null
  } catch {
    return null
  }
}

async function sessionUserId(c: any): Promise<string | null> {
  try {
    if (!c?.auth?.getSession) return null
    const { data } = await c.auth.getSession()
    return data?.session?.user?.id ?? null
  } catch {
    return null
  }
}

/** 현재 로그인한 직원 id (세션 없으면 null). */
export async function currentStaffId(): Promise<string | null> {
  const c = await staffClient()
  if (!c) return null
  return sessionUserId(c)
}

/**
 * 서버 표가 준비됐는지 조용히 확인한다 — 'server' 면 동기화, 'local' 이면 기기 저장(임시).
 * 어떤 오류가 나도 'local' 로 돌려준다(화면에 오류를 띄우지 않는다).
 */
export async function probeHubServer(): Promise<HubServerState> {
  const c = await staffClient()
  if (!c) return 'local'
  try {
    if (!(await sessionUserId(c))) return 'local'
    const { error } = await c.from('customer_request_hubs').select('id').limit(1)
    return error ? 'local' : 'server'
  } catch {
    return 'local'
  }
}

const HUB_SELECT =
  'id, token, display_name, fc_label, created_at, updated_at, assignee_staff_id, due_at, handoff_status, completed_evidence, expires_at, revoked_at, customer_request_hub_items(item_key, state, url)'

/** 내가 볼 수 있는 서버 허브 목록(항목 포함). RLS 로 작성자·담당자·대표·관리자·총무 범위만. */
export async function fetchServerHubs(): Promise<HubSyncResult<ServerHubRow[]>> {
  const c = await staffClient()
  if (!c) return fail<ServerHubRow[]>('not-configured')
  if (!(await sessionUserId(c))) return fail<ServerHubRow[]>('no-session')
  try {
    const { data, error } = await c
      .from('customer_request_hubs')
      .select(HUB_SELECT)
      .order('created_at', { ascending: false })
      .limit(50)
    if (error) return failFromError<ServerHubRow[]>(error, '서버 요청 목록을 불러오지 못했습니다.')
    return { ok: true, data: Array.isArray(data) ? (data as ServerHubRow[]) : [] }
  } catch {
    return fail<ServerHubRow[]>('error', '서버 요청 목록을 불러오지 못했습니다.')
  }
}

/** 프로필 uuid 모양인지 — 데모 계정 id(u-kim 등)는 서버 담당자 외래키로 보내지 않는다. */
export function isStaffUuid(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
}

/** 기록 한 건을 customer_request_hubs 컬럼 값으로 바꾼다(이름은 한 번 더 가린다). */
export function hubColumnsForEntry(entry: HubTrackerEntry, todayKey: string = hubDateKey()): Record<string, unknown> {
  const evidence = sanitizeCompletedEvidence(entry.completedEvidence ?? '')
  return {
    display_name: maskDisplayName(entry.name ?? ''),
    fc_label: (entry.fc ?? '').replace(/[0-9]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || '담당 설계사',
    assignee_staff_id: isStaffUuid(entry.assigneeStaffId) ? entry.assigneeStaffId : null,
    due_at: kstDateKeyToIsoEnd(entry.dueAt) ?? null,
    handoff_status: effectiveHandoffStatus(entry, todayKey),
    completed_evidence: evidence || null
  }
}

/** 기록 항목을 customer_request_hub_items 행으로 — 개인정보 링크는 linkProblem 검사를 통과한 것만. */
export function itemRowsForEntry(entry: HubTrackerEntry, hubId: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const it of normalizeHubItems(entry.items)) {
    const url = it.url && !linkProblem(it.url) ? it.url : undefined
    if (it.key === 'hira' && !url) continue
    out.push({ hub_id: hubId, item_key: it.key, state: it.state, url: url ?? null })
  }
  return out
}

/** 새 허브를 서버에 만든다 — 토큰은 서버 기본값(무작위 64 hex)으로만 만들어진다. */
export async function createServerHub(entry: HubTrackerEntry): Promise<HubSyncResult<{ id: string; token: string }>> {
  const c = await staffClient()
  if (!c) return fail<{ id: string; token: string }>('not-configured')
  if (!(await sessionUserId(c))) return fail<{ id: string; token: string }>('no-session')
  try {
    const { data: hub, error: hubErr } = await c
      .from('customer_request_hubs')
      .insert(hubColumnsForEntry(entry))
      .select('id, token')
      .single()
    if (hubErr) return failFromError<{ id: string; token: string }>(hubErr, '서버에 요청을 저장하지 못했습니다.')
    const id = String(hub?.id ?? '')
    const token = String(hub?.token ?? '')
    if (!id || !isValidHubToken(token)) return fail<{ id: string; token: string }>('error', '서버가 유효한 토큰을 돌려주지 않았습니다.')

    const rows = itemRowsForEntry(entry, id)
    if (rows.length > 0) {
      const { error: itemErr } = await c.from('customer_request_hub_items').insert(rows)
      if (itemErr) {
        // 항목이 안 들어간 빈 허브는 남기지 않는다(정리 실패는 무시).
        try {
          await c.from('customer_request_hubs').delete().eq('id', id)
        } catch {
          /* ignore cleanup failure */
        }
        return failFromError<{ id: string; token: string }>(itemErr, '서버에 요청 항목을 저장하지 못했습니다.')
      }
    }
    return { ok: true, data: { id, token } }
  } catch {
    return fail<{ id: string; token: string }>('error', '서버에 요청을 저장하지 못했습니다.')
  }
}

/** 이미 서버에 있는 허브의 책임성·항목 상태를 맞춘다. */
export async function updateServerHub(entry: HubTrackerEntry): Promise<HubSyncResult<{ id: string; token?: string }>> {
  const c = await staffClient()
  if (!c) return fail<{ id: string; token?: string }>('not-configured')
  if (!(await sessionUserId(c))) return fail<{ id: string; token?: string }>('no-session')
  if (!entry.serverId) return fail<{ id: string; token?: string }>('error', '서버 허브 id 가 없습니다.')
  try {
    const { data: hub, error: hubErr } = await c
      .from('customer_request_hubs')
      .update(hubColumnsForEntry(entry))
      .eq('id', entry.serverId)
      .select('id, token')
      .single()
    if (hubErr) return failFromError<{ id: string; token?: string }>(hubErr, '서버 요청을 수정하지 못했습니다.')
    if (!hub) return fail<{ id: string; token?: string }>('error', '서버에서 요청을 찾지 못했습니다.')

    const rows = itemRowsForEntry(entry, entry.serverId)
    if (rows.length > 0) {
      const { error: itemErr } = await c.from('customer_request_hub_items').upsert(rows, { onConflict: 'hub_id,item_key' })
      if (itemErr) return failFromError<{ id: string; token?: string }>(itemErr, '서버 요청 항목을 수정하지 못했습니다.')
    }
    return { ok: true, data: { id: String(hub.id ?? entry.serverId), ...(isValidHubToken(hub.token) ? { token: hub.token } : {}) } }
  } catch {
    return fail<{ id: string; token?: string }>('error', '서버 요청을 수정하지 못했습니다.')
  }
}

/** 기록 한 건을 서버에 밀어 넣는다 — serverId 가 있으면 수정, 없으면 새로 만든다. */
export async function syncEntryToServer(entry: HubTrackerEntry): Promise<HubSyncResult<{ serverId: string; serverToken?: string }>> {
  if (entry.serverId) {
    const res = await updateServerHub(entry)
    if (!res.ok) return res
    return { ok: true, data: { serverId: res.data.id, ...(res.data.token ? { serverToken: res.data.token } : {}) } }
  }
  const res = await createServerHub(entry)
  if (!res.ok) return res
  return { ok: true, data: { serverId: res.data.id, serverToken: res.data.token } }
}

/** 링크 폐기 — revoked_at 을 서버 시각으로 남긴다. 폐기 뒤에는 공개 RPC 가 이유 'revoked' 로 거절한다. */
export async function revokeServerHub(entry: Pick<HubTrackerEntry, 'serverId'>): Promise<HubSyncResult<{ revokedAt: string }>> {
  const c = await staffClient()
  if (!c) return fail<{ revokedAt: string }>('not-configured')
  if (!(await sessionUserId(c))) return fail<{ revokedAt: string }>('no-session')
  if (!entry.serverId) return fail<{ revokedAt: string }>('error', '서버 허브 id 가 없습니다.')
  try {
    const { data, error } = await c
      .from('customer_request_hubs')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', entry.serverId)
      .select('revoked_at')
      .single()
    if (error) return failFromError<{ revokedAt: string }>(error, '서버 링크를 폐기하지 못했습니다.')
    return { ok: true, data: { revokedAt: String(data?.revoked_at ?? new Date().toISOString()) } }
  } catch {
    return fail<{ revokedAt: string }>('error', '서버 링크를 폐기하지 못했습니다.')
  }
}

/**
 * 고객 공개 화면용 — 유효한(만료·폐기 전) 토큰으로 최소 반환만 읽는다.
 * 로그인 없이 anon RPC(get_customer_request_hub)로 부른다. 어떤 오류도 던지지 않는다.
 */
export async function loadHubServerPublic(token: string): Promise<{ payload: HubPayload | null; error: string | null }> {
  if (!isValidHubToken(token)) return { payload: null, error: hubServerReasonMessage('invalid') }
  const c = await publicClient()
  if (!c) return { payload: null, error: hubServerReasonMessage('unavailable') }
  try {
    const { data, error } = await c.rpc('get_customer_request_hub', { p_token: token })
    if (error) return { payload: null, error: hubServerReasonMessage('unavailable') }
    return hubPayloadFromServerResponse(token, data)
  } catch {
    return { payload: null, error: hubServerReasonMessage('unavailable') }
  }
}

/** 고객이 항목을 눌렀을 때 서버에도 '접수됨'(todo → received)을 남긴다 — 실패해도 기기 저장은 유지. */
export async function ackHubItemServer(
  token: string,
  key: HubItemKey
): Promise<{ ok: boolean; state?: HubItemState; reason?: string }> {
  if (!isValidHubToken(token)) return { ok: false, reason: 'invalid' }
  const c = await publicClient()
  if (!c?.rpc) return { ok: false, reason: 'unavailable' }
  try {
    const { data, error } = await c.rpc('ack_customer_request_hub_item', { p_token: token, p_item_key: key })
    if (error || !data || typeof data !== 'object') return { ok: false, reason: 'unavailable' }
    const r = data as Record<string, unknown>
    if (r.ok !== true) return { ok: false, reason: typeof r.reason === 'string' ? r.reason : 'invalid' }
    const state = r.state === 'done' || r.state === 'received' || r.state === 'todo' ? r.state : undefined
    return { ok: true, ...(state ? { state } : {}) }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

/** 담당자 고르기용 재직 직원 목록 — 실패하면 빈 목록(화면은 '담당 설계사' 표시만). */
export async function listAssignableStaff(): Promise<AssignableStaff[]> {
  const c = await staffClient()
  if (!c) return []
  try {
    const { data, error } = await c.from('profiles').select('id, name, role, status').order('name', { ascending: true }).limit(200)
    if (error || !Array.isArray(data)) return []
    return data
      .filter((p: any) => p && typeof p.id === 'string' && p.id && String(p.status ?? 'active') === 'active')
      .map((p: any) => ({
        id: String(p.id),
        name: String(p.name ?? '').trim().replace(/[0-9]/g, '').slice(0, 30) || '직원',
        ...(typeof p.role === 'string' ? { role: p.role } : {})
      }))
  } catch {
    return []
  }
}
