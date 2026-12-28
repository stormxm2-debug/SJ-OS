import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { isEnfaxUnconfirmedDetail } from '@shared/insurance/registrationFaxNote'

/**
 * 보험금 청구 — 엔팩스(PC 워커) 발송 대기열 클라이언트 (③ 보험금 청구 Step 4 · 2택).
 *
 *  · ① [📄 PDF 저장]      — 이 기기에서 병합 PDF 를 다운로드(PC) / 공유(모바일). 무료 · 기존 동작 그대로.
 *  · ② [📠 엔팩스로 보내기] — 병합 청구서 PDF 를 비공개 Storage(`claim-fax`, `{uid}/enfax/{id}.pdf`)에 올리고
 *                          `enfax_fax_queue` 에 kind='claim' · status='pending' 으로 등록한다.
 *                          PC 워커(workers/kb-automation)가 이 대기열을 집어가 엔팩스로 발송한다.
 *
 *  · FAX 번호는 공식 등록·검증된 번호(`insurer_fax` 또는 공개 기본값)만 쓴다 — 미확인 보험사는 비활성.
 *  · 솔라피 유료 팩스(장당 과금) UI 는 **계속 OFF** (`PAID_FAX_UI_ENABLED = false`).
 *  · 이 파일은 주민번호·서명을 다루지 않는다 — 이미 만들어진 병합 PDF 바이트만 올린다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 솔라피 유료 팩스(장당 과금) 자동 발송 UI 스위치 — 계속 OFF. */
export const PAID_FAX_UI_ENABLED = false

/** PDF 보관·워커 다운로드에 쓰는 비공개 Storage 버킷 (첫 폴더 = auth.uid()) */
export const ENFAX_QUEUE_BUCKET = 'claim-fax'
export const ENFAX_QUEUE_KIND_CLAIM = 'claim'
/** 화면 상태 배지 폴링 주기(ms) */
export const ENFAX_QUEUE_POLL_MS = 4000
/** 공식 FAX 미확인 안내 문구 */
export const ENFAX_FAX_UNVERIFIED_NOTE = 'FAX 미확인 — PDF 저장을 이용해 주세요'

export type EnfaxQueueStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'canceled'

export interface EnfaxQueueStatusRow {
  id: string
  status: EnfaxQueueStatus
  resultNote?: string
  sentAt?: string
}

export interface EnfaxClaimEnqueueInput {
  insurerName: string
  faxNumber: string
  customerName?: string | null
  fileName: string
  bytes: Uint8Array
}

export interface EnfaxClaimEnqueueResult {
  ok: boolean
  id?: string
  filePath?: string
  status?: EnfaxQueueStatus
  error?: string
}

/** 팩스번호에서 숫자만 남긴다 (DB `fax_number` 은 숫자 8~15자리만 허용). */
export function normalizeEnfaxFaxNumber(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '')
}

/** 공식 등록·검증된 FAX 번호인가 — 숫자 8~15자리여야 엔팩스로 보낼 수 있다. */
export function isVerifiedEnfaxFax(fax: string | null | undefined): boolean {
  const digits = normalizeEnfaxFaxNumber(fax)
  return digits.length >= 8 && digits.length <= 15
}

export interface EnfaxStatusDisplay {
  label: string
  tone: 'wait' | 'busy' | 'ok' | 'fail' | 'muted'
  hint?: string
}

