import type { ExtractedDoc } from '../../../src/shared/insurance/coverageExtract'
import { toExtractedDoc } from '../../../src/shared/insurance/coverageExtract'
import type { KbCustomerInfo, SupabaseLike } from './sjClient'

/**
 * KB 보장분석 자동 받기 — 서버와 주고받는 부분.
 *  - `coverage_analysis_jobs` : 작업표(고객 번호와 진행 상태만). 로그인한 직원 본인 것만 읽고 쓴다.
 *  - `coverage-extract`       : PDF 를 증권별 담보로 읽는 서버 함수(보장분석표 화면과 같은 것)
 *  - `coverage_ba_analyses`   : 보장분석표 화면의 '저장된 분석'
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type CoverageJobStatus = 'requested' | 'running' | 'done' | 'failed'

export interface CoverageJob {
  id: string
  staffId: string
  customerId: string
  insurerKey: string
  status: CoverageJobStatus
  attempts: number
  startedAt: string
  updatedAt: string
  customer: (KbCustomerInfo & { name: string }) | null
}

export type CoverageExtractOutcome =
  | { ok: true; docs: ExtractedDoc[] }
  /** retry: 잠깐 뒤 다시 읽어 볼 만한 실패인지 */
  | { ok: false; error: string; retry: boolean }

export interface CoverageAnalysisStore {
  /** null 이면 서버에 작업표가 아직 없다(마이그레이션 전) */
  openJobs(): Promise<CoverageJob[] | null>
  /** created=false 면 같은 고객의 작업이 이미 대기·진행 중이다 */
  request(input: { customerId: string; registrationId?: string; insurerKey: string }): Promise<{ ok: boolean; created: boolean; error?: string }>
  /** 다른 PC 가 먼저 집었으면 false */
  claim(job: CoverageJob): Promise<boolean>
  finish(id: string, patch: { status: CoverageJobStatus; note: string | null; analysisId?: string }): Promise<{ ok: boolean; error?: string }>
  extract(input: { fileName: string; pdf: Uint8Array; chunk: boolean }): Promise<CoverageExtractOutcome>
  saveAnalysis(input: { id: string; customerId: string; customerName: string; docs: object[] }): Promise<{ ok: boolean; error?: string }>
  /**
   * 받은 KB 보장분석 PDF 를 그 고객의 첨부 서류(customer-files)로 올린다 — 웹 고객 상세에서 바로 열람.
   * 같은 고객의 예전 KB 보장분석 첨부는 새 것으로 바꾼다. (없으면 건너뛰는 선택 기능)
   */
  attachPdf?(input: { customerId: string; customerName: string; pdf: Uint8Array }): Promise<{ ok: boolean; error?: string }>
}

/** 고객 첨부 버킷·상한 — 웹(customerFilesStorage·customerValidation)과 같은 값 */
export const CUSTOMER_FILES_BUCKET = 'customer-files'
export const MAX_CUSTOMER_ATTACHMENTS = 8
/** 워커가 올린 KB 보장분석 첨부를 알아보는 이름 앞부분 */
export const KB_ANALYSIS_ATTACHMENT_PREFIX = 'KB보장분석_'

interface AttachmentMeta {
  path: string
  name: string
  kind: 'image' | 'pdf' | 'audio'
  uploadedAt?: string
}

/** 예전 KB 보장분석 첨부를 빼고 새 첨부를 붙인 목록. 상한을 넘으면 null. */
export function withKbAnalysisAttachment(
  current: unknown,
  next: AttachmentMeta
): { list: AttachmentMeta[]; removed: string[] } | null {
  const list = (Array.isArray(current) ? (current as AttachmentMeta[]) : []).filter((a) => a && typeof a.path === 'string')
  const removed = list.filter((a) => String(a.name ?? '').startsWith(KB_ANALYSIS_ATTACHMENT_PREFIX)).map((a) => a.path)
  const kept = list.filter((a) => !String(a.name ?? '').startsWith(KB_ANALYSIS_ATTACHMENT_PREFIX))
  if (kept.length + 1 > MAX_CUSTOMER_ATTACHMENTS) return null
  return { list: [...kept, next], removed }
}

