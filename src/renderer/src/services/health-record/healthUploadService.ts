import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { uploadCustomerFile, deleteCustomerFile } from '@renderer/services/commercial/customerFilesStorage'
import type { CustomerAttachment } from '@shared/commercial/models'

/**
 * 건강기록 자료 직접 올리기 — CODEF 정식 연동 전/조회가 안 될 때, 고객이 건강보험 앱(The건강보험)·
 * 심평원 앱에서 받은 '진료받은 내용'·'내가 먹는 약'·건강검진 결과(PDF·캡처)를 FC가 올려 확인한다.
 *
 * 저장: 파일은 비공개 버킷 customer-files(<FC uid>/…), 목록은 health_record_requests 에
 * provider='upload' 로 한 줄 (RLS: 올린 FC·대표/관리자). 30일 만료 정책은 조회 결과와 동일하게 적용.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export const UPLOAD_KINDS = [
  { v: 'medical-history', label: '내 진료정보' },
  { v: 'medicine', label: '내가 먹는 약' },
  { v: 'checkup', label: '건강검진 결과' },
  { v: 'hospital', label: '병원 서류 (진단서·소견서·영수증 등)' },
  { v: 'etc', label: '기타' }
] as const
/** 화면에서 고르는 종류 — 심평원 자료 두 가지만 (나머지는 예전에 올린 자료 표시용) */
export const HIRA_KINDS: { v: UploadKind; label: string }[] = [
  { v: 'medical-history', label: '내 진료정보 열람' },
  { v: 'medicine', label: '내가 먹는 약' }
]
export type UploadKind = (typeof UPLOAD_KINDS)[number]['v']

export interface HealthUpload {
  id: string
  customerId?: string
  customerName: string
  kind: UploadKind
  memo?: string
  files: CustomerAttachment[]
  createdAt: string
  staffId: string
  /** AI로 읽어 분석 결과가 저장돼 있는지 (조회 결과 목록에서 열 수 있다). */
  analyzed: boolean
  /** 올린 경로 — 'customer-link' 면 고객이 링크로 직접 올림. */
  source?: string
  /** 링크 행이면 'consented', 업로드 행이면 'completed' 등. */
  status?: string
  /** 고객이 STEP 1 동의를 마친 시각. */
  consentAt?: string
  /** 아직 고객 PDF 업로드 전 — 「동의 완료 · 업로드 대기」 행(provider='upload-link'). */
  pendingUpload?: boolean
  /** 하이픈 링크에서 동의만 마치고 간편인증 대기 중 — provider='hyphen-link'·status='consented'. */
  pendingAuth?: boolean
  /** 하이픈 간편인증으로 받아온 진료내역 결과 행(provider='hyphen'). */
  hyphen?: boolean
  /** 하이픈 결과 요약 — 진료 건수·상병코드 건수. */
  resultCount?: number
  dxCount?: number
}

async function client(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

export async function listHealthUploads(): Promise<HealthUpload[]> {
  const c = await client()
  if (!c) return []
  try {
    // 고객 업로드(provider='upload') + 고객이 링크에서 동의만 마친 대기 행(provider='upload-link'·'hyphen-link', status='consented')
    // + 하이픈 간편인증 결과(provider='hyphen')
    const { data } = await c
      .from('health_record_requests')
      .select('id, staff_id, customer_id, customer_name, provider, product, request_meta, created_at, updated_at, consent_at, status, analyzed_at:result->>extractedAt')
      .in('provider', ['upload', 'upload-link', 'hyphen', 'hyphen-link'])
      .neq('status', 'expired')
      .order('updated_at', { ascending: false })
      .limit(100)
    const rows = ((data as any[]) ?? []).filter(
      (r) =>
        r.provider === 'upload' ||
        r.provider === 'hyphen' ||
        ((r.provider === 'upload-link' || r.provider === 'hyphen-link') && r.status === 'consented')
    )
    return rows.map((r) => {
      const isLink = r.provider === 'upload-link'
      const isHyphenLink = r.provider === 'hyphen-link'
      const isHyphen = r.provider === 'hyphen'
      const linkLike = isLink || isHyphenLink
      const meta = (r.request_meta ?? {}) as any
      return {
        id: String(r.id),
        staffId: String(r.staff_id ?? ''),
        customerId: r.customer_id ?? undefined,
        customerName: String(r.customer_name ?? ''),
        kind: (meta.kind ?? (isHyphen || isHyphenLink ? 'medical-history' : 'etc')) as UploadKind,
        memo: meta.memo ?? undefined,
        files: !linkLike && !isHyphen && Array.isArray(meta.files) ? (meta.files as CustomerAttachment[]) : [],
        createdAt: String(linkLike ? (r.updated_at ?? r.created_at ?? '') : (r.created_at ?? '')),
        analyzed: Boolean(r.analyzed_at),
        source: typeof meta.source === 'string' ? meta.source : linkLike ? 'customer-link' : undefined,
        status: String(r.status ?? ''),
        consentAt: r.consent_at ?? undefined,
        pendingUpload: isLink,
        pendingAuth: isHyphenLink,
        hyphen: isHyphen,
        resultCount: isHyphen ? Number(meta.count ?? 0) : undefined,
        dxCount: isHyphen ? Number(meta.dxCount ?? 0) : undefined
      }
    })
  } catch {
    return []
  }
}

/** 파일들을 올리고 목록 한 줄을 만든다. 일부 파일이 실패하면 성공한 것만 저장하고 실패 사유를 돌려준다. */
export async function saveHealthUpload(input: {
  customerId?: string
  customerName: string
  kind: UploadKind
  memo?: string
  files: File[]
}): Promise<{ ok: boolean; error?: string; failed: string[]; id?: string; files?: CustomerAttachment[]; createdAt?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.', failed: [] }
  const { data: sess } = await c.auth.getSession()
  const uid: string | undefined = sess?.session?.user?.id
  if (!uid) return { ok: false, error: '로그인 후 사용할 수 있습니다.', failed: [] }
  const okFiles: CustomerAttachment[] = []
  const failed: string[] = []
  for (const f of input.files) {
    const res = await uploadCustomerFile(f)
    if (res.ok) okFiles.push(res.attachment)
    else failed.push(`${f.name}: ${res.error}`)
  }
  if (okFiles.length === 0) return { ok: false, error: failed[0] ?? '업로드할 파일이 없습니다.', failed }
  const { data: row, error } = await c.from('health_record_requests').insert({
    staff_id: uid,
    customer_id: input.customerId ?? null,
    customer_name: input.customerName.trim(),
    provider: 'upload',
    product: `upload:${input.kind}`,
    status: 'completed',
    consent_at: new Date().toISOString(),
    request_meta: { kind: input.kind, memo: input.memo?.trim() || null, files: okFiles }
  }).select('id, created_at').single()
  if (error) {
    // 목록 저장 실패 시 방금 올린 파일은 정리한다
    for (const a of okFiles) void deleteCustomerFile(a.path)
    return { ok: false, error: '저장에 실패했습니다. 다시 시도해 주세요.', failed }
  }
  return { ok: true, failed, id: row?.id ? String(row.id) : undefined, files: okFiles, createdAt: String(row?.created_at ?? new Date().toISOString()) }
}

export async function deleteHealthUpload(u: HealthUpload): Promise<{ ok: boolean; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { error } = await c.from('health_record_requests').delete().eq('id', u.id)
  if (error) return { ok: false, error: '삭제에 실패했습니다.' }
  for (const a of u.files) void deleteCustomerFile(a.path)
  return { ok: true }
}
