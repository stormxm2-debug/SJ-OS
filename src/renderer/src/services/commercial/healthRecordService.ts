import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from './supabaseClient'

/**
 * 고객 건강기록(공단·심평원) 조회 — health-record-fetch 엣지 함수 클라이언트.
 *
 * 흐름: start(간편인증 요청) → 고객이 휴대폰에서 승인 → confirm(결과 조회).
 * CODEF 키·상품 URL 은 서버 시크릿에만 있다. 민감 의료정보는 저장 시 RLS(health_record_requests)로만.
 */

export type HealthStatus = 'draft' | 'awaiting_customer' | 'awaiting_auth' | 'consented' | 'fetching' | 'completed' | 'failed' | 'expired'

export interface TwoWayInfo {
  jobIndex: number
  threadIndex: number
  jti: string
  twoWayTimestamp: number
}

export interface HealthRecordRequest {
  id: string
  customerId: string | null
  customerName: string | null
  product: string
  status: HealthStatus
  createdAt: string
  staffId?: string | null // 요청한 직원(FC) id
  staffName?: string | null // 요청한 직원(FC) 이름 — 표시용
  /** 요청 메타(CODEF serviceType: 'api' | 'demo' 등) — 데모 응답 구분용. */
  requestMeta?: Record<string, unknown> | null
  result?: Record<string, unknown> | null
  error?: string | null
}

/** CODEF 응답 서비스 타입 — 'api'(정식) | 'demo'(데모) | 미기록(null). */
export function codefServiceTypeOf(r: { requestMeta?: Record<string, unknown> | null }): 'api' | 'demo' | null {
  const v = r.requestMeta?.serviceType
  return v === 'api' || v === 'demo' ? v : null
}

export interface StartInput {
  customerId?: string | null
  customerName?: string | null
  /** CODEF 상품 URL(선택) — 비우면 서버 기본값(CODEF_HEALTH_PRODUCT_URL) 사용. */
  product?: string
  /** CODEF 요청 변수(이름·전화·통신사·조회기간·주민번호 등) — 상품 스펙대로. */
  param: Record<string, unknown>
  /** 서버에서 RSA 암호화할 필드명(예: ['identity']). */
  encryptFields?: string[]
}

export interface StartResult {
  ok: boolean
  status?: HealthStatus
  requestId?: string
  twoWay?: TwoWayInfo
  result?: Record<string, unknown>
  message?: string
  error?: string
  code?: string
  disabled?: boolean
}

async function bearer(): Promise<string | undefined> {
  const anon = getSupabaseAnonKey()
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as {
      auth?: { getSession: () => Promise<{ data?: { session?: { access_token?: string } } }> }
    } | null
    const { data } = (await client?.auth?.getSession()) ?? {}
    return data?.session?.access_token ?? anon
  } catch {
    return anon
  }
}

async function call(payload: Record<string, unknown>, timeoutMs = 150000): Promise<StartResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const token = (await bearer()) ?? anon
    const res = await fetch(`${base}/health-record-fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    // 엣지함수가 아직 배포되지 않았으면(404) 설정 안내로 처리.
    if (res.status === 404) {
      return { ok: false, disabled: true, code: 'CODEF_NOT_DEPLOYED', error: '건강기록 조회 서버(엣지함수)가 아직 배포되지 않았습니다. CODEF 키·상품 URL 준비 후 배포하면 동작합니다.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    const disabled = data.code === 'CODEF_NOT_CONFIGURED' || data.code === 'CODEF_PRODUCT_URL_MISSING' || res.status === 404
    return {
      ok: Boolean(data.success),
      status: data.status as HealthStatus | undefined,
      requestId: data.requestId as string | undefined,
      twoWay: data.twoWay as TwoWayInfo | undefined,
      result: data.result as Record<string, unknown> | undefined,
      message: data.message as string | undefined,
      error: data.error as string | undefined,
      code: data.code as string | undefined,
      disabled
    }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, code: aborted ? 'HEALTH_TIMEOUT' : 'HEALTH_NETWORK', error: aborted ? '조회 응답 시간이 초과되었습니다. 서버에서 완료되었을 수 있으므로 최근 요청을 새로고침해 확인하세요.' : '서버에 연결할 수 없습니다. 최근 요청에서 진행 상태를 확인하세요.' }
  } finally {
    window.clearTimeout(timer)
  }
}

/** 1차: 간편인증 요청 (고객 휴대폰 승인 대기). */
export function startHealthRecord(input: StartInput): Promise<StartResult> {
  return call({ mode: 'start', ...input })
}

/** 2차: 고객 승인 후 결과 조회. (민감 필드는 encryptFields 로 서버에서 RSA 암호화) */
export function confirmHealthRecord(args: {
  requestId?: string
  product?: string
  param: Record<string, unknown>
  twoWay: TwoWayInfo
  encryptFields?: string[]
}): Promise<StartResult> {
  return call({ mode: 'confirm', ...args })
}

// ── 고객 '링크 입력' 플로우 ──────────────────────────────────────────────────
export interface InviteLinkInput {
  customerId?: string | null
  customerName: string
  phone: string
  product: string
  /** 주민번호(identity) 제외 CODEF 파라미터 템플릿. */
  paramTemplate: Record<string, unknown>
  encryptFields?: string[]
  idField: 'birth' | 'rrn'
  idLen: number
  appOrigin: string
}
export interface InviteLinkResult {
  ok: boolean
  requestId?: string
  url?: string
  smsSent?: boolean
  error?: string
  disabled?: boolean
}
/** 직원: 고객에게 보낼 일회용 링크 발급(+문자 설정 시 발송). 주민번호는 보내지 않는다. */
export async function inviteCustomerLink(input: InviteLinkInput): Promise<InviteLinkResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const token = (await bearer()) ?? anon
    const res = await fetch(`${base}/health-record-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(input)
    })
    if (res.status === 404) return { ok: false, disabled: true, error: '링크 발급 서버(엣지함수)가 아직 배포되지 않았습니다.' }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return { ok: Boolean(data.ok), requestId: data.requestId as string | undefined, url: data.url as string | undefined, smsSent: Boolean(data.smsSent), error: data.error as string | undefined }
  } catch {
    return { ok: false, error: '서버에 연결할 수 없습니다.' }
  }
}

