import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { signedUrlsFor } from '@renderer/services/commercial/customerFilesStorage'
import type { CustomerAttachment } from '@shared/commercial/models'
import { UPLOAD_KINDS } from './healthUploadService'
import { chunkRanges, rangeLabel } from '@renderer/services/commercial/coverageChunks'
import { ProtectedPdfError, isProtectedPdfError } from '@renderer/services/files/pdfProtection'
import { UPLOAD_CHUNK_OVER, UPLOAD_CHUNK_PAGES, UPLOAD_PARALLEL, mergeTreatRows, type TreatRow } from './uploadChunks'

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

// 나눠 읽으므로 전체 용량 한도는 넉넉히 둔다(한 묶음은 몇 쪽뿐)
const MAX_TOTAL_BYTES = 30 * 1024 * 1024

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

type Part = { name: string; data: string; mediaType: string }

/** PDF를 몇 쪽씩 잘라 묶음으로 만든다. 자를 수 없으면(손상 등) 통째로 한 묶음. */
async function splitPdf(name: string, blob: Blob): Promise<Part[]> {
  try {
    const { PDFDocument } = await import('pdf-lib')
    const src = await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()), { ignoreEncryption: true })
    const total = src.getPageCount()
    if (total > UPLOAD_CHUNK_OVER) {
      // 보안 PDF를 쪽별로 나누면 빈 쪽이 나가 진료가 없는 것처럼 읽힌다
      if (src.isEncrypted) throw new ProtectedPdfError(name)
      const parts: Part[] = []
      for (const pages of chunkRanges(total, UPLOAD_CHUNK_PAGES)) {
        const out = await PDFDocument.create()
        ;(await out.copyPages(src, pages)).forEach((pg) => out.addPage(pg))
        const bytes = await out.save()
        parts.push({ name: `${name} (${rangeLabel(pages)})`, data: await blobToBase64(new Blob([bytes as BlobPart], { type: 'application/pdf' })), mediaType: 'application/pdf' })
      }
      return parts
    }
  } catch (e) {
    if (isProtectedPdfError(e)) throw e
    /* 통째로 읽는다 */
  }
  return [{ name, data: await blobToBase64(blob), mediaType: 'application/pdf' }]
}

/**
 * 파일(PDF·사진)을 AI로 읽어 건강보험 조회 결과와 같은 모양으로 돌려준다. 저장하지 않는다.
 * 긴 PDF는 몇 쪽씩 나눠 따로 읽고 합친다(통째로 읽히면 답이 잘려 '판독 형식 오류'가 났다).
 * 보험금 발굴의 '스캔 서류 AI로 읽기'와 올린 자료 판독(extractUpload)이 함께 쓴다.
 */