/** 대기열 상태 → 화면 배지 문구. (`대기 중` → `PC 발송 중` → `발송 완료` / `발송 실패`) */
export function enfaxStatusDisplay(
  status: EnfaxQueueStatus | null | undefined,
  resultNote?: string | null
): EnfaxStatusDisplay {
  // [팩스보내기]는 눌렀는데 완료를 확인하지 못한 건 — 실패로 알고 다시 보내면 중복 발송이 된다.
  if (status === 'failed' && isEnfaxUnconfirmedDetail(resultNote)) {
    return { label: '발송 확인 필요', tone: 'fail', hint: '이미 나갔을 수 있으니 엔팩스 발송결과를 먼저 확인해 주세요.' }
  }
  switch (status) {
    case 'pending':
      return { label: '대기 중', tone: 'wait', hint: 'PC 엔팩스 워커가 가져가면 발송합니다.' }
    case 'processing':
      return { label: 'PC 발송 중', tone: 'busy', hint: '엔팩스 화면에서 발송 중입니다.' }
    case 'sent':
      return { label: '발송 완료', tone: 'ok' }
    case 'failed':
      return { label: '발송 실패', tone: 'fail', hint: 'PDF 저장으로 다시 보내 주세요.' }
    case 'canceled':
      return { label: '요청 취소', tone: 'muted' }
    default:
      return { label: '대기 중', tone: 'wait', hint: 'PC 엔팩스 워커가 가져가면 발송합니다.' }
  }
}

/** 상태 배지가 계속 바뀔 수 있는지(폴링을 계속할지). */
export function isEnfaxStatusPending(status: EnfaxQueueStatus | null | undefined): boolean {
  return status === 'pending' || status === 'processing'
}

/** Storage 경로 — claim-fax 버킷 RLS(첫 폴더 = auth.uid())를 따른다. */
export function buildEnfaxStoragePath(userId: string, id: string): string {
  return `${userId}/enfax/${id}.pdf`
}

/** `enfax_fax_queue` 에 넣을 행 — 넣을 수 있는 컬럼만(status·requested_by 는 서버 기본값). */
export function buildEnfaxQueueRow(input: {
  insurerName: string
  faxNumber: string
  filePath: string
  fileName: string
  customerName?: string | null
}): {
  kind: 'claim'
  customer_name: string | null
  insurer_name: string
  fax_number: string
  file_path: string
  file_name: string
} {
  const customer = String(input.customerName ?? '').trim().slice(0, 80)
  return {
    kind: 'claim',
    customer_name: customer || null,
    insurer_name: String(input.insurerName ?? '').trim().slice(0, 80),
    fax_number: normalizeEnfaxFaxNumber(input.faxNumber),
    file_path: String(input.filePath ?? '').trim().slice(0, 400),
    file_name: String(input.fileName ?? '').trim().slice(0, 200)
  }
}

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

async function currentUserId(client: any): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession()
    return data?.session?.user?.id ?? null
  } catch {
    return null
  }
}

function setupError(err: any): string | null {
  const code = String(err?.code ?? '')
  const msg = String(err?.message ?? '')
  if (code === '42P01' || /relation .* does not exist|could not find the table/i.test(msg)) {
    return '엔팩스 대기열이 아직 준비되지 않았습니다 — 관리자가 SQL(20261224_enfax_fax_queue.sql)을 먼저 실행해야 합니다.'
  }
  if (code === '42501') return '이 계정은 엔팩스 대기열에 요청을 넣을 권한이 없습니다.'
  return null
}

/**
 * 병합된 청구서 PDF 1건을 Storage 에 올리고 `enfax_fax_queue` 에 pending 으로 등록한다.
 * 등록만 할 뿐 발송하지 않는다 — 발송은 PC 엔팩스 워커가 대기열에서 집어간다.
 */
