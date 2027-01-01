// 고객이 링크로 올린 진료 자료의 보관 기간(30일)이 지나면 파일과 읽은 결과를 지운다.
//
// Deno 전역을 쓰지 않는다 — node --test 에서 가짜 저장소로 그대로 검증한다.
//  - 대상은 고객이 직접 올린 것(source='customer-link')과, 링크에서 올리다 그만둔 파일뿐이다.
//    직원이 올린 자료는 건드리지 않는다.
//  - 파일을 지운 것을 확인한 뒤에만 목록을 비운다. 지우지 못하면 다음 날 다시 시도한다.

import { UPLOAD_BUCKET, isValidUploadPath, signedPathsOf } from '../health-upload-public/rules.ts'

export const RETENTION_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const BATCH = 200

interface Row {
  id: string
  staff_id: string | null
  provider: string
  request_meta: Record<string, unknown> | null
}

export interface ExpireResult {
  ok: boolean
  rows: number
  files: number
  failed: number
}

/** 이 줄에서 지울 경로 — 담당 설계사 폴더의 올리기 경로가 맞는 것만. */
export function pathsToDelete(row: Row): string[] {
  const meta = row.request_meta ?? {}
  const raw =
    row.provider === 'upload'
      ? (Array.isArray(meta.files) ? meta.files : []).map((f) => (f && typeof f === 'object' ? (f as { path?: unknown }).path : undefined))
      : signedPathsOf(meta)
  return [...new Set(raw.filter((p): p is string => isValidUploadPath(p, row.staff_id ?? '')))]
}

/** 지운 뒤 남길 내용 — 동의 시각 같은 기록은 두고 파일 목록·읽은 결과만 비운다. */
export function patchAfterDelete(row: Row, nowIso: string): Record<string, unknown> {
  const meta = { ...(row.request_meta ?? {}), filesDeletedAt: nowIso }
  if (row.provider !== 'upload') return { request_meta: { ...meta, signedPaths: [] } }
  return { request_meta: { ...meta, files: [] }, result: null, two_way: null, status: 'expired' }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function expireCustomerUploads(admin: any, nowMs: number): Promise<ExpireResult> {
  const cutoff = new Date(nowMs - RETENTION_DAYS * DAY_MS).toISOString()
  const nowIso = new Date(nowMs).toISOString()
  const table = () => admin.from('health_record_requests')
  const cols = 'id, staff_id, provider, request_meta'

  const queries = [
    table()
      .select(cols)
      .eq('provider', 'upload')
      .eq('request_meta->>source', 'customer-link')
      .neq('request_meta->files', '[]')
      .lt('consent_at', cutoff)
      .order('consent_at')
      .limit(BATCH),
    table()
      .select(cols)
      .eq('provider', 'upload-link')
      .not('request_meta->signedPaths', 'is', null)
      .neq('request_meta->signedPaths', '[]')
      .lt('created_at', cutoff)
      .order('created_at')
      .limit(BATCH)
  ]

  const out: ExpireResult = { ok: true, rows: 0, files: 0, failed: 0 }
  for (const query of queries) {
    const { data, error } = await query
    if (error) {
      out.ok = false
      continue
    }
    for (const row of (data ?? []) as Row[]) {
      const paths = pathsToDelete(row)
      if (paths.length > 0) {
        const removed = await admin.storage.from(UPLOAD_BUCKET).remove(paths)
        if (removed.error) {
          out.failed += 1
          continue
        }
      }
      const saved = await table().update(patchAfterDelete(row, nowIso)).eq('id', row.id)
      if (saved.error) {
        out.failed += 1
        continue
      }
      out.rows += 1
      out.files += paths.length
    }
  }
  if (out.failed > 0) out.ok = false
  return out
}
