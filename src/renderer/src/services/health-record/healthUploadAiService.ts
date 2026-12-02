import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { signedUrlsFor } from '@renderer/services/commercial/customerFilesStorage'
import type { CustomerAttachment } from '@shared/commercial/models'
import { UPLOAD_KINDS } from './healthUploadService'

/**
 * 올린 건강자료 AI 판독 → 보험금 발굴 연결.
 * FC가 올린 진료내역·처방·병원서류(PDF/사진)를 health-upload-extract 가 진료 건 표로 읽고,
 * 그 결과를 같은 업로드 줄(health_record_requests.result)에 저장한다.
 * 저장된 결과는 건강보험 조회 결과와 같은 형식이라 보험금 발굴 목록에 그대로 뜬다.
 * 한 번 읽은 자료는 다시 읽지 않는다(AI 비용 절약).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PendingUpload {
  id: string
  kindLabel: string
  createdAt: string
  files: CustomerAttachment[]
}

const MAX_TOTAL_BYTES = 9 * 1024 * 1024

async function client(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

/** 이 고객의 '아직 AI로 읽지 않은' 올린 자료 (고객 연결 + 같은 이름 미연결). */
export async function listPendingUploads(customer: { id: string; name: string }): Promise<PendingUpload[]> {
  const c = await client()
  if (!c) return []
  const name = customer.name.replace(/[",()]/g, ' ').trim()
  const { data } = await c
    .from('health_record_requests')
    .select('id, request_meta, created_at')
    .eq('provider', 'upload')
    .neq('status', 'expired')
    .is('result', null)
    .or(`customer_id.eq.${customer.id},and(customer_id.is.null,customer_name.eq."${name}")`)
    .order('created_at', { ascending: false })
    .limit(20)
  return ((data as any[]) ?? [])
    .map((r) => ({
      id: String(r.id),
      kindLabel: UPLOAD_KINDS.find((k) => k.v === r.request_meta?.kind)?.label ?? '올린 자료',
      createdAt: String(r.created_at ?? ''),
      files: Array.isArray(r.request_meta?.files) ? (r.request_meta.files as CustomerAttachment[]) : []
    }))
    .filter((u) => u.files.some((f) => f.kind !== 'audio'))
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? '').replace(/^data:[^,]*,/, ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(blob)
  })
}

function mediaTypeOf(a: CustomerAttachment, blob: Blob): string {
  if (blob.type && blob.type !== 'application/octet-stream') return blob.type
  if (a.kind === 'pdf' || /\.pdf$/i.test(a.name)) return 'application/pdf'
  if (/\.png$/i.test(a.name)) return 'image/png'
  if (/\.webp$/i.test(a.name)) return 'image/webp'
  return 'image/jpeg'
}

/** 올린 자료 한 건을 AI로 읽고 결과를 저장한다. 성공 시 읽은 진료 건수. */
export async function extractUpload(upload: PendingUpload): Promise<{ ok: boolean; rows?: number; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const docs = upload.files.filter((f) => f.kind !== 'audio').slice(0, 6)
  if (docs.length === 0) return { ok: false, error: '읽을 파일이 없습니다.' }

  // 1) 비공개 저장소에서 파일 내려받기
  const urls = await signedUrlsFor(docs)
  const files: { name: string; data: string; mediaType: string }[] = []
  let total = 0
  for (const a of docs) {
    const u = urls.get(a.path)
    if (!u) return { ok: false, error: `"${a.name}" 파일을 열 수 없습니다.` }
    const blob = await fetch(u).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
    if (!blob) return { ok: false, error: `"${a.name}" 파일을 내려받지 못했습니다.` }
    total += blob.size
    if (total > MAX_TOTAL_BYTES) return { ok: false, error: '자료 용량이 큽니다(9MB 초과). 파일을 나눠 올려 주세요.' }
    files.push({ name: a.name, data: await blobToBase64(blob), mediaType: mediaTypeOf(a, blob) })
  }

  // 2) AI 판독
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { data: sess } = await c.auth.getSession()
  const token = sess?.session?.access_token ?? anon
  let result: Record<string, unknown> | null = null
  try {
    const res = await fetch(`${base}/health-upload-extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ files })
    })
    const data = (await res.json().catch(() => null)) as { success?: boolean; result?: Record<string, unknown>; error?: string } | null
    if (!res.ok || !data?.success || !data.result) return { ok: false, error: data?.error ?? `AI 판독 실패 (HTTP ${res.status})` }
    result = data.result
  } catch {
    return { ok: false, error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' }
  }

  const rows = Array.isArray(result.resBasicTreatList) ? result.resBasicTreatList.length : 0
  if (rows === 0) return { ok: false, error: '자료에서 날짜가 있는 진료 건을 찾지 못했습니다. 진료내역 화면이 잘 보이게 다시 올려 주세요.' }

  // 3) 같은 업로드 줄에 저장 (RLS: 올린 FC·대표/관리자)
  const { error } = await c
    .from('health_record_requests')
    .update({ result: { ...result, extractedAt: new Date().toISOString() } })
    .eq('id', upload.id)
  if (error) return { ok: false, error: '판독 결과 저장에 실패했습니다.' }
  return { ok: true, rows }
}