export interface PublicHrResult {
  ok: boolean
  status?: HealthStatus
  customerName?: string
  idField?: 'birth' | 'rrn'
  idLen?: number
  message?: string
  error?: string
  code?: string
  pending?: boolean
}
/** 공개(anon) 호출 — 고객 링크 페이지 전용(health-record-public). 세션 없이 anon 키로. */
async function publicCall(payload: Record<string, unknown>): Promise<PublicHrResult> {
  // 고객 공개 링크는 이 기기의 데모 모드(sj_demo_mode)와 무관하게 실제 서버로 보낸다.
  const base = getFunctionsBaseUrl({ ignoreDemo: true })
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '연결 설정이 없습니다.' }
  try {
    const res = await fetch(`${base}/health-record-public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
      body: JSON.stringify(payload)
    })
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return {
      ok: Boolean(data.ok),
      status: data.status as HealthStatus | undefined,
      customerName: data.customerName as string | undefined,
      idField: data.idField as 'birth' | 'rrn' | undefined,
      idLen: data.idLen as number | undefined,
      message: data.message as string | undefined,
      error: data.error as string | undefined,
      code: data.code as string | undefined,
      pending: Boolean(data.pending)
    }
  } catch {
    return { ok: false, error: '서버에 연결할 수 없습니다.' }
  }
}
export const publicHrInfo = (r: string, t: string): Promise<PublicHrResult> => publicCall({ mode: 'info', r, t })
export const publicHrStart = (a: { r: string; t: string; rrn: string; loginTypeLevel: string; telecom?: string }): Promise<PublicHrResult> =>
  publicCall({ mode: 'start', ...a })
export const publicHrConfirm = (a: { r: string; t: string; rrn: string; loginTypeLevel: string; telecom?: string }): Promise<PublicHrResult> =>
  publicCall({ mode: 'confirm', ...a })

type Db = {
  from: (t: string) => {
    select: (c: string) => {
      order: (k: string, o: { ascending: boolean }) => { limit: (n: number) => Promise<{ data: unknown; error: { message: string } | null }> }
      eq: (k: string, v: string) => { order: (k: string, o: { ascending: boolean }) => { limit: (n: number) => Promise<{ data: unknown; error: { message: string } | null }> } }
    }
  }
} | null

interface Row {
  id: string
  customer_id: string | null
  customer_name: string | null
  product: string
  status: HealthStatus
  created_at: string
  staff_id: string | null
  request_meta: Record<string, unknown> | null
  result: Record<string, unknown> | null
  error: string | null
}

const mapRow = (r: Row): HealthRecordRequest => ({
  id: r.id,
  customerId: r.customer_id,
  customerName: r.customer_name,
  product: r.product,
  status: r.status,
  createdAt: r.created_at,
  staffId: r.staff_id,
  requestMeta: r.request_meta ?? null,
  result: r.result,
  error: r.error
})

/** staff_id 집합 → {id: 이름} (owner/admin 은 전 직원, FC 는 본인만 RLS 허용). */
async function resolveStaffNames(ids: string[]): Promise<Record<string, string>> {
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  if (!uniq.length) return {}
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = getSupabaseClient() as any
    if (!client) return {}
    const { data } = await client.from('profiles').select('id, name').in('id', uniq)
    const map: Record<string, string> = {}
    for (const p of (data as { id: string; name: string | null }[]) ?? []) if (p.id) map[p.id] = p.name ?? ''
    return map
  } catch {
    return {}
  }
}

/**
 * 최근 건강기록 요청 목록(최신순).
 * - FC별 분리: 로그인한 본인(staff_id = 내 uid)이 조회한 것만 반환한다(다른 FC 것과 안 겹침).
 * - customerId 를 주면 그 고객 것만, nameQuery 를 주면 고객명 부분검색(대소문자 무시).
 */
export async function listHealthRecords(customerId?: string, nameQuery?: string): Promise<{ ok: boolean; items: HealthRecordRequest[]; error?: string }> {
  try {
    await initSupabaseClient()
    const db = getSupabaseClient() as Db
    if (!db) return { ok: false, items: [] }
    // 현재 로그인 사용자 — 본인 조회분만 보이도록 staff_id 로 한정.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const uid = (await (getSupabaseClient() as any)?.auth?.getUser?.())?.data?.user?.id as string | undefined
    const cols = 'id, customer_id, customer_name, product, status, created_at, staff_id, request_meta, result, error'
    // '자료 직접 올리기'(provider=upload) 건은 별도 목록에서 보여준다 — 조회 이력에서는 제외.
    // 단, AI로 읽어 결과(result)가 생긴 올린 자료는 API 조회 결과와 똑같이 열어 분석할 수 있게 포함한다.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = (db.from('health_record_requests').select(cols) as any).or('provider.is.null,provider.neq.upload,result.not.is.null')
    if (uid) q = q.eq('staff_id', uid)
    if (customerId) q = q.eq('customer_id', customerId)
    const nq = (nameQuery ?? '').replace(/[%_]/g, ' ').trim()
    if (nq) q = q.ilike('customer_name', `%${nq}%`)
    const { data, error } = await q.order('created_at', { ascending: false }).limit(50)
    if (error) return { ok: false, items: [], error: error.message }
    const items = ((data as Row[]) ?? []).map(mapRow)
    const names = await resolveStaffNames(items.map((i) => i.staffId ?? '').filter(Boolean) as string[])
    for (const it of items) if (it.staffId) it.staffName = names[it.staffId] ?? it.staffName
    return { ok: true, items }
  } catch {
    return { ok: false, items: [] }
  }
}

/** 건강기록 조회 종류를 사람이 읽는 이름으로. */
export function healthProductLabel(product: string): string {
  if (product.startsWith('upload')) return 'AI 판독 · 올린 자료'
  if (product.includes('my-medicine')) return '먹는 약 (심평원)'
  if (product.includes('hira')) return '진료기록 (심평원)'
  if (product.includes('nhis')) return '진료이력 (건강보험공단)'
  return '건강기록'
}

/**
 * 보험금 발굴용 — 이 고객의 '완료된' 조회 결과.
 * 고객에 연결된 것 + (예전에 이름만 쳐서 조회해) 연결이 안 된 같은 이름의 것까지 찾는다.
 * 볼 수 있는 범위는 RLS 그대로(조회한 FC·대표/관리자). 이름으로 찾은 건은 byName 표시.
 */
export async function listCustomerHealthResults(customer: { id: string; name: string }): Promise<{ ok: boolean; items: (HealthRecordRequest & { byName?: boolean })[] }> {
  try {
    await initSupabaseClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = getSupabaseClient() as any
    if (!db) return { ok: false, items: [] }
    const cols = 'id, customer_id, customer_name, product, status, created_at, staff_id, request_meta, result, error'
    const name = customer.name.replace(/[",()]/g, ' ').trim()
    const { data, error } = await db
      .from('health_record_requests')
      .select(cols)
      .eq('status', 'completed')
      .not('result', 'is', null)
      .or(`customer_id.eq.${customer.id},and(customer_id.is.null,customer_name.eq."${name}")`)
      .order('created_at', { ascending: false })
      .limit(30)
    if (error) return { ok: false, items: [] }
    const items = ((data as Row[]) ?? []).map((r) => ({ ...mapRow(r), byName: !r.customer_id }))
    return { ok: true, items }
  } catch {
    return { ok: false, items: [] }
  }
}