export async function readDocsWithAi(
  files: { name: string; blob: Blob; mediaType: string }[],
  onProgress?: (done: number, total: number) => void
): Promise<{ ok: boolean; result?: Record<string, unknown>; rows?: number; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  if (files.length === 0) return { ok: false, error: '읽을 파일이 없습니다.' }
  const parts: Part[] = []
  let total = 0
  for (const f of files) {
    total += f.blob.size
    if (total > MAX_TOTAL_BYTES) return { ok: false, error: '자료 용량이 큽니다(30MB 초과). 파일을 나눠 올려 주세요.' }
    if (f.mediaType === 'application/pdf') {
      try {
        parts.push(...(await splitPdf(f.name, f.blob)))
      } catch (e) {
        if (isProtectedPdfError(e)) return { ok: false, error: e.message }
        throw e
      }
    } else parts.push({ name: f.name, data: await blobToBase64(f.blob), mediaType: f.mediaType })
  }
  // 2) AI 판독 — 묶음을 몇 개씩 동시에 읽는다
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { data: sess } = await c.auth.getSession()
  const token = sess?.session?.access_token ?? anon
  const readOne = async (part: Part): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string }> => {
    try {
      const res = await fetch(`${base}/health-upload-extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ files: [part], chunk: parts.length > 1 })
      })
      const data = (await res.json().catch(() => null)) as { success?: boolean; result?: Record<string, unknown>; error?: string } | null
      if (!res.ok || !data?.success || !data.result) return { ok: false, error: data?.error ?? `AI 판독 실패 (HTTP ${res.status})` }
      return { ok: true, result: data.result }
    } catch {
      return { ok: false, error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' }
    }
  }
  const results: (Record<string, unknown> | undefined)[] = new Array(parts.length).fill(undefined)
  let next = 0
  let done = 0
  let failed: string | null = null
  onProgress?.(0, parts.length)
  const worker = async (): Promise<void> => {
    while (!failed && next < parts.length) {
      const i = next
      next += 1
      let r = await readOne(parts[i])
      if (!r.ok) r = await readOne(parts[i]) // 한 번만 다시
      if (!r.ok) {
        // 일부만 읽은 결과는 진료가 빠진 것처럼 보여 위험하므로 전체를 실패로 알린다
        failed = parts.length > 1 ? `${parts[i].name} 을(를) 읽지 못했습니다 — ${r.error ?? '다시 시도해 주세요.'}` : (r.error ?? 'AI 판독에 실패했습니다.')
        return
      }
      results[i] = r.result
      done += 1
      onProgress?.(done, parts.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(UPLOAD_PARALLEL, parts.length) }, () => worker()))
  if (failed) return { ok: false, error: failed }

  const merged = mergeTreatRows(results.map((r) => (Array.isArray(r?.resBasicTreatList) ? (r!.resBasicTreatList as TreatRow[]) : [])))
  const firstOf = (k: string): unknown => results.map((r) => r?.[k]).find((v) => v !== null && v !== undefined && v !== '')
  const result: Record<string, unknown> = {
    resBasicTreatList: merged,
    aiExtracted: true,
    documentKind: firstOf('documentKind') ?? null,
    notes: firstOf('notes') ?? ''
  }

  const rows = merged.length
  if (rows === 0) return { ok: false, error: '자료에서 날짜가 있는 진료 건을 찾지 못했습니다. 진료내역 화면이 잘 보이게 다시 올려 주세요.' }
  return { ok: true, result, rows }
}

/**
 * 올린 자료 한 건을 AI로 읽고 결과를 저장한다. 성공 시 읽은 진료 건수.
 * 긴 PDF는 몇 쪽씩 나눠 따로 읽고 합친다(통째로 읽히면 답이 잘려 '판독 형식 오류'가 났다).
 * onProgress 로 "2/5" 같은 진행 상황을 알려 준다.
 */
export async function extractUpload(upload: PendingUpload, onProgress?: (done: number, total: number) => void): Promise<{ ok: boolean; rows?: number; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const docs = upload.files.filter((f) => f.kind !== 'audio').slice(0, 6)
  if (docs.length === 0) return { ok: false, error: '읽을 파일이 없습니다.' }

  // 1) 비공개 저장소에서 파일 내려받기
  const urls = await signedUrlsFor(docs)
  const files: { name: string; blob: Blob; mediaType: string }[] = []
  for (const a of docs) {
    const u = urls.get(a.path)
    if (!u) return { ok: false, error: `"${a.name}" 파일을 열 수 없습니다.` }
    const blob = await fetch(u).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
    if (!blob) return { ok: false, error: `"${a.name}" 파일을 내려받지 못했습니다.` }
    files.push({ name: a.name, blob, mediaType: mediaTypeOf(a, blob) })
  }

  // 2) AI 판독
  const read = await readDocsWithAi(files, onProgress)
  if (!read.ok || !read.result) return { ok: false, error: read.error }
  const result = read.result
  const rows = read.rows ?? 0

  // 3) 같은 업로드 줄에 저장 (RLS: 올린 FC·대표/관리자)
  const { error } = await c
    .from('health_record_requests')
    .update({ result: { ...result, extractedAt: new Date().toISOString() } })
    .eq('id', upload.id)
  if (error) return { ok: false, error: '판독 결과 저장에 실패했습니다.' }
  return { ok: true, rows }
}