const TABLE = 'coverage_analysis_jobs'
const COLS =
  'id, staff_id, customer_id, insurer_key, status, attempts, started_at, updated_at, customer:customers(id, name, phone, rrn, birth_date, address)'

const text = (v: unknown): string | undefined => (v == null || String(v).trim() === '' ? undefined : String(v))

export function mapCoverageJobRow(r: Record<string, any>): CoverageJob {
  const c = (r.customer ?? null) as Record<string, any> | null
  return {
    id: String(r.id),
    staffId: String(r.staff_id ?? ''),
    customerId: String(r.customer_id ?? ''),
    insurerKey: String(r.insurer_key ?? ''),
    status: r.status as CoverageJobStatus,
    attempts: Number(r.attempts ?? 0) || 0,
    startedAt: String(r.started_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
    customer: text(c?.name)
      ? { name: String(c!.name), phone: text(c!.phone), rrn: text(c!.rrn), birthDate: text(c!.birth_date), address: text(c!.address) }
      : null
  }
}

function isMissingTable(error: { code?: string; message?: string }): boolean {
  return error.code === '42P01' || error.code === 'PGRST205' || /could not find the table/i.test(String(error.message ?? ''))
}

export function createCoverageAnalysisStore(deps: {
  client: SupabaseLike
  staffId: string
  functionsUrl: string
  anonKey: string
  fetchFn?: typeof fetch
  now?: () => Date
  extractTimeoutMs?: number
}): CoverageAnalysisStore {
  const { client, staffId, functionsUrl, anonKey } = deps
  if (!staffId) throw new Error('보장분석 작업을 처리하려면 로그인한 직원 ID 가 필요합니다.')
  const fetchFn = deps.fetchFn ?? fetch
  const nowIso = (): string => (deps.now?.() ?? new Date()).toISOString()
  const message = (error: { message?: string } | null | undefined): string => String(error?.message ?? '알 수 없는 오류')

  return {
    async openJobs() {
      const { data, error } = await client
        .from(TABLE)
        .select(COLS)
        .eq('staff_id', staffId)
        .in('status', ['requested', 'running'])
        .order('requested_at', { ascending: true })
        .limit(20)
      if (error) {
        if (isMissingTable(error)) return null
        throw new Error(message(error))
      }
      // 서버 필터에 더해 한 번 더 거른다 — 남의 작업은 절대 처리하지 않는다.
      return ((data as Record<string, any>[]) ?? []).map(mapCoverageJobRow).filter((j) => j.staffId === staffId)
    },

    async request({ customerId, registrationId, insurerKey }) {
      const { error } = await client
        .from(TABLE)
        .insert({ customer_id: customerId, insurer_key: insurerKey, ...(registrationId ? { registration_id: registrationId } : {}) })
      if (!error) return { ok: true, created: true }
      if (String(error.code ?? '') === '23505') return { ok: true, created: false }
      return { ok: false, created: false, error: message(error) }
    },

    async claim(job) {
      const at = nowIso()
      const { data, error } = await client
        .from(TABLE)
        .update({ status: 'running', attempts: job.attempts + 1, note: null, started_at: at, finished_at: null, updated_at: at })
        .eq('id', job.id)
        .eq('status', job.status)
        .eq('attempts', job.attempts)
        .select('id')
      if (error) throw new Error(message(error))
      return Array.isArray(data) && data.length > 0
    },

    async finish(id, patch) {
      const at = nowIso()
      const { data, error } = await client
        .from(TABLE)
        .update({
          status: patch.status,
          note: patch.note ? patch.note.slice(0, 500) : null,
          ...(patch.analysisId ? { analysis_id: patch.analysisId } : {}),
          finished_at: patch.status === 'requested' ? null : at,
          updated_at: at
        })
        .eq('id', id)
        .select('id')
      if (error) return { ok: false, error: message(error) }
      return Array.isArray(data) && data.length > 0 ? { ok: true } : { ok: false, error: '바뀐 작업이 없습니다.' }
    },

    async extract({ fileName, pdf, chunk }) {
      const session = await client.auth?.getSession?.().catch(() => undefined)
      const token = session?.data?.session?.access_token
      if (!token) return { ok: false, retry: false, error: 'SJ-OS 로그인이 풀렸습니다.' }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), deps.extractTimeoutMs ?? 170_000)
      try {
        const res = await fetchFn(`${functionsUrl}/coverage-extract`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey, Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            files: [{ name: fileName, mediaType: 'application/pdf', data: Buffer.from(pdf).toString('base64') }],
            split: true,
            ...(chunk ? { chunk: true } : {})
          }),
          signal: controller.signal
        })
        const payload = (await res.json().catch(() => null)) as Record<string, any> | null
        if (!res.ok || !payload?.success) {
          // 504 는 서버가 끝까지 읽지 못한 것이라 같은 쪽을 바로 다시 보내도 같다. 키 미설정·함수 없음도 마찬가지.
          const retry = res.status !== 504 && res.status !== 404 && payload?.code !== 'ANTHROPIC_API_KEY_MISSING'
          return { ok: false, retry, error: String(payload?.error ?? `판독 서버 오류(HTTP ${res.status})`) }
        }
        const rows = Array.isArray(payload.policies) ? payload.policies : [payload.result ?? {}]
        return { ok: true, docs: (rows as Record<string, unknown>[]).map(toExtractedDoc) }
      } catch {
        return controller.signal.aborted
          ? { ok: false, retry: false, error: '판독 시간이 초과되었습니다.' }
          : { ok: false, retry: true, error: '판독 서버에 연결하지 못했습니다.' }
      } finally {
        clearTimeout(timer)
      }
    },

    async saveAnalysis({ id, customerId, customerName, docs }) {
      const at = nowIso()
      const { error } = await client.from('coverage_ba_analyses').upsert({
        id,
        owner_staff_id: staffId,
        customer_id: customerId,
        customer_name: customerName.slice(0, 80),
        data: { docs, customerName, customerId, verdict: null, savedAt: at },
        updated_at: at
      })
      return error ? { ok: false, error: message(error) } : { ok: true }
    },

    async attachPdf({ customerId, customerName, pdf }) {
      const at = nowIso()
      const rand = (globalThis.crypto as { randomUUID?: () => string } | undefined)?.randomUUID?.() ?? String(Date.now())
      // 경로 첫 폴더는 로그인한 직원 ID — 웹 첨부와 같은 규칙(스토리지 정책)
      const path = `${staffId}/kb-analysis-${rand}.pdf`
      const name = `${KB_ANALYSIS_ATTACHMENT_PREFIX}${customerName.slice(0, 30)}_${at.slice(0, 10).replace(/-/g, '')}.pdf`
      const bucket = client.storage.from(CUSTOMER_FILES_BUCKET)
      const removeUploaded = async (paths: string[]): Promise<void> => {
        const rm = (bucket as { remove?: (p: string[]) => Promise<unknown> }).remove
        if (rm && paths.length > 0) await rm.call(bucket, paths).catch(() => undefined)
      }
      const up = await bucket.upload(path, Buffer.from(pdf), { contentType: 'application/pdf', upsert: false })
      if (up?.error) return { ok: false, error: `PDF 를 올리지 못했습니다 — ${message(up.error)}` }

      const { data, error } = await client.from('customers').select('attachments').eq('id', customerId).maybeSingle()
      if (error || !data) {
        await removeUploaded([path])
        return { ok: false, error: error ? message(error) : '고객을 찾지 못했습니다.' }
      }
      const next = withKbAnalysisAttachment((data as Record<string, any>).attachments, { path, name, kind: 'pdf', uploadedAt: at })
      if (!next) {
        await removeUploaded([path])
        return { ok: false, error: `첨부가 이미 ${MAX_CUSTOMER_ATTACHMENTS}개라 더 붙이지 못했습니다.` }
      }
      const upd = await client.from('customers').update({ attachments: next.list }).eq('id', customerId).select('id')
      if (upd?.error || !Array.isArray(upd?.data) || upd.data.length === 0) {
        await removeUploaded([path])
        return { ok: false, error: upd?.error ? message(upd.error) : '고객 첨부를 바꿀 권한이 없습니다.' }
      }
      await removeUploaded(next.removed) // 예전 KB 보장분석 PDF 정리(실패해도 무시)
      return { ok: true }
    }
  }
}