export async function enqueueEnfaxClaim(input: EnfaxClaimEnqueueInput): Promise<EnfaxClaimEnqueueResult> {
  const insurerName = String(input.insurerName ?? '').trim()
  const faxDigits = normalizeEnfaxFaxNumber(input.faxNumber)
  if (!insurerName) return { ok: false, error: '수신 보험사가 비어 있습니다.' }
  if (!isVerifiedEnfaxFax(faxDigits)) {
    return { ok: false, error: ENFAX_FAX_UNVERIFIED_NOTE }
  }
  if (!input.bytes || input.bytes.byteLength === 0) {
    return { ok: false, error: '보낼 청구서 PDF 가 비어 있습니다.' }
  }
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const userId = await currentUserId(client)
  if (!userId) return { ok: false, error: '로그인 세션을 확인할 수 없습니다. 다시 로그인해 주세요.' }

  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const filePath = buildEnfaxStoragePath(userId, id)
  const fileName = String(input.fileName ?? '').trim() || `청구서류_${insurerName}.pdf`

  try {
    const up = await client.storage
      .from(ENFAX_QUEUE_BUCKET)
      .upload(filePath, input.bytes, { contentType: 'application/pdf', upsert: false })
    if (up?.error) {
      return { ok: false, error: `청구서 PDF 보관 실패: ${up.error.message ?? '업로드 오류'}` }
    }
  } catch (e) {
    return { ok: false, error: `청구서 PDF 보관 실패: ${e instanceof Error ? e.message : '업로드 오류'}` }
  }

  const row = buildEnfaxQueueRow({
    insurerName,
    faxNumber: faxDigits,
    filePath,
    fileName,
    customerName: input.customerName ?? null
  })
  try {
    const { data, error } = await client.from('enfax_fax_queue').insert(row).select('id, status').single()
    if (error || !data?.id) {
      // 행을 못 넣었으면 올린 PDF 를 지워 둔다(고아 파일 방지 — 실패해도 무시).
      await client.storage.from(ENFAX_QUEUE_BUCKET).remove([filePath]).catch(() => undefined)
      const hint = setupError(error)
      return { ok: false, error: hint ?? `엔팩스 발송 요청 저장 실패: ${error?.message ?? '응답 없음'}` }
    }
    return { ok: true, id: String(data.id), filePath, status: (data.status as EnfaxQueueStatus) ?? 'pending' }
  } catch (e) {
    await client.storage.from(ENFAX_QUEUE_BUCKET).remove([filePath]).catch(() => undefined)
    return { ok: false, error: e instanceof Error ? e.message : '엔팩스 발송 요청을 저장하지 못했습니다.' }
  }
}

/** 요청한 대기열 건들의 현재 상태(대기 중 → PC 발송 중 → 발송 완료 / 발송 실패)를 읽는다. */
export async function fetchEnfaxQueueStatus(ids: string[]): Promise<Record<string, EnfaxQueueStatusRow>> {
  const wanted = (ids ?? []).map(String).filter(Boolean)
  if (wanted.length === 0) return {}
  const client = await getClient()
  if (!client) return {}
  const { data, error } = await client
    .from('enfax_fax_queue')
    .select('id, status, result_note, sent_at')
    .in('id', wanted)
  if (error || !Array.isArray(data)) return {}
  const out: Record<string, EnfaxQueueStatusRow> = {}
  for (const r of data as Record<string, any>[]) {
    const status = String(r.status ?? 'pending') as EnfaxQueueStatus
    out[String(r.id)] = {
      id: String(r.id),
      status,
      resultNote: r.result_note ? String(r.result_note) : undefined,
      sentAt: r.sent_at ? String(r.sent_at) : undefined
    }
  }
  return out
}

/** 아직 보내기 전(pending)인 내 요청을 취소한다(DB 함수 enfax_fax_queue_cancel). */
export async function cancelEnfaxQueueRequest(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!id) return { ok: false, error: '취소할 요청이 없습니다.' }
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { data, error } = await client.rpc('enfax_fax_queue_cancel', { p_id: id })
  if (error) {
    const hint = setupError(error)
    return { ok: false, error: hint ?? `요청 취소 실패: ${error.message ?? '알 수 없는 오류'}` }
  }
  const rows = Array.isArray(data) ? data : data ? [data] : []
  if (rows.length === 0) {
    return { ok: false, error: '이미 발송이 시작됐거나 취소할 수 없는 요청입니다.' }
  }
  return { ok: true }
}
